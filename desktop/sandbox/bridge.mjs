// Runs inside the OpenShell image. stdout is reserved for the desktop protocol.
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createInterface } from "node:readline";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";

const home = "/sandbox";
const configPath = home + "/openclaw.json";
const send = (message) => process.stdout.write(JSON.stringify(message) + "\n");

// The image build verifies this harmless file is readable by the same non-root user.
// Missing files, a permissive policy, and unrelated I/O errors all fail closed.
await writeFile(home + "/probe", "ok", { flag: "wx" });
try {
  await readFile("/clawcut-denied.txt");
  throw Error("OpenShell allowed the out-of-workspace read");
} catch (error) {
  if (error.code !== "EACCES" && error.code !== "EPERM") {
    throw error;
  }
  send({ denied: error.code });
}

const pending = new Map();
const server = createServer((req, res) => {
  if (
    req.method !== "POST" ||
    !["/mcp", "/v1/chat/completions"].includes(req.url) ||
    req.headers.origin
  ) {
    res.writeHead(405).end();
    return;
  }
  const id = randomUUID();
  let size = 0;
  const chunks = [];
  req.on("data", (chunk) => {
    size += chunk.length;
    if (size > 1_000_000) {
      req.destroy();
      return;
    }
    chunks.push(chunk);
  });
  req.on("end", () => {
    pending.set(id, res);
    res.once("close", () => pending.delete(id));
    send({
      id,
      path: req.url,
      auth: req.headers.authorization,
      body: Buffer.concat(chunks).toString("utf8"),
    });
  });
});

const input = createInterface({ input: process.stdin });
const lines = input[Symbol.asyncIterator]();
const { config, port } = JSON.parse((await lines.next()).value);
await writeFile(configPath, JSON.stringify(config), { flag: "wx", mode: 0o600 });
await new Promise((resolve, reject) => {
  server.once("error", reject).listen(port, "127.0.0.1", resolve);
});

async function receive() {
  for await (const line of lines) {
    const { id, status, type, body } = JSON.parse(line);
    const res = pending.get(id);
    if (res) {
      res.writeHead(status, { "Content-Type": type }).end(body);
    }
  }
}
void receive().catch(() => process.exit(1));

try {
  const { stdout } = await promisify(execFile)(
    "/usr/local/bin/openclaw",
    [
      "agent",
      "--local",
      "--json",
      "--session-id",
      randomUUID(),
      "--message",
      "Review the current Clawcut request through the configured editor model.",
    ],
    {
      cwd: home,
      timeout: 120_000,
      env: {
        PATH: "/usr/local/bin:/usr/bin:/bin",
        HOME: home,
        TMPDIR: home,
        OPENCLAW_HOME: home,
        OPENCLAW_STATE_DIR: home,
        OPENCLAW_CONFIG_PATH: configPath,
      },
    },
  );
  send({ stdout });
} finally {
  server.closeAllConnections();
  server.close();
  input.close();
  process.stdin.pause();
}
