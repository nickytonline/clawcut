import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { parse, stringify } from "yaml";
import { z } from "zod";
import {
  projectSkills,
  skill,
  skillDraft,
  skillRecipe,
  skillFileBytes,
  skillName,
} from "../out/skills.js";
import { projectIdentity, replace } from "./project-files.mjs";
import { python } from "./python.mjs";

const execute = promisify(execFile);
const metadata = z.object({
  name: skillName,
  description: skill.shape.description,
  compatibility: skill.shape.compatibility,
  metadata: z.object({ "clawcut-recipe": z.string().max(2048).optional() }).optional(),
  "disable-model-invocation": z.boolean().optional(),
});

// Only the Markdown document is read as agent guidance.
async function readSkill(file) {
  let stat;
  try {
    stat = await fs.lstat(file);
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw error;
    }
  }
  if (!stat?.isFile() || (await fs.realpath(file)) !== file) {
    throw Error("Choose a Markdown file or a folder containing a regular SKILL.md file.");
  }
  if (stat.size > skillFileBytes) {
    throw Error(
      `${path.basename(file)} is ${stat.size.toLocaleString("en-US")} bytes. The limit is 64 KB (65,536 bytes).`,
    );
  }
  const text = (await fs.readFile(file, "utf8")).replace(/^\uFEFF/, "").replaceAll("\r\n", "\n");
  const parts = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)([\s\S]*)$/.exec(text);
  if (!parts && /^---[ \t]*(?:\n|$)/.test(text)) {
    throw Error("The YAML header needs a closing --- line before the instructions.");
  }
  const instructions = (parts ? parts[2] : text).trim();
  if (!instructions) {
    throw Error("This skill has no instructions. Add Markdown text below the YAML header.");
  }
  let fields;
  if (parts) {
    try {
      fields = parse(parts[1], { maxAliasCount: 0, schema: "core" });
    } catch (error) {
      const line = error.linePos?.[0]?.line;
      throw Error(`Invalid YAML in the skill header${line ? " on line " + (line + 1) : ""}.`, {
        cause: error,
      });
    }
  } else {
    const base = path.basename(file, path.extname(file));
    const label = /^skill$/i.test(base) ? path.basename(path.dirname(file)) : base;
    fields = {
      name: label
        .toLowerCase()
        .replaceAll(/[^a-z0-9]+/g, "-")
        .replaceAll(/^-|-$/g, ""),
      description: instructions
        .split("\n")[0]
        .replace(/^#+\s*/, "")
        .slice(0, 256),
    };
  }
  const info = metadata.safeParse(fields);
  if (!info.success) {
    switch (info.error.issues[0].path[0]) {
      case "name":
        throw Error(
          "The skill name must use lowercase letters, numbers and single hyphens, up to 64 characters.",
        );
      case "description":
        throw Error("The skill description must be text between 1 and 1,024 characters.");
      case "disable-model-invocation":
        throw Error("Set disable-model-invocation to true or false in the skill header.");
      default:
        throw Error("The skill header needs a name and description.");
    }
  }
  const rawRecipe = info.data.metadata?.["clawcut-recipe"];
  const item = skill.parse({
    ...(rawRecipe !== undefined ? { recipe: skillRecipe.parse(JSON.parse(rawRecipe)) } : null),
    ...(info.data.compatibility ? { compatibility: info.data.compatibility } : null),
    name: info.data.name,
    description: info.data.description,
    instructions,
    manualOnly: rawRecipe !== undefined || info.data["disable-model-invocation"] === true,
    automatic: false,
    approved: false,
  });
  // Plain Markdown derives its command from the installed directory on reload.
  // Adding a generated header could push a valid file over the byte limit.
  return { item, markdown: text };
}

const approvals = z.array(
  z.strictObject({
    name: skillName,
    digest: z.string(),
    automatic: z.boolean(),
    shared: z.literal(true).optional(),
  }),
);
function digest({ name, description, instructions, manualOnly, builtIn, recipe, compatibility }) {
  return createHash("sha256")
    .update(builtIn ? "builtin:" : "")
    .update(JSON.stringify([name, description, instructions, manualOnly]))
    .update(recipe || compatibility ? JSON.stringify([recipe, compatibility]) : "")
    .digest("hex");
}

async function locations(root, userData) {
  const { key } = await projectIdentity(root);
  const dir = path.join(root, "skills");
  await fs.mkdir(dir, { recursive: true });
  if ((await fs.realpath(dir)) !== dir) {
    throw Error("Unsafe project skills directory");
  }
  return { dir, approvalFile: path.join(userData, "project-skills", key + ".json") };
}

const bundled = path.join(import.meta.dirname, "sandbox", "skills");

async function readDirectory(dir) {
  const items = [];
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !skillName.safeParse(entry.name).success) {
      continue;
    }
    const file = path.join(dir, entry.name, "SKILL.md");
    const result = await readSkill(file).catch(() => null);
    if (result?.item.name === entry.name) {
      items.push(result.item);
    }
    if (items.length === 24) {
      break;
    }
  }
  return items;
}

// Only Clawcut's own bundled directory can confer built-in status. A project
// skill with the same name still requires approval on this computer.
export async function loadSkills(root, userData, builtinsDir = bundled) {
  return readSkills(await locations(root, userData), builtinsDir);
}

async function readSkills({ dir, approvalFile }, builtinsDir = bundled) {
  const [approved, items, builtins] = await Promise.all([
    fs
      .readFile(approvalFile, "utf8")
      .then((text) => approvals.parse(JSON.parse(text)))
      .catch(() => []),
    readDirectory(dir),
    readDirectory(builtinsDir),
  ]);
  for (const item of builtins) {
    if (items.length < 24 && !items.some((entry) => entry.name === item.name)) {
      items.push({ ...item, builtIn: true });
    }
  }
  for (const item of items) {
    const grant = approved.find((a) => a.name === item.name && a.digest === digest(item));
    item.approved = !!item.builtIn || !!grant;
    if (grant?.shared) {
      item.shared = true;
    }
    item.automatic = !!grant?.automatic && !item.manualOnly;
  }
  return projectSkills.parse(items);
}

const edit = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("add") }),
  z.strictObject({ action: z.literal("saveDraft"), draft: skillDraft }),
  z.strictObject({ action: z.literal("share"), item: skill, enabled: z.boolean() }),
  z.strictObject({ action: z.literal("approve"), item: skill }),
  z.strictObject({ action: z.literal("remove"), name: skillName }),
  z.strictObject({ action: z.literal("automatic"), name: skillName, enabled: z.boolean() }),
]);

// Node reports Darwin EDEADLK as "Unknown system error -11" when a cloud
// provider cannot fetch an item on read. Only retry an explicit picker import.
function needsDownload(error) {
  return process.platform === "darwin" && (error.errno === -11 || error.code === "EDEADLK");
}

async function importSkill(dir, picked) {
  const source = path.join(await fs.realpath(path.dirname(picked)), path.basename(picked));
  try {
    return await copySkill(dir, source);
  } catch (error) {
    if (!needsDownload(error)) {
      throw error;
    }
  }
  const helper = path.resolve(import.meta.dirname, "../backend/download_skill.py");
  const message =
    "Clawcut couldn’t download this skill. In Finder, right-click the file or folder, choose Download Now, then add it again when the download finishes.";
  try {
    await execute(python, ["-I", "-S", helper, source], { timeout: 30_000 });
  } catch (error) {
    throw Error(message, { cause: error });
  }
  try {
    return await copySkill(dir, source);
  } catch (error) {
    if (needsDownload(error)) {
      throw Error(message, { cause: error });
    }
    throw error;
  }
}

// Stage a private copy so an incomplete import never appears as an installed skill.
async function copySkill(dir, source) {
  const stat = await fs.lstat(source);
  const folder = stat.isDirectory();
  if (!folder && (!stat.isFile() || !/\.(md|markdown)$/i.test(source))) {
    throw Error("Choose a Markdown file or a skill folder.");
  }
  const file = folder ? path.join(source, "SKILL.md") : source;
  const { item, markdown } = await readSkill(file);
  return installSkill(dir, item, markdown, folder ? { source, file } : undefined);
}

async function installSkill(dir, item, markdown, folder) {
  const target = path.join(dir, item.name);
  if (await fs.lstat(target).catch(() => null)) {
    throw Error("This skill already exists. Remove it first to replace it.");
  }
  const stage = await fs.mkdtemp(path.join(dir, ".import-"));
  try {
    if (folder) {
      const { source, file } = folder;
      // Keep supporting files with the skill, without following links, copying
      // hidden metadata or making any of those files available to the model.
      await fs.cp(source, stage, {
        recursive: true,
        filter: async (entry) => {
          if (entry === source) {
            return true;
          }
          if (path.basename(entry).startsWith(".") || entry.toLowerCase() === file.toLowerCase()) {
            return false;
          }
          const info = await fs.lstat(entry);
          return info.isFile() || info.isDirectory();
        },
      });
    }
    await fs.writeFile(path.join(stage, "SKILL.md"), markdown, { flag: "wx", mode: 0o600 });
    await fs.rename(stage, target);
  } catch (error) {
    await fs.rm(stage, { recursive: true, force: true });
    throw error;
  }
  return { ...item, approved: true };
}

export async function updateSkills(root, userData, input, { picked, trash, builtinsDir } = {}) {
  const change = edit.parse(input);
  const { dir, approvalFile } = await locations(root, userData);
  const current = await readSkills({ dir, approvalFile }, builtinsDir);
  if (change.action === "add" || change.action === "saveDraft") {
    if (current.length >= 24) {
      throw Error("A project can have up to 24 skills.");
    }
    if (change.action === "saveDraft") {
      const { name, description, instructions } = change.draft;
      if (current.some((item) => item.name === name)) {
        throw Error("This skill already exists. Choose another name.");
      }
      const header = stringify({
        name,
        description,
        "disable-model-invocation": true,
      });
      const markdown = "---\n" + header + "---\n" + instructions + "\n";
      if (Buffer.byteLength(markdown) > skillFileBytes) {
        throw Error("Skill exceeds 64 KiB.");
      }
      const item = skill.parse({
        ...change.draft,
        manualOnly: true,
        approved: false,
        automatic: false,
      });
      current.push(await installSkill(dir, item, markdown));
    } else {
      current.push(await importSkill(dir, picked));
    }
  } else {
    const name =
      change.action === "approve" || change.action === "share" ? change.item.name : change.name;
    const item = current.find((entry) => entry.name === name);
    if (!item) {
      throw Error("Skill not found.");
    }
    if (change.action === "remove") {
      if (item.builtIn) {
        throw Error("Built-in skills cannot be removed from a project.");
      }
      await trash(path.join(dir, name));
      item.approved = false;
    } else if (change.action === "share") {
      if (!item.approved || item.builtIn || digest(item) !== digest(change.item)) {
        throw Error("Skill changed. Review it again.");
      }
      if (change.enabled) {
        item.shared = true;
      } else {
        delete item.shared;
      }
    } else if (change.action === "approve") {
      if (digest(item) !== digest(change.item)) {
        throw Error("Skill changed. Review it again.");
      }
      item.approved = true;
    } else {
      if (!item.approved || item.manualOnly) {
        throw Error("This skill cannot be used automatically.");
      }
      item.automatic = change.enabled;
    }
  }
  const grants = current
    .filter((item) => item.approved)
    .map((item) => ({
      name: item.name,
      digest: digest(item),
      ...(item.shared ? { shared: true } : null),
      automatic: item.automatic,
    }));
  await fs.mkdir(path.dirname(approvalFile), { recursive: true, mode: 0o700 });
  await replace(approvalFile, JSON.stringify(grants, null, 2) + "\n");
  return loadSkills(root, userData, builtinsDir);
}
