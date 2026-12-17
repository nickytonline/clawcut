import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";

const run = promisify(execFile);
const policy = path.join(import.meta.dirname, "sandbox", "policy.yaml");
const packet = z.strictObject({
  id: z.uuid(),
  path: z.enum(["/mcp", "/v1/chat/completions"]),
  auth: z.string().regex(/^Bearer [a-f0-9-]{36}$/),
  body: z.string().max(1_000_000),
});

// The guest cannot select a host, port, method, provider, or arbitrary headers.
async function forward(message, port, signal) {
  const { id, path: route, auth, body } = packet.parse(message);
  const response = await fetch("http://127.0.0.1:" + port + route, {
    method: "POST",
    signal,
    redirect: "error",
    headers: {
      Authorization: auth,
      Accept: "application/json, text/event-stream",
      "Content-Type": "application/json",
    },
    body,
  });
  return {
    id,
    status: response.status,
    type: response.headers.get("content-type") ?? "text/plain",
    body: await response.text(),
  };
}

export async function exchange(input, output, config, port, signal) {
  const lines = createInterface({ input });
  let ready = false;
  let stdout;
  try {
    for await (const line of lines) {
      const message = JSON.parse(line);
      if (!ready) {
        const probe = z.strictObject({ denied: z.enum(["EACCES", "EPERM"]) }).parse(message);
        process.stderr.write(
          "OpenShell: /sandbox write succeeded, /clawcut-denied.txt read blocked (" +
            probe.denied +
            ")\n",
        );
        ready = true;
        output.write(JSON.stringify({ config, port }) + "\n");
      } else if (stdout !== undefined) {
        throw Error("Unexpected sandbox output");
      } else if ("stdout" in message) {
        stdout = z.string().max(1_048_576).parse(message.stdout);
        output.end();
      } else {
        output.write(JSON.stringify(await forward(message, port, signal)) + "\n");
      }
    }
    if (stdout === undefined) {
      throw Error("Incomplete OpenShell response");
    }
    return stdout;
  } finally {
    lines.close();
  }
}

export async function runSandbox(cli, config, port, signal) {
  const endpoint = process.env.CLAWCUT_OPENSHELL_GATEWAY ?? "https://localhost:17670";
  if (!/^https?:\/\/(?:127\.0\.0\.1|localhost):\d{1,5}$/.test(endpoint)) {
    throw Error("CLAWCUT_OPENSHELL_GATEWAY must point to localhost or 127.0.0.1.");
  }
  const name = "clawcut-" + randomUUID().replaceAll("-", "").slice(0, 16);
  const args = ["--gateway-endpoint", endpoint, "sandbox"];
  const options = {
    cwd: import.meta.dirname,
    env: { HOME: process.env.HOME, PATH: process.env.PATH },
  };
  let created = false;
  try {
    await run(
      cli,
      [
        ...args,
        "create",
        "--name",
        name,
        "--detach",
        "--no-keep",
        "--no-auto-providers",
        "--from",
        "clawcut-agent:2026.12.14",
        "--policy",
        policy,
        "--",
        "/usr/bin/sleep",
        "360",
      ],
      { ...options, timeout: 300_000, signal },
    );
    created = true;
    const exec = run(
      cli,
      [
        ...args,
        "exec",
        "-n",
        name,
        "--no-tty",
        "--no-login-shell",
        "--timeout",
        "135",
        "--",
        "/usr/local/bin/node",
        "/usr/local/lib/clawcut-bridge.mjs",
      ],
      { ...options, timeout: 140_000, signal, maxBuffer: 6_000_000 },
    );
    const child = exec.child;
    child.stdin.on("error", () => child.kill());
    try {
      const [, stdout] = await Promise.all([
        exec,
        exchange(child.stdout, child.stdin, config, port, signal),
      ]);
      return stdout;
    } finally {
      child.kill();
    }
  } catch (error) {
    if (signal.aborted) {
      throw Error("Agent request cancelled.", { cause: error });
    }
    throw Error(
      created
        ? "OpenShell isolation check or OpenClaw execution failed. Check the policy and rebuild the agent image."
        : "Could not create an OpenShell sandbox. Check the local gateway and run npm run setup:openclaw.",
      { cause: error },
    );
  } finally {
    // A cancelled create can still finish remotely. The bounded main process
    // and --no-keep also remove any instance the CLI could not reach.
    await run(cli, [...args, "delete", name], { ...options, timeout: 15_000 }).catch(() => {
      if (created) {
        process.stderr.write("Check OpenShell cleanup for " + name + "\n");
      }
    });
  }
}
