import { assertEvent, assign, fromCallback, setup } from "xstate";

type Feedback =
  | { type: "OUTPUT"; now: number; ready: boolean; paused: boolean }
  | { type: "ENDED" }
  | { type: "FAILED"; frame: number };

export type PlaybackSession = {
  active: () => boolean;
  priming: () => boolean;
  send: (event: Feedback) => void;
};

type Start = {
  type: "START";
  prime: boolean;
  now: number;
  run: (session: PlaybackSession) => () => void;
  stop: () => void;
};

type Frames = Pick<Start, "run"> & Pick<PlaybackSession, "priming">;

type Event =
  | Start
  | Feedback
  | { type: "CANCEL" | "RESET" }
  | { type: "CUE"; frame: number }
  | { type: "RETRY"; sourceFailed: boolean };

type Context = {
  generation: number;
  started: number;
  failedAt?: number;
  stop?: () => void;
};

// The editor transport owns the intent to play. Each START owns exactly
// one set of decoders, metadata listeners, output clock and frame requests.
// Only priming observations and terminal events cross the actor boundary.
export const playbackEngine = setup({
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, typescript/no-unnecessary-type-assertion
  types: {} as { context: Context; events: Event },
  actors: {
    frames: fromCallback<Event, Frames>(({ input, self, sendBack }) =>
      input.run({
        active: () => self.getSnapshot().status === "active",
        priming: input.priming,
        send: sendBack,
      }),
    ),
  },
  actions: {
    stop: ({ context }) => context.stop?.(),
    retry: assign({ generation: ({ context }) => context.generation + 1 }),
  },
}).createMachine({
  context: { generation: 0, started: 0 },
  initial: "paused",
  on: {
    RESET: ".paused",
    START: [
      { guard: ({ event }) => event.prime, target: ".playing.priming" },
      { target: ".playing.running" },
    ],
  },
  states: {
    paused: {
      entry: assign({ failedAt: undefined, stop: undefined }),
      on: {
        // A paused source can report a proxy or image error without a tick.
        RETRY: { guard: ({ event }) => event.sourceFailed, actions: "retry" },
      },
    },
    playing: {
      entry: assign(({ event }) => {
        assertEvent(event, "START");
        return { started: event.now, stop: event.stop, failedAt: undefined };
      }),
      invoke: {
        src: "frames",
        input: ({ event, self }) => {
          assertEvent(event, "START");
          return {
            run: event.run,
            priming: () => self.getSnapshot().matches({ playing: "priming" }),
          };
        },
      },
      on: {
        START: {},
        CANCEL: "paused",
        ENDED: { target: "paused", actions: "stop" },
        FAILED: {
          target: "failed",
          actions: ["stop", assign({ failedAt: ({ event }) => event.frame })],
        },
      },
      initial: "running",
      states: {
        priming: {
          on: {
            OUTPUT: [
              // Do not count the time spent waiting for a decoder to start
              // against the output device's one-second startup allowance.
              {
                guard: ({ context, event }) =>
                  event.ready || (!event.paused && event.now - context.started >= 1000),
                target: "running",
              },
              {
                guard: ({ event }) => event.paused,
                actions: assign({ started: ({ event }) => event.now }),
              },
            ],
          },
        },
        running: {},
      },
    },
    failed: {
      entry: assign({ stop: undefined }),
      on: {
        CUE: { guard: ({ context, event }) => context.failedAt !== event.frame, target: "paused" },
        RETRY: { target: "paused", actions: "retry" },
      },
    },
  },
});
