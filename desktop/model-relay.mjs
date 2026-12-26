import { assign, createMachine, fromPromise } from "xstate";

const respond = assign({ delta: ({ event }) => event.output });
const invalidResponse = {
  guard: ({ context, event }) =>
    context.invalid && ["ZodError", "SyntaxError"].includes(event.error?.name),
  target: "invalid",
  actions: assign(({ context }) => context.invalid()),
};

// One actor per Gateway turn. MCP discovery and tool execution belong to
// the broker. Only its completed result can unlock a second HTTP response.
export const modelRelay = createMachine(
  {
    context: ({ input }) => input,
    initial: "waiting",
    on: { CANCEL: ".cancelled" },
    states: {
      waiting: { on: { REQUEST: "validating" } },
      validating: {
        invoke: {
          src: fromPromise(({ input }) => input.validate(input.request)),
          input: ({ context, event }) => ({ validate: context.validate, request: event.request }),
          onDone: [
            {
              guard: ({ event }) => event.output === undefined,
              target: "completed",
              actions: assign({
                delta: { content: JSON.stringify({ answer: "ready", edits: [] }) },
              }),
            },
            {
              target: "requesting",
              actions: assign({
                timeout: ({ event }) => event.output.timeout,
                started: () => performance.now(),
              }),
            },
          ],
          onError: [
            invalidResponse,
            {
              // No prompt has left the host, so the caller can safely start again.
              guard: ({ event }) => event.error?.toolsMissing === true,
              target: "failed",
              actions: assign({ failure: ({ event }) => event.error }),
            },
            "failed",
          ],
        },
      },
      requesting: {
        after: { deadline: { target: "failed", actions: "providerFailed" } },
        invoke: {
          src: fromPromise(({ input, signal }) => input.provide(input.body, signal)),
          input: ({ context, event }) => ({ provide: context.provide, body: event.output.body }),
          onDone: "deciding",
          onError: [invalidResponse, { target: "failed", actions: "providerFailed" }],
        },
      },
      deciding: {
        invoke: {
          src: fromPromise(({ input }) => input.decide(input.text, input.started)),
          input: ({ context, event }) => ({
            decide: context.decide,
            started: context.started,
            text: event.output,
          }),
          onDone: [
            {
              guard: ({ event }) => !!event.output.tool_calls,
              target: "awaitingResult",
              actions: respond,
            },
            { target: "completed", actions: respond },
          ],
          onError: [invalidResponse, "failed"],
        },
      },
      awaitingResult: {
        on: {
          REQUEST: {
            guard: ({ event }) => !!event.result,
            target: "completed",
            actions: assign({
              delta: ({ event }) => ({
                content: JSON.stringify(
                  event.result.agentCall ? { status: "accepted" } : event.result,
                ),
              }),
            }),
          },
        },
      },
      completed: { type: "final" },
      invalid: { type: "final" },
      // A failed turn has a failure and no delta. The host reports the failure.
      failed: {
        type: "final",
        entry: assign({
          failure: ({ context }) =>
            context.failure ?? Error("OpenClaw request failed. Check the model and provider."),
        }),
      },
      cancelled: { type: "final" },
    },
  },
  {
    delays: { deadline: ({ context }) => context.timeout },
    actions: {
      providerFailed: assign({
        failure: ({ context, event }) => {
          const durationMs = Math.round(performance.now() - context.started);
          const timedOut =
            !("error" in event) ||
            event.error?.name === "TimeoutError" ||
            durationMs >= context.timeout;
          return context.providerFailure({ timedOut, durationMs, timeout: context.timeout });
        },
      }),
    },
  },
);
