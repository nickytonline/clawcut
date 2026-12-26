import { assign, setup } from "xstate";
import type { ActorRefFrom } from "xstate";
import type { MediaJob, Project, Reply, EditorReply } from "./model";

type Proposal = {
  request: string;
  revision: string;
  cuts?: EditorReply["cuts"];
  extraction?: EditorReply["extraction"];
  command?: EditorReply["command"];
  p: Project;
  next: Project;
  edits: Reply["edits"];
  composition?: EditorReply["composition"];
  image?: EditorReply["image"];
  globalAsset?: EditorReply["globalAsset"];
  animation?: EditorReply["animation"];
};
type Context = {
  request?: string;
  job?: MediaJob;
  proposal?: Proposal;
  returnFrame?: number;
};
type Event =
  | { type: "ASK"; request: string }
  | { type: "JOB"; job: MediaJob }
  | { type: "FINISH"; request: string; proposal?: Proposal }
  | { type: "PREVIEW"; frame: number }
  | { type: "FRAMES"; ready: boolean }
  | {
      type:
        | "RESET"
        | "ORIGINAL"
        | "COMPARE"
        | "CLOSE"
        | "CANCEL"
        | "CANCEL_FAILED"
        | "INSTALL"
        | "INSTALL_FAILED";
    };

const clear = { job: undefined, request: undefined, proposal: undefined, returnFrame: undefined };

export const agentReview = setup<Context, Event>({}).createMachine({
  context: {},
  initial: "idle",
  on: { RESET: { target: ".idle", actions: assign(clear) } },
  states: {
    idle: {
      on: { ASK: { target: "asking", actions: assign({ request: ({ event }) => event.request }) } },
    },
    asking: {
      initial: "running",
      states: {
        running: { on: { CANCEL: "stopping" } },
        stopping: { on: { CANCEL_FAILED: "running" } },
      },
      on: {
        JOB: {
          guard: ({ context, event: { job } }) =>
            context.request === job.request &&
            (!context.job || (context.job.job === job.job && context.job.phase === "running")),
          actions: assign({ job: ({ event }) => event.job }),
        },
        FINISH: [
          {
            guard: ({ context, event }) =>
              context.request === event.request && event.proposal?.request === event.request,
            target: "review",
            actions: assign({ ...clear, proposal: ({ event }) => event.proposal }),
          },
          {
            guard: ({ context, event }) => context.request === event.request && !event.proposal,
            target: "idle",
            actions: assign(clear),
          },
        ],
      },
    },
    review: {
      initial: "original",
      on: {
        ASK: {
          target: "asking",
          actions: assign({ ...clear, request: ({ event }) => event.request }),
        },
        COMPARE: ".comparing",
        CLOSE: ".original",
      },
      states: {
        original: {
          on: {
            PREVIEW: {
              target: "preview",
              actions: assign({ returnFrame: ({ event }) => event.frame }),
            },
            INSTALL: {
              guard: ({ context }) =>
                !context.proposal?.animation?.replaceClip && !context.proposal?.composition,
              target: "#installMedia",
            },
          },
        },
        preview: { on: { ORIGINAL: "original" } },
        comparing: {
          tags: "comparison",
          initial: "loading",
          states: {
            loading: { on: { FRAMES: { guard: ({ event }) => event.ready, target: "ready" } } },
            ready: {
              on: {
                INSTALL: "#installComparison",
                FRAMES: { guard: ({ event }) => !event.ready, target: "loading" },
              },
            },
          },
          on: {
            INSTALL: [
              {
                guard: ({ context }) => !!context.proposal?.composition,
                target: "#installComparison",
              },
            ],
          },
        },
      },
    },
    installing: { id: "installMedia", tags: "installing", on: { INSTALL_FAILED: "review" } },
    applying: {
      id: "installComparison",
      tags: ["installing", "comparison"],
      on: { INSTALL_FAILED: "review.comparing.ready" },
    },
  },
});
export type AgentReview = ActorRefFrom<typeof agentReview>;
