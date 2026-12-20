import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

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
