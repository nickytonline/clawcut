// Runs inside the OpenShell image. stdout is reserved for the desktop protocol.
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createInterface } from "node:readline";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import { workspaceSkills } from "./workspace-skills.mjs";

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

let active;
const pending = new Map();
const server = createServer((req, res) => {
  const turn = active;
  if (
    !turn ||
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
      turn,
      path: req.url,
      auth: req.headers.authorization,
      body: Buffer.concat(chunks).toString("utf8"),
    });
  });
});

const input = createInterface({ input: process.stdin });
const lines = input[Symbol.asyncIterator]();
const { config, port, skills } = JSON.parse((await lines.next()).value);
const installSkills = await workspaceSkills(home);
await installSkills(skills);
const token = randomUUID();
config.gateway = {
  mode: "local",
  bind: "loopback",
  port: 18_789,
  auth: { mode: "token", token },
  http: { endpoints: { chatCompletions: { enabled: true } } },
  controlUi: { enabled: false },
};
await writeFile(configPath, JSON.stringify(config), { flag: "wx", mode: 0o600 });
await new Promise((resolve, reject) => {
  server.once("error", reject).listen(port, "127.0.0.1", resolve);
});

const gateway = spawn("/usr/local/bin/openclaw", ["gateway", "run"], {
  cwd: home,
  stdio: ["pipe", "pipe", "inherit"],
  env: {
    PATH: "/usr/local/bin:/usr/bin:/bin",
    HOME: home,
    TMPDIR: home,
    OPENCLAW_HOME: home,
    OPENCLAW_STATE_DIR: home,
    OPENCLAW_CONFIG_PATH: configPath,
  },
});
gateway.stdin.end();
gateway.stdout.resume();
gateway.on("error", () => process.exit(1));
gateway.on("exit", () => process.exit(1));
const base = "http://127.0.0.1:18789";

// Without a user or session key the Gateway creates a fresh session per request.
// Only the desktop broker knows the actual prompt and provider.
async function ask(turn) {
  active = turn;
  try {
    const response = await fetch(base + "/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "openclaw",
        messages: [
          {
            role: "user",
            content: "Review the current Clawcut request through the configured editor model.",
          },
        ],
        stream: false,
      }),
    });
    if (!response.ok) {
      throw Error("OpenClaw request failed");
    }
    const result = await response.json();
    send({ turn, content: result.choices[0].message.content });
  } catch {
    send({ turn, failed: true });
  } finally {
    active = undefined;
  }
}

try {
  // /healthz passes while startup is still pending. /readyz waits for chat admission.
  while (!(await fetch(base + "/readyz").catch(() => null))?.ok) {
    await delay(100);
  }
  send({ ready: true });
  for await (const line of lines) {
    const { turn, id, status, type, body, skills: update } = JSON.parse(line);
    if (update) {
      // This stream is ordered. Finish the refresh before accepting another turn.
      await installSkills(update);
    } else if (turn) {
      if (active) {
        throw Error("Concurrent turns");
      }
      // Keep reading stdin so the model and MCP calls can finish.
      void ask(turn);
    } else {
      pending.get(id)?.writeHead(status, { "Content-Type": type }).end(body);
    }
  }
} finally {
  gateway.kill();
  server.closeAllConnections();
  server.close();
}
