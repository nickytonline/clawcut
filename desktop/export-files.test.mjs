import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vite-plus/test";
import { exportDestinations, exportPath, saveExportFile, snapshotExport } from "./export-files.mjs";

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
    await fs.symlink(media, path.join(root, "alias"), "dir");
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
    const [candidate] = await exportDestinations(dir, picked, []);
    expect(candidate.confirm).toBe(true);
    const existing = await snapshotExport(candidate);
    await fs.writeFile(video, "changed during render");
    await expect(saveExportFile(source, existing)).rejects.toThrow("changed during export");
    // Also simulate a filesystem where all metadata agrees despite new bytes.
    const previous = await fs.lstat(video, { bigint: true });
    await expect(saveExportFile(source, { ...existing, previous })).rejects.toThrow(
      "changed during export",
    );
    expect(await fs.readFile(video, "utf8")).toBe("changed during render");
    expect((await fs.readdir(dir)).sort()).toEqual(["demo.mp4", "render.mp4"]);

    // A freshly approved, unchanged file must still be replaceable.
    const [approved] = await exportDestinations(dir, video, []);
    await saveExportFile(source, await snapshotExport(approved));
    expect(await fs.readFile(video, "utf8")).toBe("rendered");
    expect((await fs.readdir(dir)).sort()).toEqual(["demo.mp4", "render.mp4"]);

    await fs.symlink(source, picked + ".txt");
    await expect(exportDestinations(dir, video, ["txt"])).rejects.toThrow("regular file");
    await fs.mkdir(picked + ".srt");
    await expect(exportDestinations(dir, video, ["srt"])).rejects.toThrow("regular file");
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

it("keeps Windows destinations local and preserves Unicode and spaces", async () => {
  const { localDestination } = await import("./project-files.mjs");
  const { projectPath } = await import("../out/editor-tools.js");
  const home = "C:/Users/Démo";
  const resolve = (value) => localDestination(projectPath.parse(value), home, path.win32);
  const file = "D:/First cut/été.mp4".replaceAll("/", path.win32.sep);
  expect(resolve(file)).toBe(file);
  expect(resolve("~/First cut")).toBe(path.win32.join(home, "First cut"));
  for (const input of [
    "C:relative",
    "C:/a/../b",
    "C:/a/.. /b",
    "~/../outside",
    "//host/share",
    "D:/CON.txt",
    "~/file:stream",
    "/tmp/clip",
  ]) {
    expect(() => resolve(input)).toThrow();
  }
  expect(() => localDestination(file, "/home", path.posix)).toThrow();
  for (const literal of [
    String.raw`/tmp/demo\..\take/project`,
    String.raw`/tmp/a\\b`,
    "/tmp/Demo\\",
  ]) {
    expect(localDestination(projectPath.parse(literal), "/home", path.posix)).toBe(literal);
  }
  expect(() => resolve(String.raw`~/demo\..\take`)).toThrow();
});
