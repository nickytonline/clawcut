import { isDeepStrictEqual } from "node:util";
import { assign, createMachine, fromCallback, fromPromise } from "xstate";

// One actor per turn, shared across the separate HTTP requests for discovery,
// the tool call and any replays. Only the host can authorize a decision.
export const mediaAuthorization = createMachine(
  {
    context: ({ input }) => input,
    initial: "undiscovered",
    invoke: { src: "watchCancellation", input: ({ context }) => context.signal },
    on: { CANCEL: ".cancelled" },
    states: {
      undiscovered: { tags: "undiscovered", on: { DISCOVER: "waiting", CANCEL: "closed" } },
      closed: { tags: "undiscovered", type: "final" },
      waiting: {
        on: { AUTHORIZE: { guard: "active", target: "authorized", actions: "remember" } },
      },
      authorized: {
        on: {
          AUTHORIZE: { guard: "active", actions: "remember" },
          CALL: {
            guard: ({ context, event }) =>
              !context.signal?.aborted && isDeepStrictEqual(event.decision, context.expected),
            target: "running",
          },
        },
      },
      running: {
        invoke: {
          src: "execute",
          input: ({ context }) => context,
          onDone: "completed",
          onError: "failed",
        },
      },
      completed: { type: "final", output: ({ event }) => event.output },
      failed: { type: "final", output: ({ event }) => ({ error: event.error }) },
      cancelled: { type: "final", output: () => ({ error: Error("Media request cancelled.") }) },
    },
    output: ({ event }) => event.output,
  },
  {
    guards: { active: ({ context }) => context.enabled && !context.signal?.aborted },
    actions: { remember: assign({ expected: ({ event }) => event.decision }) },
    actors: {
      execute: fromPromise(({ input, signal }) => input.execute(input.expected, signal)),
      watchCancellation: fromCallback(({ input: signal, sendBack }) => {
        const cancel = () => sendBack({ type: "CANCEL" });
        if (signal?.aborted) {
          cancel();
          return;
        }
        signal?.addEventListener("abort", cancel, { once: true });
        return () => signal?.removeEventListener("abort", cancel);
      }),
    },
  },
);
