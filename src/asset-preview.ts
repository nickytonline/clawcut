import { assign, setup } from "xstate";

type Event =
  | { type: "PLAY"; id: string }
  | { type: "PAUSE" | "RESUME" | "STOP" | "SOURCE_ERROR" | "PROXY_ERROR" };

const decoder = {
  initial: "playing",
  states: {
    playing: { tags: "playing", on: { PAUSE: "paused" } },
    paused: { on: { RESUME: "playing" } },
  },
} as const;

export const assetPreview = setup<{ id?: string }, Event>({}).createMachine({
  context: {},
  initial: "idle",
  on: {
    PLAY: { target: ".original", actions: assign({ id: ({ event }) => event.id }) },
    STOP: ".idle",
  },
  states: {
    idle: { entry: assign({ id: undefined }) },
    original: { ...decoder, on: { SOURCE_ERROR: "proxy" } },
    proxy: { ...decoder, on: { PROXY_ERROR: "failed" } },
    failed: {},
  },
});
