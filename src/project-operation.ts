import { assertEvent, setup } from "xstate";
import { audioOperation } from "./audio-operation";
import type { AudioOperation } from "./audio-operation";
import { globalAssetOperation } from "./global-asset-operation";
import type { AssetOperation } from "./global-asset-operation";

type Start = "OPEN" | "SAVE" | "IMPORT";
type Event =
  | { type: Start | "CONFIRM_NEW" | "SAVE_FIRST" | "CONTINUE" | "FINISH" }
  | { type: "UPDATE_ASSETS"; input: AssetOperation }
  | { type: "EXTRACT_AUDIO"; input: AudioOperation };

// All these operations need exclusive access to the current project. Acquire
// the slot synchronously, including when two desktop commands arrive in one turn.
export const projectOperation = setup({
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, typescript/no-unnecessary-type-assertion
  types: {} as { events: Event; children: { audio: "audioOperation" } },
  actors: { globalAssetOperation, audioOperation },
}).createMachine({
  context: {},
  initial: "idle",
  states: {
    idle: {
      on: {
        OPEN: "opening",
        SAVE: "saving",
        IMPORT: "importing",
        UPDATE_ASSETS: "updatingAssets",
        EXTRACT_AUDIO: "extractingAudio",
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
    extractingAudio: {
      invoke: {
        id: "audio",
        src: "audioOperation",
        input: ({ event }) => {
          assertEvent(event, "EXTRACT_AUDIO");
          return event.input;
        },
        onDone: "idle",
        onError: "idle",
      },
    },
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
  extractingAudio: "Checking audio…",
};
