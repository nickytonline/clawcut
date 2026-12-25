import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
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

// The Go listener owns the Windows ACL. It announces one private pipe per
// connection over inherited stdout. Its lifetime is tied to our stdin handle.
export async function listenWindows(adapter, accept, stopped) {
  if (!adapter) {
    throw Error("Missing Windows MCP helper.");
  }
  const child = spawn(adapter, ["--listen"], {
    windowsHide: true,
    stdio: ["pipe", "pipe", "inherit"],
  });
  const lines = createInterface({ input: child.stdout });
  const ready = Promise.withResolvers();
  const closed = Promise.withResolvers();
  const close = () => {
    child.kill();
    return closed.promise;
  };
  const timer = setTimeout(close, 10_000);
  child.once("error", ready.reject);
  child.stdin.on("error", close);
  child.once("close", () => {
    ready.reject(Error("Cannot start the private MCP pipe. Quit other copies of Clawcut."));
    stopped();
    closed.resolve();
  });
  lines.on("line", (line) => {
    if (line === "ready") {
      ready.resolve();
    } else if (/^\\\\\.\\pipe\\clawcut-mcp-S-[\d-]+-[0-9a-f]{48}$/.test(line)) {
      void connectSocket(line).then(accept, () => {
        // This client’s private pipe may already have expired. The listener
        // still owns the public endpoint and every other connected client.
      });
    } else {
      close();
    }
  });
  try {
    await ready.promise;
    return close;
  } finally {
    clearTimeout(timer);
  }
}
