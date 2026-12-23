import { fromPromise, setup } from "xstate";
import type { DesktopCommands } from "./desktop-ipc";
import type { Asset, Clip, Project } from "./model";
import { fileOperations, importAssets } from "./project-files";
import type { FileAction } from "./project-files";

type Opened = DesktopCommands["openProjectPath"]["result"];
type Choice = DesktopCommands["beforeNewProject"]["result"];

export type FileOperation = {
  action: FileAction;
  target?: Clip;
  id?: string;
  exporting: boolean;
  project: Project;
  saved: Project;
  writing: Promise<Project> | null;
  isCurrent: () => boolean;
  confirmNew: (id: string) => Promise<Choice>;
  confirmDiscard: () => boolean;
  save: (project: Project) => Promise<Project>;
  onSaved: () => void;
  load: (action: "new" | "open" | "reload") => Promise<Opened | null>;
  open: (project: Project, id: string) => void;
  importMedia: (one: boolean) => Promise<Array<Asset>>;
  edit: (project: Project) => void;
  fail: (error: unknown) => void;
};

// The result of an in-flight autosave determines whether this cut needs
// a prompt or another write. Discard takes effect only after a successful open.
export const fileOperation = setup({
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, typescript/no-unnecessary-type-assertion
  types: {} as { input: FileOperation; context: FileOperation },
  actors: {
    disk: fromPromise<Project, FileOperation>(async ({ input }) => input.writing ?? input.saved),
    confirm: fromPromise<Choice, FileOperation>(async ({ input }) => {
      if (input.action === "new" && input.id) {
        return input.confirmNew(input.id);
      }
      return input.confirmDiscard() ? "discard" : "cancel";
    }),
    save: fromPromise<Project, FileOperation>(({ input }) => input.save(input.project)),
    open: fromPromise<Opened | null, FileOperation>(async ({ input }) => {
      const { action } = input;
      if (action !== "new" && action !== "open" && action !== "reload") {
        throw Error("Expected a project folder command.");
      }
      return input.load(action);
    }),
    importMedia: fromPromise<Array<Asset>, FileOperation>(({ input }) =>
      input.importMedia(input.action === "replace"),
    ),
  },
  guards: {
    stale: ({ context }) => !context.isCurrent(),
  },
  actions: {
    report: ({ context, event }) => context.fail(event.error),
    changed: ({ context }) => context.fail(Error("Project changed. Try the command again.")),
    saved: ({ context }) => context.onSaved(),
  },
}).createMachine({
  context: ({ input }) => input,
  initial: "waitingForSave",
  states: {
    waitingForSave: {
      invoke: {
        src: "disk",
        input: ({ context }) => context,
        onDone: [
          { guard: "stale", target: "done", actions: "changed" },
          {
            guard: ({ context, event }) =>
              context.action === "save" && !!context.writing && event.output === context.project,
            target: "done",
            actions: "saved",
          },
          { guard: ({ context }) => context.action === "save", target: "saving" },
          {
            guard: ({ context }) => fileOperations[context.action] === "IMPORT",
            target: "importing",
          },
          {
            guard: ({ context, event }) =>
              context.project !== event.output && (context.action !== "new" || !!context.id),
            target: "confirming",
          },
          { target: "opening" },
        ],
        onError: { target: "done", actions: "report" },
      },
    },
    confirming: {
      invoke: {
        src: "confirm",
        input: ({ context }) => context,
        onDone: [
          { guard: ({ event }) => event.output === "cancel", target: "done" },
          { guard: "stale", target: "done", actions: "changed" },
          { guard: ({ event }) => event.output === "save", target: "saving" },
          { target: "opening" },
        ],
        onError: { target: "done", actions: "report" },
      },
    },
    saving: {
      invoke: {
        src: "save",
        input: ({ context }) => context,
        onDone: [
          { guard: "stale", target: "done", actions: "changed" },
          { guard: ({ context }) => context.action === "new", target: "opening" },
          { target: "done", actions: "saved" },
        ],
        onError: { target: "done", actions: "report" },
      },
    },
    opening: {
      invoke: {
        src: "open",
        input: ({ context }) => context,
        onDone: [
          { guard: "stale", target: "done", actions: "changed" },
          {
            target: "done",
            actions: ({ context, event: { output } }) => {
              if (output) {
                context.open(output.project, output.id);
              }
            },
          },
        ],
        onError: { target: "done", actions: "report" },
      },
    },
    importing: {
      invoke: {
        src: "importMedia",
        input: ({ context }) => context,
        onDone: [
          { guard: ({ event }) => !event.output.length, target: "done" },
          { guard: "stale", target: "done", actions: "changed" },
          {
            target: "done",
            actions: ({ context, event }) =>
              context.edit(
                importAssets(
                  context.project,
                  event.output,
                  context.action === "replace" ? context.target : undefined,
                ),
              ),
          },
        ],
        onError: { target: "done", actions: "report" },
      },
    },
    done: { type: "final" },
  },
});
