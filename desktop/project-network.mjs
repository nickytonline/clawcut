import { projectIdentity, replace } from "./project-files.mjs";
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { allowedDomains, domainsWithGrants, storedDomains } from "../out/domains.js";

const schema = z.strictObject({ allowedDomains: storedDomains });

// Project settings travel with the project. Approval belongs to this user,
// directory and exact domain list, so opening a shared project grants nothing.
async function locations(root, userData) {
  const { dir, key } = await projectIdentity(root);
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
    return {
      domains,
      approved:
        allowedDomains.safeParse(domains).success &&
        JSON.stringify(domains) === JSON.stringify(approved),
    };
  } catch (error) {
    return { domains: [], approved: error.code === "ENOENT" };
  }
}

export async function saveNetwork(root, userData, input, grants) {
  const domains = domainsWithGrants(grants).parse(input);
  const { settings, approval } = await locations(root, userData);
  const content = JSON.stringify({ allowedDomains: domains }, null, 2) + "\n";
  if (Buffer.byteLength(content) > 32_768) {
    throw Error("Project network settings exceed 32 KiB.");
  }
  await fs.mkdir(path.dirname(approval), { recursive: true, mode: 0o700 });
  let previous;
  try {
    previous = await read(approval);
  } catch (error) {
    if (error.code && error.code !== "ENOENT") {
      throw error;
    }
  }
  await replace(approval, content);
  try {
    await replace(settings, content);
  } catch (error) {
    // A read-only project must not invalidate the last working approval
    // or leave a new approval behind for a file someone could add later.
    if (previous) {
      await replace(approval, JSON.stringify({ allowedDomains: previous }));
    } else {
      await fs.unlink(approval);
    }
    throw error;
  }
  return { domains, approved: true };
}
