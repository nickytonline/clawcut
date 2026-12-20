// Project overrides live only in this sandbox. Keep the bundled definition
// so removing an override restores the original skill immediately.
import { mkdir, readFile, readdir, rename, unlink, rmdir, writeFile } from "node:fs/promises";
import path from "node:path";

export async function workspaceSkills(workspace) {
  const root = path.join(workspace, "skills");
  await mkdir(root, { recursive: true });
  const builtins = new Set(await readdir(root));
  const installed = new Map();
  const originals = new Map();

  return async (skills) => {
    const keep = new Set();
    for (const { name, description, instructions, automatic } of skills) {
      if (typeof name !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) {
        throw Error("Invalid workspace skill name");
      }
      keep.add(name);
      // Only emit trusted fields. JSON strings are quoted YAML scalars.
      const text = [
        "---",
        "name: " + name,
        "description: " + JSON.stringify(description),
        "disable-model-invocation: " + !automatic,
        "---",
        instructions,
        "",
      ].join("\n");
      if (installed.get(name) === text) {
        continue;
      }
      const directory = path.join(root, name);
      const file = path.join(directory, "SKILL.md");
      if (!installed.has(name)) {
        if (builtins.has(name)) {
          originals.set(name, await readFile(file));
        } else {
          await mkdir(directory);
        }
      }
      await writeFile(file + ".tmp", text, { mode: 0o600, flag: "wx" });
      await rename(file + ".tmp", file);
      installed.set(name, text);
    }
    for (const name of installed.keys()) {
      if (!keep.has(name)) {
        const directory = path.join(root, name);
        const file = path.join(directory, "SKILL.md");
        if (originals.has(name)) {
          await writeFile(file + ".tmp", originals.get(name), { mode: 0o600, flag: "wx" });
          await rename(file + ".tmp", file);
          originals.delete(name);
        } else {
          await unlink(file);
          await rmdir(directory);
        }
        installed.delete(name);
      }
    }
  };
}
