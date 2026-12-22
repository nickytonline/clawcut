import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vite-plus/test";
import { exportDestinations, exportPath, saveExportFile } from "./export-files.mjs";

it("resolves MCP folders and explicit MP4 paths and protects project folders through links", async () => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), "clawcut-destination-"));
  try {
    const root = await fs.realpath(dir);
    const file = path.join(root, "Demo.mp4");
    expect(exportPath("~/Movies/", root, "Demo.mp4")).toBe(path.join(root, "Movies", "Demo.mp4"));
    expect(exportPath(root, "/unused", "Demo.mp4")).toBe(file);
    expect(exportPath("~/custom.MP4", root, "Demo.mp4")).toBe(path.join(root, "custom.MP4"));
    await expect(
      exportDestinations(root, path.join(root, "missing", "demo.mp4"), [], false),
    ).rejects.toMatchObject({ code: "ENOENT" });
    const media = path.join(root, "media");
    await fs.mkdir(media);
    await fs.symlink(media, path.join(root, "alias"));
    await expect(
      exportDestinations(root, path.join(root, "alias", "demo.mp4"), [], false),
    ).rejects.toThrow("managed project");
    await fs.writeFile(file, "old");
    const [existing] = await exportDestinations(root, file, [], false);
    expect(existing.confirm).toBe(true);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

it("protects new and changed destinations while rendering and cleans up failed replacements", async () => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), "clawcut-replace-"));
  try {
    const picked = path.join(dir, "demo");
    const video = picked + ".mp4";
    const source = path.join(dir, "render.mp4");
    await fs.writeFile(source, "rendered");
    const [fresh] = await exportDestinations(dir, picked, []);
    await fs.writeFile(video, "created during render");
    await expect(saveExportFile(source, fresh)).rejects.toMatchObject({ code: "EEXIST" });
    expect(await fs.readFile(video, "utf8")).toBe("created during render");

    // The native dialog didn't confirm the auto-appended .mp4 path.
    const [existing] = await exportDestinations(dir, picked, []);
    expect(existing.confirm).toBe(true);
    await fs.writeFile(video, "changed during render");
    await expect(saveExportFile(source, existing)).rejects.toThrow("changed during export");
    expect(await fs.readFile(video, "utf8")).toBe("changed during render");
    expect((await fs.readdir(dir)).sort()).toEqual(["demo.mp4", "render.mp4"]);

    await fs.symlink(source, picked + ".txt");
    await expect(exportDestinations(dir, video, ["txt"])).rejects.toThrow("regular file");
    await fs.mkdir(picked + ".srt");
    await expect(exportDestinations(dir, video, ["srt"])).rejects.toThrow("regular file");
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
