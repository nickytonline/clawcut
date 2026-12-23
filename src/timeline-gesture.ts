import { assign, setup } from "xstate";

type Trim = { id: string; from: number; to: number };
type Gesture =
  | { type: "SCRUB" | "END"; pointer: number }
  | { type: "TRIM" | "MOVE"; pointer: number; trim: Trim };

export const timelineGesture = setup<{ pointer?: number; trim?: Trim }, Gesture>({}).createMachine({
  context: {},
  initial: "idle",
  states: {
    idle: {
      entry: assign({ pointer: undefined, trim: undefined }),
      on: {
        SCRUB: { target: "scrubbing", actions: assign({ pointer: ({ event }) => event.pointer }) },
        TRIM: {
          target: "trimming",
          actions: assign({
            pointer: ({ event }) => event.pointer,
            trim: ({ event }) => event.trim,
          }),
        },
      },
    },
    scrubbing: {},
    trimming: {
      on: {
        MOVE: {
          guard: ({ context, event }) =>
            context.pointer === event.pointer && context.trim?.id === event.trim.id,
          actions: assign({ trim: ({ event }) => event.trim }),
        },
      },
    },
  },
  on: {
    END: { guard: ({ context, event }) => context.pointer === event.pointer, target: ".idle" },
  },
});
