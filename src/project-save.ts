import { assign, fromPromise, setup, toPromise } from "xstate";
import type { ActorRefFrom } from "xstate";
import type { DesktopCommands } from "./desktop-ipc";
import type { Project } from "./model";

type Write = DesktopCommands["save"]["input"];
type Input = {
  id?: string;
  saved: Project;
  write: (input: Write) => Promise<void>;
  fail: (message: string) => void;
};
type Autosave = { project: Project; enabled: boolean; paused: boolean };
type Context = Input &
  Autosave & {
    attempt?: { project: Project; automatic: boolean };
  };
type Event = ({ type: "SYNC"; id?: string } & Autosave) | ({ type: "SAVE" | "RESET" } & Write);

// The immutable snapshot on disk, the one being written and the latest edit
// can all differ. SYNC changes only the latest edit and autosave eligibility.
export const projectSave = setup({
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, typescript/no-unnecessary-type-assertion
  types: {} as {
    input: Input;
    context: Context;
    events: Event;
    children: { write: "write" };
  },
  actors: {
    write: fromPromise(async ({ input }: { input: Context }) => {
      if (!input.id || !input.attempt) {
        throw Error("Open a project folder first");
      }
      const { project } = input.attempt;
      await input.write({ id: input.id, project });
      return project;
    }),
  },
  guards: {
    current: ({ context, event }) => context.id === event.id,
  },
  actions: {
    sync: assign(({ event }) =>
      event.type === "SYNC"
        ? { project: event.project, enabled: event.enabled, paused: event.paused }
        : {},
    ),
  },
}).createMachine({
  context: ({ input }) => ({ ...input, project: input.saved, enabled: false, paused: false }),
  initial: "idle",
  on: {
    RESET: {
      target: ".idle",
      actions: assign(({ event }) => ({
        id: event.id,
        project: event.project,
        saved: event.project,
      })),
    },
    SYNC: { guard: "current", target: ".idle", actions: "sync" },
    // A global asset move can commit its edit and request a save before React
    // has rendered the new snapshot. Replace any older scheduled edit now.
    SAVE: {
      guard: "current",
      target: ".writing",
      actions: assign({ project: ({ event }) => event.project }),
    },
  },
  states: {
    idle: {
      entry: assign({ attempt: undefined }),
      always: {
        guard: ({ context: { id, enabled, paused, project, saved } }) =>
          !!id && enabled && !paused && project !== saved,
        target: "debouncing",
      },
    },
    debouncing: { after: { 2000: "writing" } },
    writing: {
      entry: assign({
        attempt: ({ context, event }) => ({
          project: context.project,
          automatic: event.type !== "SAVE",
        }),
      }),
      on: {
        SAVE: {},
        SYNC: { guard: "current", actions: "sync" },
      },
      invoke: {
        id: "write",
        src: "write",
        input: ({ context }) => context,
        onDone: { target: "idle", actions: assign({ saved: ({ event }) => event.output }) },
        onError: {
          target: "failed",
          actions: ({ context, event: { error } }) => {
            // Manual commands receive the rejection through their own invoke.
            if (context.attempt?.automatic) {
              context.fail(
                "Autosave failed. " + (error instanceof Error ? error.message : String(error)),
              );
            }
          },
        },
      },
    },
    failed: {
      // Pausing an unrelated operation must not retry the failed snapshot.
      on: { SYNC: { guard: "current", actions: "sync" } },
      always: {
        guard: ({ context }) => !context.enabled || context.project !== context.attempt?.project,
        target: "idle",
      },
    },
  },
});

type SaveActor = ActorRefFrom<typeof projectSave>;

export async function saveProject(actor: SaveActor, input: Write) {
  const event = { type: "SAVE", ...input } as const;
  const state = actor.getSnapshot();
  if (state.status !== "active" || !state.can(event)) {
    throw Error("The project changed or a save is already in progress.");
  }
  actor.send(event);
  const write = actor.getSnapshot().children.write;
  const saved = write && (await toPromise(write));
  if (!saved) {
    throw Error("The save was cancelled.");
  }
  return saved;
}

// File commands and global moves wait for the actual disk snapshot. If an
// autosave failed, the previous snapshot is still on disk.
export function pendingSave(actor: SaveActor) {
  const {
    children: { write },
    context: { saved },
  } = actor.getSnapshot();
  if (!write) {
    return null;
  }
  return toPromise(write).then(
    (project) => (write.getSnapshot().status === "done" ? project : saved),
    () => saved,
  );
}
