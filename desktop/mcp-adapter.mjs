import fs from "node:fs/promises";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");

// The production staging tree mirrors the signed helper's location in a Mac
// bundle. Never have a packaged app run a binary from a development checkout.
export function adapterTarget({
  platform = process.platform,
  packaged = false,
  executable = process.execPath,
  development = false,
} = {}) {
  if (platform !== "darwin") {
    return { mode: "unsupported", adapter: null };
  }
  if (development && !packaged) {
    return { mode: "development", adapter: path.join(root, "out", "clawcut-mcp") };
  }
  const contents = packaged
    ? path.resolve(path.dirname(executable), "..")
    : path.join(root, "out", "production", "Contents");
  return {
    mode: packaged ? "packaged" : "production",
    adapter: path.join(contents, "Helpers", "clawcut-mcp"),
  };
}

export async function adapterSetup(options) {
  const target = adapterTarget(options);
  if (target.adapter) {
    try {
      await fs.access(target.adapter, fs.constants.X_OK);
      if ((await fs.stat(target.adapter)).isFile()) {
        return target;
      }
    } catch {
      // Still show Tools and Access if the helper is missing.
    }
  }
  return { ...target, adapter: null };
}
