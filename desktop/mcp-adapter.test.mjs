import fs from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vite-plus/test";
import { adapterSetup, adapterTarget } from "./mcp-adapter.mjs";

it("selects different helpers for Vite and the local production build", () => {
  const out = path.resolve(import.meta.dirname, "../out");
  expect(adapterTarget({ platform: "darwin", development: true })).toEqual({
    mode: "development",
    adapter: path.join(out, "clawcut-mcp"),
  });
  expect(adapterTarget({ platform: "darwin" })).toEqual({
    mode: "production",
    adapter: path.join(out, "production/Contents/Helpers/clawcut-mcp"),
  });
});

it.each(["linux", "win32"])("does not select a Mac executable on %s", (platform) => {
  for (const options of [{}, { development: true }, { packaged: true }]) {
    expect(adapterTarget({ platform, ...options })).toEqual({ mode: "unsupported", adapter: null });
  }
});

const locate = (app) =>
  adapterSetup({
    platform: "darwin",
    packaged: true,
    development: true,
    executable: path.join(app, "Contents/MacOS/Clawcut"),
  });

it("uses only the helper inside the running Mac app, even after moving it", async () => {
  const home = await fs.mkdtemp(path.join(tmpdir(), "mcp-app-"));
  try {
    const app = path.join(home, "Clawcut.app");
    const helper = "Contents/Helpers/clawcut-mcp";
    const file = path.join(app, helper);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, "", { mode: 0o600 });
    expect(await locate(app)).toEqual({ mode: "packaged", adapter: null });
    await fs.chmod(file, 0o755);
    expect(await locate(app)).toEqual({ mode: "packaged", adapter: file });
    const moved = path.join(home, "Video Editor.app");
    await fs.rename(app, moved);
    expect(await locate(moved)).toEqual({ mode: "packaged", adapter: path.join(moved, helper) });
    expect(await locate(app)).toEqual({ mode: "packaged", adapter: null });
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});
