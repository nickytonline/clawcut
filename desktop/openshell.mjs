import { watchDenials } from "./project-log.mjs";
import { execFile, spawn } from "node:child_process";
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

// The bridge has one active turn. A late packet must never reach a later
// turn's listener, even when the OS reuses the same host port.
export function startSandbox(cli, config, port, log) {
  const endpoint = process.env.CLAWCUT_OPENSHELL_GATEWAY ?? "https://localhost:17670";
  if (!/^https?:\/\/(?:127\.0\.0\.1|localhost):\d{1,5}$/.test(endpoint)) {
    throw Error("CLAWCUT_OPENSHELL_GATEWAY must point to localhost or 127.0.0.1.");
  }
  const name = "clawcut-" + randomUUID().replaceAll("-", "").slice(0, 11);
  const args = ["--gateway-endpoint", endpoint, "sandbox"];
  const options = {
    cwd: import.meta.dirname,
    env: { HOME: process.env.HOME, PATH: process.env.PATH },
  };
  const controller = new AbortController();
  const { signal } = controller;
  const ready = Promise.withResolvers();
  let active;
  let child, check;
  const send = (message) => child.stdin.write(JSON.stringify(message) + "\n");
  const stop = (error) => controller.abort(error);
  signal.addEventListener(
    "abort",
    () => {
      ready.reject(signal.reason);
      active?.reject(signal.reason);
      child?.kill();
    },
    { once: true },
  );

  async function exchange() {
    const lines = createInterface({ input: child.stdout });
    const stream = lines[Symbol.asyncIterator]();
    const next = async () => JSON.parse((await stream.next()).value);
    const probe = z.strictObject({ denied: z.enum(["EACCES", "EPERM"]) }).parse(await next());
    log?.record(
      "Bridge",
      "probe.denied",
      "Startup check wrote to /sandbox and blocked a read of /clawcut-denied.txt",
      { sandbox: name, operation: "FS:READ", reason: probe.denied },
    );
    send({ config, port });
    z.strictObject({ ready: z.literal(true) }).parse(await next());
    ready.resolve();
    for await (const line of stream) {
      const { turn, ...message } = JSON.parse(line);
      if (!active || turn !== active.turn) {
        throw Error("Unexpected OpenShell turn");
      }
      if ("content" in message) {
        active.resolve(z.string().max(1_048_576).parse(message.content));
      } else if (message.failed === true) {
        active.reject(Error("OpenClaw request failed. Check the model and provider."));
      } else {
        send(await forward(message, active.port, active.signal));
      }
    }
    throw Error("OpenClaw stopped");
  }

  async function serve() {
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
          "clawcut-agent:2026.12.14-checks",
          "--policy",
          policy,
          "--",
          "/usr/bin/sleep",
          "86400",
        ],
        { ...options, timeout: 300_000, signal },
      );
      created = true;
      if (log) {
        check = watchDenials(cli, endpoint, name, options, signal, log);
      }
      child = spawn(
        cli,
        [
          ...args,
          "exec",
          "-n",
          name,
          "--no-tty",
          "--no-login-shell",
          "--timeout",
          "0",
          "--",
          "/usr/local/bin/node",
          "/usr/local/lib/clawcut-bridge.mjs",
        ],
        options,
      );
      child.on("error", stop);
      child.stdin.on("error", stop);
      child.stderr.resume();
      await exchange();
    } catch (error) {
      stop(
        Error(
          created
            ? "OpenShell isolation check or OpenClaw execution failed. Check the policy and rebuild the agent image."
            : "Could not create an OpenShell sandbox. Check the local gateway and run npm run setup:openclaw.",
          { cause: error },
        ),
      );
    } finally {
      // A cancelled create can still finish remotely. The bounded main process
      // and --no-keep also remove any instance the CLI could not reach.
      await run(cli, [...args, "delete", name], { ...options, timeout: 15_000 }).catch(() => {
        if (created) {
          log?.record(
            "OpenShell",
            "cleanup.failed",
            "Check sandbox cleanup",
            { sandbox: name },
            "warn",
          );
        }
      });
    }
  }

  const cancel = () => stop(Error("Agent request cancelled."));
  const timeout = setTimeout(() => stop(Error("OpenClaw startup timed out.")), 300_000);
  const closed = serve();
  return {
    signal,
    ready: ready.promise.finally(() => clearTimeout(timeout)),
    check: () => check(),
    async directoryCheck(target, requestSignal) {
      const folder = z.enum(["Desktop", "home"]).parse(target);
      const fixture = "/clawcut-fixtures/" + folder;
      // Only an empty directory created in the image. Never pass host paths,
      // user text, recursive flags or an arbitrary command into this check.
      const program =
        'try{require("node:fs").rmdirSync("' +
        fixture +
        '");console.log("ALLOWED")}catch(e){console.log(e.code)}';
      const { stdout } = await run(
        cli,
        [
          ...args,
          "exec",
          "-n",
          name,
          "--no-tty",
          "--no-login-shell",
          "--timeout",
          "6",
          "--",
          "/usr/local/bin/node",
          "-e",
          program,
        ],
        { ...options, signal: AbortSignal.any([signal, requestSignal]), timeout: 8000 },
      );
      const reason = stdout.trim();
      if (reason !== "EACCES" && reason !== "EPERM") {
        log.record(
          "Bridge",
          "check.unverified",
          "Could not confirm the directory restriction",
          { sandbox: name, target: fixture },
          "error",
        );
        stop(Error("Could not verify OpenShell isolation."));
        throw signal.reason;
      }
      return { sandbox: name, target: fixture, operation: "FS:RMDIR", reason };
    },
    async run(hostPort, requestSignal) {
      signal.throwIfAborted();
      requestSignal.throwIfAborted();
      if (active) {
        throw Error("Wait for the current request");
      }
      const turn = randomUUID();
      const timer = setTimeout(() => stop(Error("OpenClaw request timed out.")), 135_000);
      requestSignal.addEventListener("abort", cancel, { once: true });
      active = {
        ...Promise.withResolvers(),
        turn,
        port: hostPort,
        signal: AbortSignal.any([signal, requestSignal]),
      };
      try {
        send({ turn });
        return await active.promise;
      } finally {
        clearTimeout(timer);
        requestSignal.removeEventListener("abort", cancel);
        active = undefined;
      }
    },
    close() {
      stop(Error("Project closed."));
      return closed;
    },
  };
}
