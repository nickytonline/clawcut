import { assertEvent, fromPromise, setup, toPromise } from "xstate";
import type { ActorRefFrom } from "xstate";
import type { DesktopCommands } from "./desktop-ipc";
import { audioOperation } from "./audio-operation";
import type { AudioOperation } from "./audio-operation";
import { fileOperation } from "./file-operation";
import type { FileOperation } from "./file-operation";
import { fileOperations } from "./project-files";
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

type Event =
  | { type: "OPEN" | "FINISH" }
  | { type: "FILE_COMMAND"; input: FileOperation }
  | { type: "SWITCH_FOLDER"; input: FolderSwitch }
  | { type: "UPDATE_ASSETS"; input: AssetOperation }
  | { type: "EXTRACT_AUDIO"; input: AudioOperation };

// All these operations need exclusive access to the current project. Acquire
// the slot synchronously, including when two desktop commands arrive in one turn.
export const projectOperation = setup({
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, typescript/no-unnecessary-type-assertion
  types: {} as {
    events: Event;
    children: { audio: "audioOperation"; folder: "switchFolder"; file: "fileOperation" };
  },
  actors: { globalAssetOperation, audioOperation, switchFolder, fileOperation },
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
        FILE_COMMAND: [
          {
            guard: ({ event: { input } }) =>
              input.exporting && fileOperations[input.action] === "OPEN",
            actions: ({ event }) => event.input.fail(Error("Wait for the export to finish")),
          },
          { target: "runningFileCommand" },
        ],
        UPDATE_ASSETS: "updatingAssets",
        EXTRACT_AUDIO: "extractingAudio",
      },
    },
    opening: { on: { FINISH: "idle" } },
    runningFileCommand: {
      invoke: {
        id: "file",
        src: "fileOperation",
        input: ({ event }) => {
          assertEvent(event, "FILE_COMMAND");
          return event.input;
        },
        onDone: "idle",
        onError: "idle",
      },
    },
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
  runningFileCommand: "Opening…",
  updatingAssets: "Updating assets…",
  extractingAudio: "Checking audio…",
};
