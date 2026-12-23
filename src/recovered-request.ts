import { assign, setup } from "xstate";

type Event =
  | { type: "OBSERVE"; request?: string }
  | { type: "CANCEL" | "CANCEL_FAILED"; request: string };

// The editor can reconnect while the desktop is still answering. There is
// no local ask mutation in that case, so polling also owns completion.
export const recoveredRequest = setup<{ request?: string }, Event>({})
  .extend({
    actions: { refreshHistory: () => {} },
    guards: {
      sameRequest: ({ context, event }) => context.request === event.request,
      hasRequest: ({ event }) => !!event.request,
    },
  })
  .createMachine({
    context: {},
    initial: "idle",
    states: {
      idle: {
        entry: assign({ request: undefined }),
        on: { OBSERVE: { guard: "hasRequest", target: "active" } },
      },
      active: {
        entry: assign({ request: ({ event }) => event.request }),
        exit: "refreshHistory",
        on: {
          OBSERVE: [
            { guard: "sameRequest" },
            { guard: "hasRequest", target: "active", reenter: true },
            { target: "idle" },
          ],
        },
        initial: "running",
        states: {
          running: { on: { CANCEL: { guard: "sameRequest", target: "stopping" } } },
          stopping: { on: { CANCEL_FAILED: { guard: "sameRequest", target: "running" } } },
        },
      },
    },
  });
