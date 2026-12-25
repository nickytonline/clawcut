import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

// The shared schema accepts both path syntaxes. Only resolve local paths
// for this host, never a drive-relative path, network share or device.
export function localDestination(value, home, paths = path) {
  const relative = value.startsWith("~/");
  if (paths === path.win32) {
    if (
      (!relative && !/^[a-z]:[\\/]/i.test(value)) ||
      /[:*?"<>|]|[. ](?:[\\/]|$)/.test(value.slice(2)) ||
      value
        .split(/[\\/]/)
        .some((part) => /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))
    ) {
      throw Error("Choose an absolute local drive path or ~/ folder.");
    }
  } else if (!relative && !paths.isAbsolute(value)) {
    throw Error("Choose an absolute local path or ~/ folder.");
  }
  return relative ? paths.join(home, value.slice(2)) : value;
}

export async function projectIdentity(root) {
  const dir = path.join(root, ".clawcut");
  if ((await fs.realpath(dir)) !== dir) {
    throw Error("Unsafe project settings directory");
  }
  const stat = await fs.stat(dir, { bigint: true });
  const key = createHash("sha256")
    .update(JSON.stringify([root, String(stat.dev), String(stat.ino)]))
    .digest("hex");
  return { dir, key };
}

export async function replace(file, content) {
  const tmp = file + "." + randomUUID() + ".tmp";
  await fs.writeFile(tmp, content, { flag: "wx", mode: 0o600 });
  try {
    await fs.rename(tmp, file);
  } catch (error) {
    await fs.unlink(tmp).catch(() => {});
    throw error;
  }
}
