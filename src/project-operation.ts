import { assertEvent, fromPromise, setup, toPromise } from "xstate";
import type { ActorRefFrom } from "xstate";
import type { DesktopCommands } from "./desktop-ipc";
import { audioOperation } from "./audio-operation";
import type { AudioOperation } from "./audio-operation";
import { globalAssetOperation } from "./global-asset-operation";
import type { AssetOperation } from "./global-asset-operation";

type Opened = DesktopCommands["openProjectPath"]["result"];
type FolderSwitch = {
  dirty: boolean;
  exporting: boolean;
  isCurrent: () => boolean;
  load: () => Promise<Opened>;
  install: (result: Opened) => void;
};
const switchFolder = fromPromise<string, FolderSwitch>(async ({ input, signal }) => {
  const result = await input.load();
  signal.throwIfAborted();
  if (!input.isCurrent()) {
    throw Error("The project changed during the folder switch.");
  }
  input.install(result);
  return result.id;
});

type Start = "OPEN" | "SAVE" | "IMPORT";
type Event =
  | { type: Start | "CONFIRM_NEW" | "SAVE_FIRST" | "CONTINUE" | "FINISH" }
  | { type: "SWITCH_FOLDER"; input: FolderSwitch }
  | { type: "UPDATE_ASSETS"; input: AssetOperation }
  | { type: "EXTRACT_AUDIO"; input: AudioOperation };

// All these operations need exclusive access to the current project. Acquire
// the slot synchronously, including when two desktop commands arrive in one turn.
export const projectOperation = setup({
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, typescript/no-unnecessary-type-assertion
  types: {} as { events: Event; children: { audio: "audioOperation"; folder: "switchFolder" } },
  actors: { globalAssetOperation, audioOperation, switchFolder },
}).createMachine({
  context: {},
  initial: "idle",
  states: {
    idle: {
      on: {
        OPEN: "opening",
        SWITCH_FOLDER: {
          guard: ({ event: { input } }) => !input.dirty && !input.exporting && input.isCurrent(),
          target: "switchingFolder",
        },
        SAVE: "saving",
        IMPORT: "importing",
        UPDATE_ASSETS: "updatingAssets",
        EXTRACT_AUDIO: "extractingAudio",
      },
    },
    opening: { on: { CONFIRM_NEW: "confirmingNew", FINISH: "idle" } },
    switchingFolder: {
      invoke: {
        id: "folder",
        src: "switchFolder",
        input: ({ event }) => {
          assertEvent(event, "SWITCH_FOLDER");
          return event.input;
        },
        onDone: "idle",
        onError: "idle",
      },
    },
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

export async function switchProjectFolder(
  operations: ActorRefFrom<typeof projectOperation>,
  input: FolderSwitch,
) {
  const event = { type: "SWITCH_FOLDER", input } as const;
  if (!operations.getSnapshot().can(event)) {
    throw Error("The project changed or is busy.");
  }
  operations.send(event);
  const actor = operations.getSnapshot().children.folder;
  const id = actor && (await toPromise(actor));
  if (!id) {
    throw Error("The folder switch was cancelled.");
  }
  return id;
}

export const operationLabels = {
  idle: "",
  opening: "Opening…",
  switchingFolder: "Opening…",
  confirmingNew: "Opening…",
  savingBeforeNew: "Saving…",
  saving: "Saving…",
  importing: "Preparing media…",
  updatingAssets: "Updating assets…",
  extractingAudio: "Checking audio…",
};
