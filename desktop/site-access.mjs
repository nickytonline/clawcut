import { execFile } from "node:child_process";
import { networkInterfaces } from "node:os";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import fs from "node:fs/promises";
import { isIP } from "node:net";
import path from "node:path";
import { assign, createActor, createMachine, fromCallback, fromPromise } from "xstate";
import { z } from "zod";
import { privateAddress, siteDecision, siteOrigin, sitePrompt } from "../out/sites.js";
import { projectIdentity, replace } from "./project-files.mjs";

export class SiteError extends Error {}
const pin = z.strictObject({ origin: siteOrigin, address: z.string().refine(privateAddress) });
const pins = pin.array().max(64);
const same = (a, b) => a.origin === b.origin && a.address === b.address;
const without = (list, site) => list.filter((entry) => entry.origin !== site.origin);
const add = (list, site) => pins.parse([...without(list, site), site]);

const run = promisify(execFile);

// The Docker bridge is allocated at runtime. Never turn a gateway, the
// editor machine or a known host alias into a site exception.
export async function verifySiteAddress(
  address,
  docker = run,
  interfaces = networkInterfaces(),
  resolve = lookup,
) {
  if (!privateAddress(address)) {
    throw new SiteError("This address cannot be approved.");
  }
  const protectedIPs = new Set(
    Object.values(interfaces)
      .flat()
      .map((item) => item.address),
  );
  try {
    const options = { timeout: 5000, windowsHide: true, cwd: import.meta.dirname };
    const { stdout } = await docker(
      "docker",
      ["network", "ls", "--filter", "driver=bridge", "--quiet"],
      options,
    );
    const ids = z
      .array(z.string().regex(/^[a-f0-9]{12,64}$/))
      .min(1)
      .parse(stdout.trim().split(/\s+/));
    const networks = await docker(
      "docker",
      ["network", "inspect", "--format", "{{json .IPAM.Config}}", ...ids],
      options,
    );
    const gateways = networks.stdout
      .trim()
      .split("\n")
      .flatMap((row) => JSON.parse(row) ?? [])
      .map((config) => config.Gateway)
      .filter(isIP);
    if (!gateways.length) {
      throw Error("No gateway found");
    }
    for (const gateway of gateways) {
      protectedIPs.add(gateway);
    }
    const aliases = await Promise.all(
      ["host.docker.internal", "gateway.docker.internal", "host.openshell.internal"].map((name) =>
        resolve(name, { all: true }).catch(() => []),
      ),
    );
    for (const answer of aliases.flat()) {
      protectedIPs.add(answer.address);
    }
  } catch {
    throw new SiteError(
      "Could not check the Docker network. Check Docker and its CLI before approving this site.",
    );
  }
  if (protectedIPs.has(address)) {
    throw new SiteError("Request blocked. This computer and Docker gateways cannot be approved.");
  }
}

// A lookup supplies a candidate for review, never a connection. Only the
// sandbox may contact the site and its proxy must enforce the reviewed IP.
export async function resolveSite(url, resolve = lookup) {
  if (!siteOrigin.safeParse(url.origin).success) {
    return;
  }
  const host = url.hostname.replaceAll(/^\[|\]$/g, "");
  const answers = isIP(host)
    ? [{ address: host }]
    : await resolve(host, { all: true }).catch(() => []);
  const distinct = [...new Set(answers.map((entry) => entry.address))];
  if (!distinct.length || !distinct.every(privateAddress)) {
    return;
  }
  const [address] = distinct.sort((a, b) => isIP(a) - isIP(b) || a.localeCompare(b));
  return pin.parse({ origin: url.origin, address });
}

async function location(session, userData) {
  const { key } = await projectIdentity(session.root);
  return path.join(userData, "project-permissions", key + ".sites.json");
}

// Private addresses stay on this computer. A copied .clawcut/network.json
// cannot request an exception, even when the user approves its domain list.
export async function savedSites(session, userData) {
  const file = await location(session, userData);
  try {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.size > 32_768) {
      throw Error("Invalid site permissions");
    }
    return pins.parse(JSON.parse(await fs.readFile(file, "utf8")));
  } catch (error) {
    if (error.code === "ENOENT") {
      return [];
    }
    // A damaged file never grants access. The next explicit approval
    // replaces it without blocking access to unrelated project settings.
    if (!error.code) {
      return [];
    }
    throw new SiteError("Could not read saved site permissions.");
  }
}
export async function saveSites(session, userData, sites) {
  const file = await location(session, userData);
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await replace(file, JSON.stringify(pins.parse(sites)));
}

const reject =
  (message) =>
  ({ context }) =>
    context.pending?.reject(new SiteError(message));
const matches = ({ context, event }) =>
  event.token === context.pending.prompt.token && !context.pending.signal.aborted;
const accept = ({ context }) => context.pending.resolve();
const machine = createMachine({
  initial: "idle",
  context: () => ({ temporary: [] }),
  on: { CLOSE: { target: ".closed", actions: reject("Project closed.") } },
  states: {
    idle: {
      entry: assign({ pending: undefined }),
      on: {
        REVIEW: { target: "review", actions: assign({ pending: ({ event }) => event.task }) },
        REVOKE: {
          actions: assign({
            temporary: ({ context, event }) =>
              context.temporary.filter((item) => event.origin && item.origin !== event.origin),
          }),
        },
      },
    },
    review: {
      after: { 120_000: { target: "idle", actions: reject("Permission expired. Ask again.") } },
      invoke: {
        src: fromCallback(({ input, sendBack }) => {
          const cancel = () => sendBack({ type: "CANCEL" });
          input.addEventListener("abort", cancel, { once: true });
          return () => input.removeEventListener("abort", cancel);
        }),
        input: ({ context }) => context.pending.signal,
      },
      on: {
        CANCEL: { target: "idle", actions: reject("Request cancelled.") },
        DECIDE: [
          {
            guard: (args) => matches(args) && args.event.choice === "deny",
            target: "idle",
            actions: reject("Request blocked. Access denied."),
          },
          {
            guard: (args) => matches(args) && args.event.choice === "once",
            target: "idle",
            actions: accept,
          },
          {
            guard: (args) => matches(args) && args.event.choice === "session",
            target: "idle",
            actions: [
              assign({ temporary: ({ context }) => add(context.temporary, context.pending.site) }),
              accept,
            ],
          },
          { guard: (args) => matches(args) && args.event.choice === "project", target: "saving" },
        ],
      },
    },
    saving: {
      invoke: {
        src: fromPromise(({ input }) => input.save()),
        input: ({ context }) => context.pending,
        onDone: {
          target: "idle",
          actions: [
            assign({
              temporary: ({ context }) => without(context.temporary, context.pending.site),
            }),
            accept,
          ],
        },
        onError: {
          target: "idle",
          actions: reject("Could not save site access. Check permissions or remove unused sites."),
        },
      },
    },
    closed: { type: "final", entry: assign({ temporary: [], pending: undefined }) },
  },
});

const actors = new WeakMap();
export function siteAccess(session) {
  if (actors.has(session)) {
    return actors.get(session);
  }
  const actor = createActor(machine).start();
  function send(event) {
    const state = actor.getSnapshot();
    if (state.status !== "active" || !state.can(event)) {
      throw new SiteError("Permission expired or busy.");
    }
    actor.send(event);
  }
  const api = {
    get prompt() {
      const state = actor.getSnapshot();
      return state.matches("review") ? state.context.pending.prompt : undefined;
    },
    get temporary() {
      return actor.getSnapshot().context.temporary;
    },
    decide(data) {
      send({ type: "DECIDE", ...siteDecision.parse(data) });
    },
    revoke(origin) {
      send({ type: "REVOKE", origin });
    },
    async authorize(url, site, { signal, userData, check, events }) {
      const saved = await savedSites(session, userData);
      check();
      if ([...saved, ...api.temporary].some((entry) => same(entry, site))) {
        return;
      }
      if (without(api.temporary, site).length >= 64) {
        throw new SiteError("Remove an unused session permission first.");
      }
      const prompt = sitePrompt.parse({
        url: url.href,
        address: site.address,
        token: randomUUID(),
      });
      const task = Promise.withResolvers();
      events.record("Broker", "tool.denied", "Request blocked pending site approval", {}, "warn");
      send({
        type: "REVIEW",
        task: {
          ...task,
          signal,
          site,
          prompt,
          async save() {
            const current = await savedSites(session, userData);
            check();
            await saveSites(session, userData, add(current, site));
          },
        },
      });
      await task.promise;
      check();
      events.record("Clawcut", "network.policy", "Approved the requested site");
    },
    close: () => actor.send({ type: "CLOSE" }),
  };
  actors.set(session, api);
  return api;
}

// An origin permission is remembered by Clawcut. Each effective sandbox
// policy restricts the path and method. The broker dispatches one exact URL.
export function siteEndpoint(url, site) {
  const { origin, address } = pin.parse(site);
  if (
    url.origin !== origin ||
    url.username ||
    url.password ||
    url.hash ||
    !/^\/(?:[A-Za-z0-9._~!$&'()+,:=@-]|\/|%20|%[89A-F][A-F0-9])*$/.test(url.pathname) ||
    url.pathname.includes("//")
  ) {
    throw new SiteError("Use a direct link without credentials, wildcards or encoded separators.");
  }
  const target = new URL(url);
  // Keep the HTTP Host header and TLS identity. The proxy must be able
  // to resolve this name to the same IP or it will refuse the connection.
  const endpoint = {
    host: target.hostname.replaceAll(/^\[|\]$/g, ""),
    port: Number(target.port || (target.protocol === "https:" ? 443 : 80)),
    allowed_ips: [address + (isIP(address) === 6 ? "/128" : "/32")],
    protocol: "rest",
    enforcement: "enforce",
    rules: [{ allow: { method: "GET", path: target.pathname } }],
  };
  return { target, endpoint };
}
