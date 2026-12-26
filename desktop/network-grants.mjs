import { randomUUID } from "node:crypto";
import { assign, createActor, createMachine, fromCallback, fromPromise } from "xstate";
import {
  domainsWithGrants,
  fitsNetworkPolicy,
  networkLimit,
  literalPath,
  networkDecision,
  networkPrompt,
  pathPrefix,
} from "../out/domains.js";
import { projectNetwork, saveNetwork } from "./project-network.mjs";

export class NetworkError extends Error {}

export function permits(domains, { hostname, pathname }) {
  return domains.some(
    ({ host, includeSubdomains, pathPrefix }) =>
      (hostname === host || (includeSubdomains && hostname.endsWith("." + host))) &&
      (!pathPrefix ||
        (literalPath.safeParse(pathname).success &&
          (pathname === pathPrefix || pathname.startsWith(pathPrefix + "/")))),
  );
}

// Re-read the folder after human review and before each new request. A
// shared list or external edit must never be approved along with a new rule.
export async function checkedNetwork(session, userData) {
  const { domains, approved } = await projectNetwork(session.root, userData);
  if (
    !approved ||
    !session.network.approved ||
    JSON.stringify(domains) !== JSON.stringify(session.network.domains)
  ) {
    throw new NetworkError("Review changed network permissions in Agent Settings → Network.");
  }
  return domains;
}

const capture = assign({ task: ({ event }) => event.task });
const reject =
  (reason) =>
  ({ context }) =>
    context.task?.reject(new NetworkError(reason));
const failed = {
  target: "idle",
  actions: ({ context, event }) => context.task.reject(event.error),
};
const cancelled = { target: "idle", actions: reject("Network request cancelled.") };
const matching = ({ context, event }) =>
  context.task.prompt.token === event.token && !context.task.signal.aborted;

// The renderer may select a lifetime and scope, never the destination. Each
// redirect gets a new single-use token even within the same Agent request.
const machine = createMachine({
  context: () => ({ grants: [] }),
  initial: "idle",
  on: {
    CLOSE: { target: ".closed", actions: reject("Project closed.") },
  },
  states: {
    idle: {
      entry: assign({ task: undefined, decision: undefined }),
      on: {
        REQUEST: { target: "review", actions: capture },
        // Drop access before applying the reduction. If OpenShell cannot
        // confirm it, the sandbox closes and retries read this reduced list.
        REVOKE: {
          target: "updating",
          actions: [capture, assign({ grants: ({ event }) => event.grants })],
        },
      },
    },
    review: {
      invoke: {
        src: fromCallback(({ input, sendBack }) => {
          const cancel = () => sendBack({ type: "CANCEL" });
          input.addEventListener("abort", cancel, { once: true });
          return () => input.removeEventListener("abort", cancel);
        }),
        input: ({ context }) => context.task.signal,
      },
      after: {
        120_000: { target: "idle", actions: reject("Network approval expired. Ask again.") },
      },
      on: {
        CANCEL: cancelled,
        DECIDE: [
          {
            guard: (args) => matching(args) && args.event.choice === "deny",
            target: "idle",
            actions: reject("Network access denied."),
          },
          {
            guard: (args) =>
              matching(args) &&
              args.event.choice === "once" &&
              !args.context.task.prompt.sessionHostOnly,
            target: "once",
          },
          {
            guard: (args) => {
              const { event, context } = args;
              const { prompt } = context.task;
              if (!matching(args)) {
                return false;
              }
              if (prompt.sessionHostOnly) {
                return event.choice === "session" && event.wholeHost;
              }
              return (
                (event.choice === "session" || event.choice === "project") &&
                (event.wholeHost || !!prompt.pathPrefix)
              );
            },
            target: "updating",
            actions: assign({ decision: ({ event }) => event }),
          },
        ],
      },
    },
    once: {
      // Stay occupied through revocation, even if the caller stops the fetch.
      invoke: {
        src: fromPromise(({ input }) => input.task.once(input.grants)),
        input: ({ context }) => context,
        onDone: {
          target: "idle",
          actions: ({ context, event }) => context.task.resolve({ result: event.output }),
        },
        onError: failed,
      },
    },
    updating: {
      invoke: {
        src: fromPromise(({ input, signal }) =>
          input.task.update(input.grants, input.decision, signal),
        ),
        input: ({ context }) => context,
        onDone: {
          target: "idle",
          actions: [
            assign({ grants: ({ event }) => event.output }),
            ({ context }) => context.task.resolve(),
          ],
        },
        onError: failed,
      },
    },
    closed: {
      type: "final",
      entry: assign({ grants: [], task: undefined, decision: undefined }),
    },
  },
});

const projects = new WeakMap();
export function networkGrants(session) {
  if (projects.has(session)) {
    return projects.get(session);
  }
  const actor = createActor(machine).start();
  function send(event) {
    const snapshot = actor.getSnapshot();
    if (snapshot.status !== "active" || !snapshot.can(event)) {
      throw new NetworkError("Network request expired or busy.");
    }
    actor.send(event);
  }
  const api = {
    get rules() {
      return actor.getSnapshot().context.grants;
    },
    get prompt() {
      const snapshot = actor.getSnapshot();
      return snapshot.matches("review") ? snapshot.context.task.prompt : undefined;
    },
    async decide(input) {
      const decision = networkDecision.parse(input);
      const { task } = actor.getSnapshot().context;
      send({ type: "DECIDE", ...decision });
      if (decision.choice === "session" || decision.choice === "project") {
        await task.promise;
      }
    },
    async revoke(rule, apply) {
      const current = actor.getSnapshot().context.grants;
      const grants = rule
        ? current.filter(
            (entry) => entry.host !== rule.host || entry.pathPrefix !== rule.pathPrefix,
          )
        : [];
      if (grants.length === current.length) {
        throw new NetworkError("Session grant expired.");
      }
      const task = Promise.withResolvers();
      send({
        type: "REVOKE",
        grants,
        task: {
          ...task,
          async update() {
            await apply(grants);
            return grants;
          },
        },
      });
      return task.promise;
    },
    async request(url, method, { signal, check, userData, fetch }) {
      signal.throwIfAborted();
      const literal = literalPath.safeParse(url.pathname).success;
      // Some encodings cannot be matched literally in a path policy. Offer
      // only an explicit host-wide session decision for encoded parentheses
      // and UTF-8. Never rewrite the request or accept encoded separators.
      if (
        !literal &&
        !literalPath.safeParse(url.pathname.replaceAll(/%(?:28|29|[89a-f][0-9a-f])/gi, "x")).success
      ) {
        throw new NetworkError(
          "This path can’t be approved safely. Use a direct link without wildcards or encoded separators.",
        );
      }
      const directory = url.pathname.slice(0, url.pathname.lastIndexOf("/")) || url.pathname;
      const prompt = networkPrompt.parse({
        token: randomUUID(),
        method,
        url: url.href,
        ...(literal
          ? { pathPrefix: pathPrefix.safeParse(directory).data }
          : { sessionHostOnly: true }),
      });
      async function current() {
        const domains = await checkedNetwork(session, userData);
        check();
        return domains;
      }
      const task = Promise.withResolvers();
      send({
        type: "REQUEST",
        task: {
          ...task,
          signal,
          prompt,
          async once(grants) {
            const domains = await current();
            if (!fitsNetworkPolicy([...domains, ...grants], url)) {
              throw new NetworkError(networkLimit);
            }
            return session.agent.withOnce(domains, grants, prompt, fetch);
          },
          async update(grants, decision, lifetime) {
            const domains = await current();
            const rule = {
              host: url.hostname,
              includeSubdomains: false,
              ...(!decision.wholeHost && { pathPrefix: prompt.pathPrefix }),
            };
            const persist = decision.choice === "project";
            const next = domainsWithGrants(persist ? grants : domains).safeParse([
              ...(persist ? domains : grants),
              rule,
            ]);
            if (!next.success) {
              throw new NetworkError(next.error.issues[0].message);
            }
            if (!persist) {
              await session.agent.setNetwork(domains, next.data);
              return next.data;
            }
            try {
              session.network = await saveNetwork(session.root, userData, next.data, grants);
            } catch {
              throw new NetworkError(
                "Could not save permissions. Check the project folder and the 32 KiB settings limit.",
              );
            }
            // A committed project permission outlives the request. Finish
            // syncing unless the project closed. fetch() checks cancellation.
            lifetime.throwIfAborted();
            try {
              await session.agent.setNetwork(session.network.domains, grants);
            } catch {
              throw new NetworkError(
                "Project permission saved. It could not be applied. Reopen the project before retrying.",
              );
            }
            return grants;
          },
        },
      });
      const once = await task.promise;
      return once ? once.result : fetch();
    },
    close: () => actor.send({ type: "CLOSE" }),
  };
  projects.set(session, api);
  return api;
}
