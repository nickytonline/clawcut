import { assign, assertEvent, setup } from "xstate";
import { globalAssetOperation } from "./global-asset-operation";
import type { AssetOperation } from "./global-asset-operation";

type Streams = { clipIds: Array<string>; count: number; revision: string };
type Start = "OPEN" | "SAVE" | "IMPORT" | "CHECK_AUDIO" | "EXTRACT";
type Event =
  | { type: Start | "CONFIRM_NEW" | "SAVE_FIRST" | "CONTINUE" | "FINISH" | "CANCEL" }
  | { type: "UPDATE_ASSETS"; input: AssetOperation }
  | { type: "CHOOSE"; streams: Streams };

// All these operations need exclusive access to the current project. Acquire
// the slot synchronously, including when two desktop commands arrive in one turn.
export const projectOperation = setup({
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, typescript/no-unnecessary-type-assertion
  types: {} as { context: { streams?: Streams }; events: Event },
  actors: { globalAssetOperation },
}).createMachine({
  context: {},
  initial: "idle",
  states: {
    idle: {
      entry: assign({ streams: undefined }),
      on: {
        OPEN: "opening",
        SAVE: "saving",
        IMPORT: "importing",
        UPDATE_ASSETS: "updatingAssets",
        CHECK_AUDIO: "checkingAudio",
      },
    },
    opening: { on: { CONFIRM_NEW: "confirmingNew", FINISH: "idle" } },
    confirmingNew: { on: { SAVE_FIRST: "savingBeforeNew", CONTINUE: "opening", FINISH: "idle" } },
    savingBeforeNew: { on: { CONTINUE: "opening", FINISH: "idle" } },
    saving: { on: { FINISH: "idle" } },
    importing: { on: { FINISH: "idle" } },
    updatingAssets: {
      invoke: {
        src: "globalAssetOperation",
        input: ({ event }) => {
          assertEvent(event, "UPDATE_ASSETS");
          return event.input;
        },
        onDone: "idle",
        onError: "idle",
      },
    },
    checkingAudio: {
      on: {
        CHOOSE: {
          target: "choosingStream",
          actions: assign({ streams: ({ event }) => event.streams }),
        },
        EXTRACT: "extracting",
        FINISH: "idle",
      },
    },
    choosingStream: { on: { EXTRACT: "extracting", CANCEL: "idle" } },
    extracting: { on: { FINISH: "idle" } },
  },
});

export const operationLabels = {
  idle: "",
  opening: "Opening…",
  confirmingNew: "Opening…",
  savingBeforeNew: "Saving…",
  saving: "Saving…",
  importing: "Preparing media…",
  updatingAssets: "Updating assets…",
  checkingAudio: "Checking audio…",
  choosingStream: "",
  extracting: "Extracting audio…",
};
