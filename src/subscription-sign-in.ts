import { assign, fromPromise, setup } from "xstate";
import { z } from "zod";

export const subscriptions = {
  chatgpt: {
    key: "chatgpt",
    name: "ChatGPT",
    tab: "openai",
    label: "OpenAI",
    models: "chatgptModels",
    connect: "connectChatGPT",
    signOut: "signOutChatGPT",
    status: "chatgptSetupStatus",
  },
  copilot: {
    key: "copilot",
    name: "GitHub Copilot",
    tab: "copilot",
    label: "GitHub Copilot",
    models: "copilotModels",
    connect: "connectCopilot",
    signOut: "signOutCopilot",
    status: "copilotSetupStatus",
  },
} as const;
export type Subscription = (typeof subscriptions)[keyof typeof subscriptions];

export function selectedSubscription(choice?: string) {
  return Object.values(subscriptions).find((plan) => choice?.startsWith("@" + plan.key + "/"));
}

export const profileStatus = z.enum(["none", "saved", "unknown"]);
export const setupStatus = z.enum(["waiting", "connected", "certificate", "failed"]);
type Services = {
  launch: () => Promise<number | null>;
  check: (since: number) => Promise<z.infer<typeof setupStatus>>;
  refreshModels: () => void;
  signOut: () => Promise<boolean>;
};
type Context = Services & { since: number };
type Event = { type: "CONNECT" | "STOP_WAITING" | "REFRESH" | "SIGN_OUT" };

export const subscriptionSignIn = setup({
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, typescript/no-unnecessary-type-assertion
  types: {} as { context: Context; input: Services; events: Event },
  actors: {
    launch: fromPromise(({ input }: { input: Services }) => input.launch()),
    signOut: fromPromise(({ input }: { input: Services }) => input.signOut()),
    check: fromPromise(({ input }: { input: Context }) => input.check(input.since)),
  },
  delays: { timeout: 10 * 60_000, poll: 1500 },
  actions: { refreshModels: ({ context }) => context.refreshModels() },
}).createMachine({
  id: "subscriptionSignIn",
  context: ({ input }) => ({ ...input, since: 0 }),
  initial: "available",
  states: {
    available: {
      initial: "idle",
      on: {
        CONNECT: "opening",
        SIGN_OUT: "signingOut",
        REFRESH: { target: ".idle", actions: "refreshModels" },
      },
      states: {
        idle: {},
        connected: {},
        launchFailed: {},
        certificate: {},
        failed: {},
        timedOut: {},
        stopped: {},
        signedOut: {},
        signOutFailed: {},
      },
    },
    signingOut: {
      exit: "refreshModels",
      invoke: {
        src: "signOut",
        input: ({ context }) => context,
        onDone: [
          { guard: ({ event }) => event.output, target: "available.signedOut" },
          { target: "available" },
        ],
        onError: "available.signOutFailed",
      },
    },
    opening: {
      invoke: {
        src: "launch",
        input: ({ context }) => context,
        onDone: [
          { guard: ({ event }) => event.output === null, target: "available" },
          { target: "waiting", actions: assign({ since: ({ event }) => event.output ?? 0 }) },
        ],
        onError: "available.launchFailed",
      },
    },
    // Terminal owns the login. Stopping here only stops watching its result.
    waiting: {
      initial: "checking",
      exit: "refreshModels",
      after: { timeout: "available.timedOut" },
      on: { STOP_WAITING: "available.stopped" },
      states: {
        checking: {
          invoke: {
            src: "check",
            input: ({ context }) => context,
            onDone: [
              { guard: ({ event }) => event.output === "waiting", target: "delay" },
              {
                guard: ({ event }) => event.output === "connected",
                target: "#subscriptionSignIn.available.connected",
              },
              {
                guard: ({ event }) => event.output === "certificate",
                target: "#subscriptionSignIn.available.certificate",
              },
              { target: "#subscriptionSignIn.available.failed" },
            ],
            onError: "#subscriptionSignIn.available.failed",
          },
        },
        delay: { after: { poll: "checking" } },
      },
    },
  },
});
