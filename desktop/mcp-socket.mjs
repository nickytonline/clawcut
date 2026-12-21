import { homedir } from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import { createConnection } from "node:net";
import { once } from "node:events";

export async function socketPath(home = homedir(), create = false) {
  const directory = path.join(home, ".clawcut-mcp");
  if (create) {
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  }
  const stat = await fs.lstat(directory);
  if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0) {
    throw Error("Clawcut requires a private, owner-only MCP directory.");
  }
  const file = path.join(directory, "editor.sock");
  if (Buffer.byteLength(file) > 103) {
    throw Error("Clawcut MCP socket path is too long.");
  }
  return file;
}

export async function connectSocket(file) {
  const socket = createConnection(file);
  await once(socket, "connect");
  return socket;
}
