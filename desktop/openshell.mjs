import { watchDenials } from "./project-log.mjs";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import path from "node:path";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { projectSkills } from "../out/skills.js";
import { allowedDomains } from "../out/domains.js";
import { promisify } from "node:util";
import { z } from "zod";

const run = promisify(execFile);
const policy = path.join(import.meta.dirname, "sandbox", "policy.yaml");
// Only the packaged filesystem policy and validated hostnames enter the
// generated policy. Never load policy text or executable paths from a project.
export async function sandboxPolicy(domains) {
  const hosts = allowedDomains
    .parse(domains)
    .flatMap(({ host, includeSubdomains }) => (includeSubdomains ? [host, "**." + host] : [host]));
  const base = await fs.readFile(policy, "utf8");
  if (!hosts.length) {
    return base;
  }
  const endpoints = hosts.map((host) => ({
    host,
    port: 443,
    protocol: "rest",
    enforcement: "enforce",
    access: "read-only",
  }));
  const rules = { project_assets: { endpoints, binaries: [{ path: "/usr/local/bin/node" }] } };
  const result = base.replace(
    /^network_policies: \{\}$/m,
    "network_policies: " + JSON.stringify(rules),
  );
  if (result === base) {
    throw Error("Missing network policy template");
  }
  return result;
}

async function withPolicy(domains, create) {
  const text = await sandboxPolicy(domains);
  const directory = await fs.mkdtemp(path.join(tmpdir(), "clawcut-policy-"));
  try {
    const file = path.join(directory, "policy.yaml");
    await fs.writeFile(file, text, { flag: "wx", mode: 0o600 });
    await create(file);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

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
export function startSandbox(cli, config, port, log, domains = []) {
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
  let configured = false;
  let skills = [];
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
    send({ config, port, skills });
    configured = true;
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
      await withPolicy(domains, (file) =>
        run(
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
            "clawcut-agent:2026.12.14-node26.15.1",
            "--policy",
            file,
            "--",
            "/usr/bin/sleep",
            "86400",
          ],
          { ...options, timeout: 300_000, signal },
        ),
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
    setSkills(items) {
      // Send only the approved Markdown over the isolated bridge, never file
      // paths, scripts, untrusted YAML metadata or a project directory mount.
      const next = projectSkills
        .parse(items)
        .filter((item) => item.approved && !item.builtIn)
        .map(({ name, description, instructions, automatic, manualOnly }) => ({
          name,
          description,
          instructions,
          automatic: automatic && !manualOnly,
        }));
      if (JSON.stringify(skills) !== JSON.stringify(next)) {
        skills = next;
        if (configured && !signal.aborted) {
          send({ skills });
        }
      }
    },
    check: (events, domain) => check(events, domain),
    download: (events, image) => check(events, image.hostname, image),
    web(events, url, asset, requestSignal) {
      if (!check) {
        throw Error("OpenShell network monitor unavailable.");
      }
      return check(events, url.hostname, url, { asset, signal: requestSignal });
    },
    async run(hostPort, requestSignal, timeout = 135_000) {
      signal.throwIfAborted();
      requestSignal.throwIfAborted();
      if (active) {
        throw Error("Wait for the current request");
      }
      const turn = randomUUID();
      const timer = setTimeout(() => stop(Error("OpenClaw request timed out.")), timeout);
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
