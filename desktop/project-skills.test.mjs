import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { resolveSkill } from "../out/skills.js";
import { loadSkills, updateSkills } from "./project-skills.mjs";

const builtinAudio = expect.objectContaining({
  name: "extract-audio",
  builtIn: true,
  approved: true,
  manualOnly: true,
});
const builtinOpening = expect.objectContaining({
  builtIn: true,
  name: "clean-opening",
  approved: true,
});
const markdown = "---\nname: pacing\ndescription: Review dead air\n---\nCheck clip durations.\n";

it("imports folders and Markdown immediately and checks the project copy on every load", async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), "clawcut-review-")));
  try {
    const data = path.join(root, "data");
    const source = path.join(root, "source");
    await fs.mkdir(path.join(root, ".clawcut"));
    await fs.mkdir(source);
    const file = path.join(source, "SKILL.md");
    await fs.writeFile(file, markdown);
    await fs.writeFile(path.join(source, "script.py"), "other file");
    const add = { action: "add" };
    const [item] = await updateSkills(root, data, add, { picked: source });
    expect(item).toEqual({
      name: "pacing",
      description: "Review dead air",
      instructions: "Check clip durations.",
      automatic: false,
      manualOnly: false,
      approved: true,
    });
    const installed = path.join(root, "skills", "pacing");
    const copy = path.join(installed, "SKILL.md");
    expect(await fs.readFile(path.join(installed, "script.py"), "utf8")).toBe("other file");
    expect(await fs.readFile(copy, "utf8")).toBe(markdown);
    await expect(updateSkills(root, data, add, { picked: source })).rejects.toThrow(/already/);
    await fs.writeFile(file, "Changed");
    expect(await loadSkills(root, data)).toEqual([item, builtinOpening, builtinAudio]);
    expect(await loadSkills(root, source)).toEqual([
      { ...item, approved: false },
      builtinOpening,
      builtinAudio,
    ]);
    const enable = { action: "automatic", name: item.name, enabled: true };
    expect(await updateSkills(root, data, enable)).toEqual([
      { ...item, automatic: true },
      builtinOpening,
      builtinAudio,
    ]);
    await fs.writeFile(copy, markdown.replace("name:", "disable-model-invocation: true\nname:"));
    const [changed] = await loadSkills(root, data);
    expect(changed).toMatchObject({ manualOnly: true, automatic: false, approved: false });
    await expect(updateSkills(root, data, { action: "approve", item })).rejects.toThrow(/changed/);
    await updateSkills(root, data, { action: "approve", item: changed });
    await expect(updateSkills(root, data, enable)).rejects.toThrow(/automatically/);
    expect(
      await updateSkills(
        root,
        data,
        { action: "remove", name: item.name },
        { trash: (folder) => fs.rename(folder, path.join(root, "trashed")) },
      ),
    ).toEqual([builtinOpening, builtinAudio]);
    expect(await fs.readFile(file, "utf8")).toBe("Changed");
    const picked = path.join(source, "Review pauses.md");
    await fs.writeFile(picked, "# Find dead air\nList pauses.");
    const [plain] = await updateSkills(root, data, { action: "add" }, { picked });
    expect(plain).toMatchObject({
      name: "review-pauses",
      description: "Find dead air",
      approved: true,
    });
    await fs.rename(file, file + ".original");
    await fs.symlink(file + ".original", file);
    await expect(updateSkills(root, data, add, { picked: source })).rejects.toThrow(/Markdown/);
    await fs.mkdir(installed);
    await fs.symlink(file + ".original", copy);
    expect(await loadSkills(root, data)).toEqual([plain, builtinOpening, builtinAudio]);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

it("matches only opted-in skills and keeps ambiguous requests manual", () => {
  const pacing = {
    name: "pacing",
    description: "Review dead air",
    instructions: "Check cuts",
    automatic: true,
    approved: true,
    manualOnly: false,
  };
  const timing = { ...pacing, name: "timing" };
  expect(resolveSkill([pacing], "How is the pacing?").selected).toBe(pacing);
  expect(resolveSkill([pacing], "Find dead air").selected).toBe(pacing);
  expect(resolveSkill([pacing, timing], "Find dead air").selected).toBeUndefined();
  expect(resolveSkill([pacing], "Check cuts").selected).toBeUndefined();
  expect(resolveSkill([pacing], "/missing pacing").selected).toBeUndefined();
  expect(resolveSkill([{ ...pacing, manualOnly: true }], "pacing").selected).toBeUndefined();
  expect(resolveSkill([{ ...pacing, approved: false }], "/pacing").selected).toBeUndefined();
  const manual = { ...pacing, automatic: false };
  expect(resolveSkill([manual], "pacing").selected).toBeUndefined();
  expect(resolveSkill([manual, timing], "/pacing Review timing")).toEqual({
    selected: manual,
    explicit: true,
    question: "Review timing",
  });
  expect(resolveSkill([manual], "/pacing").question).toBe("");
});

// Use the real macOS download helper on local fixtures and simulate a cloud
// provider refusing the first read. No iCloud account or network is needed.
it.runIf(process.platform === "darwin")(
  "retries cloud skill reads and cleans up a failed folder copy",
  async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), "clawcut-cloud-")));
    const source = path.join(root, "Cloud Drive", "Editor’s skills");
    const file = path.join(source, "SKILL.md");
    const data = path.join(root, "data");
    const blocked = Object.assign(Error("Unknown system error -11, read"), {
      errno: -11,
      syscall: "read",
    });
    const add = (picked) => updateSkills(root, data, { action: "add" }, { picked });
    try {
      await fs.mkdir(path.join(root, ".clawcut"));
      await fs.mkdir(source, { recursive: true });
      await fs.writeFile(file, markdown);
      await fs.writeFile(path.join(source, "guide.txt"), "Supporting text");
      await fs.symlink(path.join(root, "missing"), path.join(source, "broken"));
      const readFile = fs.readFile;
      let attempts = 0;
      const read = vi.spyOn(fs, "readFile").mockImplementation(async (name, ...args) => {
        if (name === file && ++attempts === 1) {
          throw blocked;
        }
        return readFile(name, ...args);
      });
      expect(await add(source)).toMatchObject([
        { name: "pacing", approved: true },
        builtinOpening,
        builtinAudio,
      ]);
      expect(attempts).toBe(2);
      read.mockRestore();
      await fs.writeFile(file, markdown.replace("pacing", "timing"));
      const copy = vi.spyOn(fs, "cp").mockRejectedValueOnce(blocked);
      await add(source);
      expect(copy).toHaveBeenCalledTimes(2);
      copy.mockRestore();
      expect(await fs.readFile(path.join(root, "skills", "timing", "guide.txt"), "utf8")).toBe(
        "Supporting text",
      );
      await fs.writeFile(file, markdown.replace("pacing", "another"));
      const offline = vi.spyOn(fs, "cp").mockRejectedValue(blocked);
      await expect(add(source)).rejects.toThrow(/Finder.*Download Now/);
      expect(offline).toHaveBeenCalledTimes(2);
      offline.mockRestore();
      expect((await fs.readdir(path.join(root, "skills"))).sort()).toEqual(["pacing", "timing"]);
      const denied = vi
        .spyOn(fs, "cp")
        .mockRejectedValue(Object.assign(Error("Permission denied"), { errno: -13 }));
      await expect(add(source)).rejects.toThrow("Permission denied");
      expect(denied).toHaveBeenCalledTimes(1);
    } finally {
      vi.restoreAllMocks();
      await fs.rm(root, { recursive: true, force: true });
    }
  },
);

it("preserves long instructions through import and reload up to the file size limit", async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), "clawcut-long-skill-")));
  try {
    const folder = path.join(root, "source");
    const data = path.join(root, "data");
    await fs.mkdir(path.join(root, ".clawcut"));
    await fs.mkdir(folder);
    const add = (picked) => updateSkills(root, data, { action: "add" }, { picked });
    const instructions = "a".repeat(12_580);
    await fs.writeFile(
      path.join(folder, "SKILL.md"),
      markdown.replace("Check clip durations.", instructions),
    );
    expect(await add(folder)).toMatchObject([
      { name: "pacing", instructions },
      builtinOpening,
      builtinAudio,
    ]);
    const plain = path.join(root, "Notes.md");
    const full = "x".repeat(65_536);
    await fs.writeFile(plain, full);
    await add(plain);
    const loaded = await loadSkills(root, data);
    expect(resolveSkill(loaded, "/pacing").selected?.instructions).toBe(instructions);
    expect(resolveSkill(loaded, "/notes").selected?.instructions).toBe(full);
    await fs.writeFile(plain, "x".repeat(65_535) + "é");
    await expect(add(plain)).rejects.toThrow(/65,537 bytes.*65,536/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

it("names invalid skill fields and reports malformed YAML without printing the instructions", async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), "clawcut-invalid-skill-")));
  try {
    await fs.mkdir(path.join(root, ".clawcut"));
    const picked = path.join(root, "bad.md");
    for (const [text, reason] of [
      [markdown.replace("pacing", "Bad Name"), /skill name/],
      [markdown.replace("description:", "other:"), /skill description/],
      [markdown.replace("Review dead air", "value: other"), /YAML.*line 3/],
      [markdown.replace("Check clip durations.", ""), /no instructions/],
      ["---\nname: broken", /closing ---/],
    ]) {
      await fs.writeFile(picked, text);
      await expect(
        updateSkills(root, path.join(root, "data"), { action: "add" }, { picked }),
      ).rejects.toThrow(reason);
    }
    expect(await fs.readdir(path.join(root, "skills"))).toEqual([]);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

it("loads built-ins without giving a project copy their approval or automatic preference", async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), "clawcut-builtin-")));
  const data = path.join(root, "user");
  const builtinsDir = path.join(root, "bundled");
  try {
    await fs.mkdir(path.join(root, ".clawcut"));
    await fs.mkdir(path.join(builtinsDir, "pacing"), { recursive: true });
    await fs.writeFile(path.join(builtinsDir, "pacing", "SKILL.md"), markdown);
    const [builtin] = await loadSkills(root, data, builtinsDir);
    expect(builtin).toMatchObject({
      name: "pacing",
      approved: true,
      builtIn: true,
      automatic: false,
    });
    expect(resolveSkill([builtin], "/pacing").selected).toEqual(builtin);
    await expect(
      updateSkills(root, data, { action: "remove", name: "pacing" }, { builtinsDir }),
    ).rejects.toThrow(/Built-in/);
    const enabled = await updateSkills(
      root,
      data,
      { action: "automatic", name: "pacing", enabled: true },
      { builtinsDir },
    );
    expect(enabled[0].automatic).toBe(true);
    await fs.mkdir(path.join(root, "skills", "pacing"));
    await fs.writeFile(path.join(root, "skills", "pacing", "SKILL.md"), markdown);
    const project = await loadSkills(root, data, builtinsDir);
    expect(project).toHaveLength(1);
    expect(project[0]).toMatchObject({ approved: false, automatic: false });
    expect(project[0].builtIn).toBeUndefined();
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
