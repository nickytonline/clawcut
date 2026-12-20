import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";

// Resolve relative to Clawcut itself, never the opened video project.
// Keep the virtualenv's symlink path so Python loads its site-packages.
const local = path.resolve(
  import.meta.dirname,
  "..",
  ".venv",
  process.platform === "win32" ? "Scripts/python.exe" : "bin/python3",
);
export const python = existsSync(local) ? local : "python3";

if (import.meta.main) {
  const result = spawnSync(python, process.argv.slice(2), { stdio: "inherit" });
  if (result.error) {
    throw result.error;
  }
  process.exitCode = result.status ?? 1;
}
