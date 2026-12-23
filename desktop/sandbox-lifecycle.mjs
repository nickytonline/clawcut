import { isDeepStrictEqual } from "node:util";
import { assign, cancel, createMachine, raise, sendTo } from "xstate";
import { z } from "zod";

const probe = z.strictObject({ denied: z.enum(["EACCES", "EPERM"]) });
const ready = z.strictObject({ ready: z.literal(true) });
const content = z.strictObject({ turn: z.uuid(), content: z.string().max(1_048_576) });
const failed = z.strictObject({ turn: z.uuid(), failed: z.literal(true) });

function shutdown(reason) {
  return {
    target: "#closing",
    actions: ({ context, event }) => {
      const error = reason(event);
      context.controller.abort(error);
      context.ready.reject(error);
      context.request?.reject(error);
    },
  };
}

const isolationFailure = shutdown(({ error }) =>
  Error(
    "OpenShell isolation check or OpenClaw execution failed. Check the policy and rebuild the agent image.",
    { cause: error },
  ),
);
const read = sendTo("bridge", { type: "READ" });
const write = (message) => sendTo("bridge", (args) => ({ type: "WRITE", message: message(args) }));
const updateSkills = assign({ skills: ({ event }) => event.skills });

// The bridge reads one line at a time. Leave a read pending while idle so an
// unsolicited packet fails closed. Resume after each host reply, in order.
const running = {
  entry: write(({ context }) => ({ turn: context.request.turn })),
  invoke: { src: "cancellation", input: ({ context }) => context.request.signal },
  after: { deadline: shutdown(() => Error("OpenClaw request timed out.")) },
  on: { CANCEL: shutdown(() => Error("Agent request cancelled.")) },
  initial: "receiving",
  states: {
    receiving: {
      on: {
        PACKET: [
          {
            guard: ({ context, event }) => event.message?.turn !== context.request.turn,
            ...isolationFailure,
          },
          {
            guard: ({ event }) => content.safeParse(event.message).success,
            target: "#turnReady",
            actions: ({ context, event }) => context.request.resolve(event.message.content),
          },
          {
            guard: ({ event }) => failed.safeParse(event.message).success,
            target: "#turnReady",
            actions: ({ context }) =>
              context.request.reject(
                Error("OpenClaw request failed. Check the model and provider."),
              ),
          },
          { target: "forwarding" },
        ],
      },
    },
    forwarding: {
      invoke: {
        src: "forward",
        input: ({ context, event }) => ({
          request: context.request,
          message: event.message,
        }),
        onDone: {
          target: "receiving",
          actions: [write(({ event }) => event.output), read],
        },
        onError: isolationFailure,
      },
    },
  },
};

const configured = {
  on: {
    SKILLS: {
      guard: ({ context, event }) => !isDeepStrictEqual(context.skills, event.skills),
      actions: [updateSkills, write(({ event }) => ({ skills: event.skills }))],
    },
  },
  initial: "starting",
  states: {
    starting: {
      entry: read,
      on: {
        PACKET: {
          guard: ({ event }) => ready.safeParse(event.message).success,
          target: "ready",
          actions: [cancel("startup"), ({ context }) => context.ready.resolve()],
        },
      },
    },
    ready: {
      id: "turnReady",
      entry: [assign({ request: undefined }), read],
      on: {
        RUN: {
          target: "running",
          actions: assign({ request: ({ event }) => event.request }),
        },
      },
    },
    running,
  },
};

export const sandboxLifecycle = createMachine(
  {
    context: ({ input }) => ({ ...input, skills: [] }),
    initial: "live",
    states: {
      live: {
        exit: cancel("startup"),
        entry: raise({ type: "STARTUP_TIMEOUT" }, { delay: 300_000, id: "startup" }),
        on: {
          CLOSE: shutdown(() => Error("Project closed.")),
          STARTUP_TIMEOUT: shutdown(() => Error("OpenClaw startup timed out.")),
          ERROR: isolationFailure,
          PACKET: isolationFailure,
          SKILLS: { actions: updateSkills },
        },
        initial: "creating",
        states: {
          creating: {
            invoke: {
              src: "create",
              onDone: "connected",
              onError: shutdown(({ error }) =>
                Error(
                  "Could not create an OpenShell sandbox. Check the local gateway and run npm run setup:openclaw.",
                  { cause: error },
                ),
              ),
            },
          },
          connected: {
            invoke: { src: "bridge", id: "bridge" },
            initial: "probing",
            states: {
              probing: {
                entry: read,
                on: {
                  PACKET: {
                    guard: ({ event }) => probe.safeParse(event.message).success,
                    target: "configured",
                    actions: [
                      ({ context, event }) => context.recordProbe(event.message.denied),
                      write(({ context }) => ({
                        config: context.config,
                        port: context.port,
                        skills: context.skills,
                      })),
                    ],
                  },
                },
              },
              configured,
            },
          },
        },
      },
      closing: {
        id: "closing",
        invoke: { src: "cleanup", onDone: "closed", onError: "closed" },
      },
      closed: { type: "final" },
    },
  },
  { delays: { deadline: ({ context }) => context.request.timeout } },
);
