import { assign, fromPromise, setup } from "xstate";
import { moveToGlobal } from "./model";
import type { Asset, Project } from "./model";
import type { ProjectStore } from "./project-store";

export type AssetChange =
  | { action: "promoteAsset"; asset: Asset; move?: boolean }
  | { action: "renameGlobalAsset"; assetId: string; name: string }
  | { action: "importGlobalAsset"; assetId: string; move?: boolean }
  | { action: "deleteGlobalAsset"; assetId: string };

type Snapshot = Pick<ProjectStore, "project" | "revision">;
export type AssetOperation = Snapshot & {
  change: AssetChange;
  current: () => Snapshot;
  mutate: (change: AssetChange) => Promise<Asset | undefined>;
  edit: (project: Project) => boolean;
  pendingSave: () => Promise<Project> | null;
  save: (project: Project) => Promise<Project>;
  changeTab: (tab: "Media" | "Global") => void;
  fail: (error: unknown) => void;
};

type Context = AssetOperation & { asset?: Asset };

// The project operation owns this actor for one command. Only an import
// followed by a successful save of the same edit can retire a global copy.
export const globalAssetOperation = setup({
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, typescript/no-unnecessary-type-assertion
  types: {} as { input: AssetOperation; context: Context },
  actors: {
    update: fromPromise(async ({ input }: { input: Context }) => {
      if (input.change.action === "importGlobalAsset" && input.project.assets.length >= 500) {
        throw Error("Remove an asset before adding more. Projects support up to 500 assets.");
      }
      return input.mutate(input.change);
    }),
    edit: fromPromise(async ({ input }: { input: Context }): Promise<Snapshot | undefined> => {
      const { change, asset, current, project, revision } = input;
      if (current().revision !== revision) {
        throw Error(
          change.action === "promoteAsset"
            ? "Project changed. The global copy was added and the project asset was kept."
            : "Project changed. Add the global asset again.",
        );
      }
      if (!asset) {
        throw Error("Missing asset.");
      }
      const next =
        change.action === "promoteAsset"
          ? moveToGlobal(project, change.asset.id)
          : { ...project, assets: [...project.assets, asset] };
      if (!input.edit(next)) {
        return;
      }
      const applied = current();
      if (
        change.action === "importGlobalAsset" &&
        (applied.revision === revision ||
          !applied.project.assets.some((item) => item.id === asset.id && item.path === asset.path))
      ) {
        throw Error("The imported asset is missing from the project. The global copy was kept.");
      }
      return { project: applied.project, revision: applied.revision };
    }),
    pending: fromPromise(async ({ input }: { input: Context }) => input.pendingSave()),
    save: fromPromise(({ input }: { input: Context }) => input.save(input.project)),
    retire: fromPromise(async ({ input }: { input: Context }) => {
      if (input.change.action !== "importGlobalAsset" || !input.change.move) {
        throw Error("Only a move to the project can retire a global asset.");
      }
      await input.mutate({ action: "deleteGlobalAsset", assetId: input.change.assetId });
    }),
  },
  actions: {
    showGlobal: ({ context }) => context.changeTab("Global"),
    showMedia: ({ context }) => context.changeTab("Media"),
    report: ({ context, event }) => context.fail(event.error),
    stale: ({ context }) => context.fail(Error("Project changed. The global copy was kept.")),
  },
  guards: {
    current: ({ context }) => context.current().revision === context.revision,
  },
}).createMachine({
  context: ({ input }) => input,
  initial: "updating",
  states: {
    updating: {
      invoke: {
        src: "update",
        input: ({ context }) => context,
        onDone: [
          {
            guard: ({ context: { change } }) =>
              change.action === "importGlobalAsset" ||
              (change.action === "promoteAsset" && !!change.move),
            target: "editing",
            actions: assign({ asset: ({ event }) => event.output }),
          },
          { target: "done", actions: "showGlobal" },
        ],
        onError: { target: "failed", actions: "report" },
      },
    },
    editing: {
      invoke: {
        src: "edit",
        input: ({ context }) => context,
        onDone: [
          { guard: ({ event }) => !event.output, target: "failed" },
          {
            guard: ({ context }) => context.change.action === "promoteAsset",
            target: "done",
            actions: "showGlobal",
          },
          {
            guard: ({ context: { change } }) =>
              change.action === "importGlobalAsset" && !!change.move,
            target: "waitingForSave",
            actions: [assign(({ event }) => event.output ?? {}), "showMedia"],
          },
          { target: "done", actions: "showMedia" },
        ],
        onError: { target: "failed", actions: "report" },
      },
    },
    waitingForSave: {
      invoke: {
        src: "pending",
        input: ({ context }) => context,
        onDone: [
          { guard: "current", target: "saving" },
          { target: "failed", actions: "stale" },
        ],
        onError: { target: "failed", actions: "report" },
      },
    },
    saving: {
      invoke: {
        src: "save",
        input: ({ context }) => context,
        onDone: [
          {
            guard: ({ context, event }) =>
              event.output === context.project && context.current().revision === context.revision,
            target: "retiring",
          },
          { target: "failed", actions: "stale" },
        ],
        onError: { target: "failed", actions: "report" },
      },
    },
    retiring: {
      invoke: {
        src: "retire",
        input: ({ context }) => context,
        onDone: "done",
        onError: { target: "failed", actions: "report" },
      },
    },
    done: { type: "final" },
    failed: { type: "final" },
  },
});
