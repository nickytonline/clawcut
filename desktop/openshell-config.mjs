import fs from "node:fs/promises";
import path from "node:path";
import { parseEnv } from "node:util";

export const mediaImage = "clawcut-media:3";
export const agentImage = "clawcut-agent:2026.12.14-readyz";

// Only consult the application environment and its developer configuration.
// Never discover executable code from the active video project.
const application = path.resolve(import.meta.dirname, "..");
export async function findOpenShell(appDir = application, env = process.env) {
  const key = "CLAWCUT_OPENSHELL";
  let configured = env[key]?.trim();
  if (!configured) {
    let local;
    try {
      local = await fs.readFile(path.join(appDir, ".env.local"), "utf8");
    } catch (error) {
      if (error.code !== "ENOENT") {
        throw error;
      }
      local = "";
    }
    configured = parseEnv(local)[key]?.trim();
  }
  const candidate = configured && path.resolve(appDir, configured);
  if (!candidate) {
    const name = process.platform === "win32" ? "openshell.exe" : "openshell";
    for (const dir of (env.PATH ?? "").split(path.delimiter)) {
      if (!path.isAbsolute(dir)) {
        continue;
      }
      try {
        const cli = await fs.realpath(path.join(dir, name));
        await fs.access(cli, fs.constants.X_OK);
        if ((await fs.stat(cli)).isFile()) {
          return cli;
        }
      } catch {
        // Continue searching absolute PATH entries.
      }
    }
    return;
  }
  try {
    const cli = await fs.realpath(candidate);
    await fs.access(cli, fs.constants.X_OK);
    if ((await fs.stat(cli)).isFile()) {
      return cli;
    }
  } catch {
    // A broken explicit path must never trigger a replacement installation.
  }
  throw Error(
    "Check CLAWCUT_OPENSHELL in your environment or Clawcut’s .env.local. It must point to an executable file.",
  );
}

export async function resolveOpenShell(root, appDir = application, env = process.env) {
  const cli = await findOpenShell(appDir, env);
  if (!cli) {
    throw Error(
      "Start Docker, run npm run setup:openclaw in the Clawcut repository, then reopen the project. For a custom installation, set CLAWCUT_OPENSHELL in .env.local.",
    );
  }
  const relative = path.relative(root, cli);
  if (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep)) {
    throw Error("Install OpenShell outside the project folder.");
  }
  return cli;
}

export function openShellEndpoint() {
  const endpoint = process.env.CLAWCUT_OPENSHELL_GATEWAY ?? "https://localhost:17670";
  if (!/^https?:\/\/(?:127\.0\.0\.1|localhost):\d{1,5}$/.test(endpoint)) {
    throw Error("CLAWCUT_OPENSHELL_GATEWAY must point to localhost or 127.0.0.1.");
  }
  return endpoint;
}
