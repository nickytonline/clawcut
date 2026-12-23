import { assertEvent, assign, fromPromise, setup, toPromise, waitFor } from "xstate";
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
type Bootstrap = {
  load: () => Promise<Opened | null>;
  isCurrent: () => boolean;
  open: (project: Opened["project"], id: string) => void;
  fail: (error: unknown) => void;
};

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
  | { type: "FILE_COMMAND"; input: FileOperation }
  | { type: "SWITCH_FOLDER"; input: FolderSwitch }
  | { type: "FOLDER_MOUNTED"; id: string }
  | { type: "UPDATE_ASSETS"; input: AssetOperation }
  | { type: "EXTRACT_AUDIO"; input: AudioOperation };

// All these operations need exclusive access to the current project. Acquire
// the slot synchronously, including when two desktop commands arrive in one turn.
export const projectOperation = setup({
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, typescript/no-unnecessary-type-assertion
  types: {} as {
    input: Bootstrap | undefined;
    context: { bootstrap?: Bootstrap; folderId?: string };
    events: Event;
    children: { audio: "audioOperation"; folder: "switchFolder"; file: "fileOperation" };
  },
  actors: {
    bootstrap: fromPromise<Opened | null, Bootstrap["load"]>(({ input }) => input()),
    globalAssetOperation,
    audioOperation,
    switchFolder,
    fileOperation,
  },
}).createMachine({
  context: ({ input }) => ({ bootstrap: input }),
  initial: "bootstrapping",
  states: {
    bootstrapping: {
      always: { guard: ({ context }) => !context.bootstrap, target: "idle" },
      invoke: {
        src: "bootstrap",
        input: ({ context }) => {
          // Strict Mode can restart this actor with the same input. Share only
          // this invocation's request, which can create a desktop session.
          const load = async () => context.bootstrap?.load() ?? null;
          let request: Promise<Opened | null> | undefined;
          return () => (request ??= load());
        },
        onDone: {
          target: "idle",
          actions: ({ context: { bootstrap }, event: { output } }) => {
            if (output && bootstrap?.isCurrent()) {
              try {
                bootstrap.open(output.project, output.id);
              } catch (error) {
                bootstrap.fail(error);
              }
            }
          },
        },
        onError: {
          target: "idle",
          actions: ({ context: { bootstrap }, event }) => {
            if (bootstrap?.isCurrent()) {
              bootstrap.fail(event.error);
            }
          },
        },
      },
    },
    idle: {
      entry: assign({ bootstrap: undefined, folderId: undefined }),
      on: {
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
        onDone: {
          target: "mountingFolder",
          actions: assign({ folderId: ({ event }) => event.output }),
        },
        onError: "idle",
      },
    },
    mountingFolder: {
      on: {
        FOLDER_MOUNTED: {
          guard: ({ event, context }) => event.id === context.folderId,
          target: "idle",
        },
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
  // The child installs the project, then React mounts its session-keyed MCP
  // bridge. Keep the caller waiting until that listener can service a read.
  await waitFor(operations, (state) => !state.matches("mountingFolder"));
  return id;
}

export const operationLabels = {
  idle: "",
  bootstrapping: "Opening…",
  switchingFolder: "Opening…",
  mountingFolder: "Opening…",
  runningFileCommand: "Opening…",
  updatingAssets: "Updating assets…",
  extractingAudio: "Checking audio…",
};
