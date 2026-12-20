import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { allowedDomains } from "../out/domains.js";

const schema = z.strictObject({ allowedDomains });

// Project settings travel with the project. Approval belongs to this user,
// directory and exact domain list, so opening a shared project grants nothing.
async function locations(root, userData) {
  const dir = path.join(root, ".clawcut");
  if ((await fs.realpath(dir)) !== dir) {
    throw Error("Unsafe project settings directory");
  }
  const stat = await fs.stat(dir, { bigint: true });
  const key = createHash("sha256")
    .update(JSON.stringify([root, String(stat.dev), String(stat.ino)]))
    .digest("hex");
  return {
    settings: path.join(dir, "network.json"),
    approval: path.join(userData, "project-permissions", key + ".json"),
  };
}

async function read(file) {
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.size > 32_768) {
    throw Error("Invalid project permissions");
  }
  return schema.parse(JSON.parse(await fs.readFile(file, "utf8"))).allowedDomains;
}

export async function projectNetwork(root, userData) {
  try {
    const { settings, approval } = await locations(root, userData);
    const domains = await read(settings);
    const approved = await read(approval).catch(() => []);
    return { domains, approved: JSON.stringify(domains) === JSON.stringify(approved) };
  } catch (error) {
    return { domains: [], approved: error.code === "ENOENT" };
  }
}

async function replace(file, content) {
  const tmp = file + "." + randomUUID() + ".tmp";
  await fs.writeFile(tmp, content, { flag: "wx", mode: 0o600 });
  try {
    await fs.rename(tmp, file);
  } catch (error) {
    await fs.unlink(tmp).catch(() => {});
    throw error;
  }
}

export async function saveNetwork(root, userData, input) {
  const domains = allowedDomains.parse(input);
  const { settings, approval } = await locations(root, userData);
  const content = JSON.stringify({ allowedDomains: domains }, null, 2) + "\n";
  await fs.mkdir(path.dirname(approval), { recursive: true, mode: 0o700 });
  await replace(approval, content);
  await replace(settings, content);
  return { domains, approved: true };
}
