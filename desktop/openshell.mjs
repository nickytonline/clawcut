import { siteEndpoint, verifySiteAddress } from "./site-access.mjs";
import { publicDestinations } from "./public-destinations.mjs";
import { openShellEndpoint, agentImage } from "./openshell-config.mjs";
import { watchDenials } from "./project-log.mjs";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import path from "node:path";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { projectSkills } from "../out/skills.js";
import {
  allowedDomains,
  domainName,
  fitsNetworkPolicy,
  networkLimit,
  literalPath,
  networkPrompt,
} from "../out/domains.js";
import { isDeepStrictEqual, promisify } from "node:util";
import { parse } from "yaml";
import { z } from "zod";
import { createActor, fromCallback, fromPromise, toPromise } from "xstate";
import { sandboxLifecycle } from "./sandbox-lifecycle.mjs";

const run = promisify(execFile);
const policy = path.join(import.meta.dirname, "sandbox", "policy.yaml");
// OpenShell's read-only preset includes OPTIONS. Enumerate only the methods
// Clawcut uses. Group same-host paths so no endpoint masks another.
function networkRule(hosts) {
  const endpoints = Array.from(hosts, ([host, rules]) => ({
    host,
    port: 443,
    allowed_ips: publicDestinations,
    protocol: "rest",
    enforcement: "enforce",
    rules,
  }));
  return { endpoints, binaries: [{ path: "/usr/local/bin/node" }] };
}

// Only Clawcut constructs globs. Keep query strings out of policy files and
// command arguments. The broker passes the approved URL directly to one GET.
export async function sandboxPolicy(domains, temporary = [], once) {
  const hosts = new Map();
  const entries = [...allowedDomains.parse(domains), ...allowedDomains.parse(temporary)];
  if (!fitsNetworkPolicy(entries, once && new URL(once.url))) {
    throw Error(networkLimit);
  }
  for (const { host, includeSubdomains, pathPrefix } of entries) {
    const paths = pathPrefix ? [pathPrefix, pathPrefix + "/**"] : ["/**"];
    for (const name of includeSubdomains ? [host, "**." + host] : [host]) {
      const rules = hosts.get(name) ?? [];
      for (const path of paths) {
        for (const method of ["GET", "HEAD"]) {
          rules.push({ allow: { method, path } });
        }
      }
      hosts.set(name, rules);
    }
  }
  const base = await fs.readFile(policy, "utf8");
  if (!hosts.size && !once) {
    return base;
  }
  const rules = hosts.size ? { project_assets: networkRule(hosts) } : {};
  if (once) {
    const { method, url } = networkPrompt.parse(once);
    const { hostname, pathname } = new URL(url);
    const allow = { method, path: literalPath.parse(pathname) };
    rules.one_shot = networkRule([[domainName.parse(hostname), [{ allow }]]]);
  }
  const result = base.replace(
    /^network_policies: \{\}$/m,
    () => "network_policies: " + JSON.stringify(rules),
  );
  if (result === base) {
    throw Error("Missing network policy template");
  }
  return result;
}

// Verify before starting any guest Node process. An inherited global
// policy or a gateway that discarded allowed_ips must fail closed.
const effectiveNetwork = z.object({
  status: z.literal("effective"),
  policy_source: z.literal("sandbox"),
  scope: z.literal("sandbox"),
  policy: z.object({
    network_policies: z.record(z.string(), z.unknown()).default({}),
  }),
});

export function verifyNetworkPolicy(stdout, text) {
  const { policy } = effectiveNetwork.parse(JSON.parse(stdout));
  const expected = parse(text).network_policies;
  for (const [name, rule] of Object.entries(expected)) {
    rule.name ??= name;
  }
  if (!isDeepStrictEqual(policy.network_policies, expected)) {
    throw Error("OpenShell did not apply the requested network policy.");
  }
}

async function withPolicyFile(text, create) {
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
  // Relay HTTP errors verbatim. A network error response (status 0)
  // has no valid status line for the guest's HTTP server.
  if (response.status < 200 || response.status > 599) {
    throw Error("Invalid bridge response status");
  }
  return {
    id,
    status: response.status,
    type: response.headers.get("content-type") ?? "text/plain",
    body: await response.text(),
  };
}

// The bridge has one active turn. A late packet must never reach a later
// turn's listener, even when the OS reuses the same host port.
export function startSandbox(cli, config, port, log, domains = [], temporary = []) {
  const endpoint = openShellEndpoint();
  const name = "clawcut-" + randomUUID().replaceAll("-", "").slice(0, 11);
  const args = ["--gateway-endpoint", endpoint, "sandbox"];
  const options = {
    cwd: import.meta.dirname,
    env: { HOME: process.env.HOME, PATH: process.env.PATH },
  };
  const controller = new AbortController();
  const { signal } = controller;
  const ready = Promise.withResolvers();
  let check, creation;

  function createWithPolicy(file) {
    return run(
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
        agentImage,
        "--policy",
        file,
        "--",
        "/usr/bin/sleep",
        "86400",
      ],
      { ...options, timeout: 300_000, signal },
    );
  }

  function create() {
    creation = sandboxPolicy(domains, temporary).then(async (text) => {
      await withPolicyFile(text, createWithPolicy);
      return text;
    });
    return creation.then(verifyPolicy);
  }

  async function verifyPolicy(text) {
    const { stdout } = await run(
      cli,
      ["--gateway-endpoint", endpoint, "policy", "get", name, "--full", "-o", "json"],
      { ...options, timeout: 15_000, signal },
    );
    try {
      verifyNetworkPolicy(stdout, text);
    } catch (error) {
      log?.record(
        "OpenShell",
        "network.policy",
        "Could not verify network access. Check the gateway policy.",
        { sandbox: name },
        "error",
      );
      throw error;
    }
  }

  async function cleanup() {
    // Let the local create process settle and release its temporary policy first.
    const created = await creation.then(
      () => true,
      () => false,
    );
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

  function recordProbe(reason) {
    log?.record(
      "Bridge",
      "probe.denied",
      "Startup check wrote to /sandbox and blocked a read of /clawcut-denied.txt",
      { sandbox: name, operation: "FS:READ", reason },
    );
  }

  const bridge = fromCallback(({ receive, sendBack }) => {
    const fail = (error) => sendBack({ type: "ERROR", error });
    try {
      if (log) {
        check = watchDenials(cli, endpoint, name, options, signal, log);
      }
      const child = spawn(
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
      child.on("error", fail);
      child.once("exit", () => fail(Error("OpenClaw stopped")));
      child.stdin.on("error", fail);
      child.stderr.resume();
      const lines = createInterface({ input: child.stdout });
      const stream = lines[Symbol.asyncIterator]();
      async function read() {
        const { value, done } = await stream.next();
        if (done) {
          throw Error("OpenClaw stopped");
        }
        sendBack({ type: "PACKET", message: JSON.parse(value) });
      }
      receive((event) => {
        if (event.type === "READ") {
          void read().catch(fail);
        } else {
          child.stdin.write(JSON.stringify(event.message) + "\n");
        }
      });
      return () => {
        lines.close();
        child.kill();
      };
    } catch (error) {
      fail(error);
    }
  });
  const machine = sandboxLifecycle.provide({
    actors: {
      create: fromPromise(create),
      cleanup: fromPromise(cleanup),
      bridge,
      cancellation: fromCallback(({ input, sendBack }) => {
        const cancel = () => sendBack({ type: "CANCEL" });
        input.addEventListener("abort", cancel, { once: true });
        return () => input.removeEventListener("abort", cancel);
      }),
      forward: fromPromise(({ input, signal }) => {
        const { turn: _turn, ...message } = input.message;
        return forward(message, input.request.port, signal);
      }),
    },
  });
  const actor = createActor(machine, {
    input: { config, port, controller, ready, recordProbe },
  }).start();
  const closed = toPromise(actor);
  // Do not interrupt a submitted policy change on request cancellation. A
  // timed-out CLI may already have changed the gateway. Retire that sandbox
  // before returning if an update or a revocation cannot be confirmed.
  async function changePolicy(update) {
    try {
      signal.throwIfAborted();
      await update((command, ...flags) =>
        run(
          cli,
          [
            "--gateway-endpoint",
            endpoint,
            "policy",
            command,
            name,
            ...flags,
            "--wait",
            "--timeout",
            "20",
          ],
          { ...options, timeout: 25_000, signal },
        ),
      );
    } catch {
      log?.record(
        "OpenShell",
        "network.policy",
        "Policy update failed. Closing the sandbox.",
        { sandbox: name },
        "error",
      );
      actor.send({ type: "CLOSE" });
      await closed;
      throw Error("OpenShell could not confirm network permissions. The sandbox was closed.");
    }
  }
  async function setNetwork(project, grants, once) {
    // An incremental --add-endpoint requires an access preset. Replace the
    // complete live policy atomically so a scoped host never opens globally.
    const text = await sandboxPolicy(project, grants, once);
    await replaceNetwork(text);
  }

  function replaceNetwork(text) {
    return changePolicy(async (apply) => {
      await withPolicyFile(text, (file) => apply("set", "--policy", file));
      await verifyPolicy(text);
    });
  }
  function monitor(...args) {
    signal.throwIfAborted();
    if (!check) {
      throw Error("OpenShell network monitor unavailable.");
    }
    return check(...args);
  }
  return {
    signal,
    ready: ready.promise,
    setNetwork,
    async withOnce(project, grants, once, request) {
      await setNetwork(project, grants, once);
      try {
        return await request();
      } finally {
        if (!signal.aborted) {
          await changePolicy(async (apply) => {
            await apply("update", "--remove-rule", "one_shot");
            await verifyPolicy(await sandboxPolicy(project, grants));
          });
        }
      }
    },
    async site(events, url, asset, requestSignal, pin, project, grants) {
      const { target, endpoint } = siteEndpoint(url, pin);
      const original = await sandboxPolicy(project, grants);
      // Replace, rather than union with the public policy. Overlapping
      // wildcard rules must never inherit a private address or vice versa.
      const rules = {
        approved_site: { endpoints: [endpoint], binaries: [{ path: "/usr/local/bin/node" }] },
      };
      const text = (await sandboxPolicy([])).replace(
        /^network_policies: \{\}$/m,
        () => "network_policies: " + JSON.stringify(rules),
      );
      if (!text.includes("approved_site")) {
        throw Error("Missing network policy template");
      }
      requestSignal.throwIfAborted();
      await verifySiteAddress(pin.address);
      requestSignal.throwIfAborted();
      await replaceNetwork(text);
      try {
        requestSignal.throwIfAborted();
        return await monitor(events, target.hostname, target, {
          asset,
          signal: requestSignal,
          site: target.href,
        });
      } finally {
        if (!signal.aborted) {
          await replaceNetwork(original);
        }
      }
    },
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
      actor.send({ type: "SKILLS", skills: next });
    },
    check: (events, domain) => monitor(events, domain),
    download: (events, image) => monitor(events, image.hostname, image),
    web: (events, url, asset, requestSignal) =>
      monitor(events, url.hostname, url, { asset, signal: requestSignal }),
    async run(hostPort, requestSignal, timeout = 135_000) {
      signal.throwIfAborted();
      requestSignal.throwIfAborted();
      if (!actor.getSnapshot().can({ type: "RUN" })) {
        throw Error("Wait for the current request or sandbox startup");
      }
      const request = {
        ...Promise.withResolvers(),
        turn: randomUUID(),
        port: hostPort,
        signal: requestSignal,
        timeout,
      };
      actor.send({ type: "RUN", request });
      return request.promise;
    },
    close() {
      actor.send({ type: "CLOSE" });
      return closed;
    },
  };
}
