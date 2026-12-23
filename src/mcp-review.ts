import { assign, assertEvent, fromPromise, setup } from "xstate";
import { z } from "zod";
import { assetSchema, imagePreview } from "./model";
import type { Project, ExportOptions } from "./model";
import { compositionPreview } from "./composition";
import type { CompositionPreview } from "./composition";
import {
  allowDomain,
  clearAnnotations,
  setTheme,
  videoExport,
  openProject,
  createProject,
  editorCall,
  proposeComposition,
  proposeClipEdit,
} from "./editor-tools";
export const packet = z.strictObject({
  request: z.uuid(),
  session: z.uuid(),
  revision: z.uuid().optional(),
  call: z.union([
    editorCall,
    proposeComposition,
    proposeClipEdit,
    clearAnnotations,
    setTheme,
    videoExport,
    allowDomain,
    openProject,
    createProject,
    z.strictObject({
      name: z.literal("review_upload"),
      arguments: z.strictObject({
        name: assetSchema.shape.name,
        preview: z.union([
          imagePreview,
          imagePreview.extend({ kind: z.literal("video"), frames: assetSchema.shape.frames }),
          z.strictObject({
            kind: z.literal("audio"),
            frames: assetSchema.shape.frames,
            width: z.literal(0),
            height: z.literal(0),
          }),
        ]),
        expires: z.int(),
      }),
    }),
  ]),
});
export type Review = {
  revision: string;
  request: string;
  call: Exclude<
    z.infer<typeof packet>["call"],
    { name: "get_editor_state" | "create_project" | "open_project" }
  >;
  next?: Project;
  warning?: string;
  options?: ExportOptions;
};

export const access = {
  review: "Review",
  session: "This session",
  always: "Always allow",
};
export type Access = keyof typeof access;

type Context = {
  session: string;
  mode: Access;
  next?: Access;
  pending?: Review;
  sequence?: CompositionPreview;
  error?: string;
};
type Approval = { type: "APPROVE"; mode: Access; apply: () => Promise<object> };
type Event =
  | { type: "DIRECT" | "DONE" | "DISMISS" }
  | { type: "ACCESS"; mode: Access }
  | { type: "REVIEW"; item: Review }
  | { type: "PREVIEW"; project: Project }
  | { type: "FRAMES"; ready: boolean }
  | Approval;

export const mcpReview = setup({
  // XState infers context and events from its type-only setup field.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, typescript/no-unnecessary-type-assertion
  types: {} as { context: Context; input: string; events: Event },
  actors: {
    settings: fromPromise(async (): Promise<Access> => {
      const settings = await window.desktop.invoke("settings");
      return z.object({ mcpAlways: z.literal(true) }).safeParse(settings).success
        ? "always"
        : "review";
    }),
    preview: fromPromise(async ({ input }: { input: Context & { project: Project } }) => {
      const { pending, session, project } = input;
      if (!pending) {
        throw Error("Missing review");
      }
      const target = { id: session, project, request: pending.request };
      if (pending.call.name === "propose_composition") {
        return compositionPreview.parse(
          await window.desktop.invoke("previewComposition", {
            ...target,
            edit: pending.call.arguments,
          }),
        );
      }
      if (pending.call.name !== "propose_clip_edit") {
        throw Error("This command has no media preview");
      }
      z.literal(true).parse(
        await window.desktop.invoke("previewClipEdit", {
          ...target,
          edit: pending.call.arguments,
        }),
      );
      return undefined;
    }),
    apply: fromPromise(async ({ input }: { input: Approval }) => {
      await input.apply();
      return input.mode;
    }),
    saveAccess: fromPromise(async ({ input }: { input: Context & { next: Access } }) => {
      const allow = input.next === "always";
      if (allow !== (input.mode === "always")) {
        const result = await window.desktop.invoke("setMcpAlways", { id: input.session, allow });
        if (result !== allow) {
          throw Error("Access change failed");
        }
      }
      return input.next;
    }),
  },
  actions: {
    showAccess: () => {},
    accessSaved: () => {},
    clear: assign({ pending: undefined, sequence: undefined, error: undefined }),
  },
  delays: {
    expiry: ({ context: { pending } }) =>
      pending?.call.name === "review_upload"
        ? Math.max(0, pending.call.arguments.expires - Date.now())
        : 0,
  },
}).createMachine({
  context: ({ input }) => ({ session: input, mode: "review" }),
  initial: "loading",
  states: {
    loading: {
      on: { DISMISS: {} },
      invoke: {
        src: "settings",
        onDone: { target: "idle", actions: assign({ mode: ({ event }) => event.output }) },
        onError: "idle",
      },
    },
    idle: {
      on: {
        DISMISS: { actions: "clear" },
        ACCESS: { target: "savingAccess", actions: assign({ next: ({ event }) => event.mode }) },
        DIRECT: "direct",
        REVIEW: {
          target: "route",
          actions: assign({ pending: ({ event }) => event.item, error: undefined }),
        },
      },
    },
    direct: { tags: "working", on: { DONE: "idle", DISMISS: {} } },
    route: {
      always: [
        {
          guard: ({ context }) => context.pending?.call.name === "review_upload",
          target: "upload",
        },
        {
          guard: ({ context }) =>
            context.pending?.call.name === "propose_clip_edit" ||
            context.pending?.call.name === "propose_composition",
          target: "awaitingPreview",
        },
        { target: "ready" },
      ],
    },
    upload: {
      after: {
        expiry: {
          target: "failed",
          actions: assign({ error: "Media review expired. Request a new import." }),
        },
      },
      on: {
        APPROVE: {
          guard: ({ context: { pending } }) =>
            pending?.call.name === "review_upload" && pending.call.arguments.expires > Date.now(),
          target: "applying",
        },
      },
    },
    awaitingPreview: { on: { PREVIEW: "rendering" } },
    rendering: {
      invoke: {
        src: "preview",
        input: ({ event, context }) => {
          assertEvent(event, "PREVIEW");
          return { ...context, project: event.project };
        },
        onDone: [
          {
            guard: ({ event }) => !!event.output,
            target: "ready",
            actions: assign({ sequence: ({ event }) => event.output }),
          },
          { target: "loadingFrames" },
        ],
        onError: {
          target: "failed",
          actions: assign({
            error:
              "Couldn’t prepare this edit. Check OpenShell or ask the client for a revised edit.",
          }),
        },
      },
    },
    loadingFrames: {
      on: { FRAMES: { guard: ({ event }) => event.ready, target: "ready" } },
    },
    ready: {
      on: {
        FRAMES: {
          guard: ({ context, event }) =>
            context.pending?.call.name === "propose_clip_edit" && !event.ready,
          target: "loadingFrames",
        },
        APPROVE: "applying",
      },
    },
    applying: {
      tags: "working",
      on: { DISMISS: {} },
      invoke: {
        src: "apply",
        input: ({ event }) => {
          assertEvent(event, "APPROVE");
          return event;
        },
        onDone: { target: "savingAccess", actions: assign({ next: ({ event }) => event.output }) },
        onError: {
          target: "failed",
          actions: assign({ error: "Could not apply this request. Dismiss it and try again." }),
        },
      },
    },
    savingAccess: {
      tags: "working",
      on: { DISMISS: {} },
      entry: "clear",
      invoke: {
        src: "saveAccess",
        input: ({ context }) => ({ ...context, next: context.next ?? context.mode }),
        onDone: {
          target: "idle",
          actions: [assign({ mode: ({ event }) => event.output }), "accessSaved"],
        },
        onError: {
          target: "idle",
          actions: [
            "showAccess",
            assign({ error: "Could not save MCP access. Your previous setting still applies." }),
          ],
        },
      },
    },
    failed: {},
  },
  on: {
    DISMISS: { target: ".idle", actions: "clear" },
  },
});
