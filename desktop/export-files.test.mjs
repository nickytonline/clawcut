import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vite-plus/test";
import { exportDestinations, saveExportFile } from "./export-files.mjs";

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
