import { assign, assertEvent, fromPromise, setup, stateIn } from "xstate";
import { z } from "zod";
import { pauseReview, assetSchema, imagePreview } from "./model";
import type { Project, ExportOptions } from "./model";
import { compositionPreview } from "./composition";
import type { FileIncrease } from "./render-limits";
import { fileIncrease, suggestedIncrease, renderLimitFailure } from "./render-limits";
import type { CompositionPreview } from "./composition";
import type { renderLimitStatus } from "./editor-tools";
import {
  allowDomain,
  clearAnnotations,
  setTheme,
  videoExport,
  openProject,
  createProject,
  editorCall,
  proposeComposition,
  proposeSequence,
  proposeClipEdit,
  openRenderLimits,
  reviewCuts,
  reviewTranscript,
  correctTranscript,
  controlCutReview,
} from "./editor-tools";
export const packet = z.strictObject({
  request: z.uuid(),
  session: z.uuid(),
  revision: z.uuid().optional(),
  call: z.union([
    editorCall,
    reviewTranscript,
    correctTranscript,
    proposeComposition,
    proposeSequence,
    proposeClipEdit,
    // Only the desktop can attach an approved increase after elicitation.
    openRenderLimits.extend({ increase: fileIncrease.optional() }),
    // Only the desktop can attach a previously scanned batch and a form result.
    reviewCuts.extend({
      prepared: z
        .strictObject({ cuts: pauseReview, choice: z.enum(["review", "apply"]) })
        .optional(),
    }),
    controlCutReview,
    clearAnnotations,
    setTheme,
    videoExport
      .extend({ expires: z.int().optional() })
      .refine((call) => (call.arguments.path !== undefined) === (call.expires !== undefined)),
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
    {
      name:
        | "get_editor_state"
        | "create_project"
        | "open_project"
        | "open_render_limits"
        | "review_cuts"
        | "review_transcript"
        | "correct_transcript"
        | "control_cut_review";
    }
  >;
  next?: Project;
  warning?: string;
  options?: ExportOptions;
};

function deadline(pending?: Review) {
  const call = pending?.call;
  if (call?.name === "review_upload") {
    return call.arguments.expires;
  }
  return call?.name === "export_video" ? call.expires : undefined;
}

export const access = {
  review: "Review",
  session: "This session",
  always: "Always allow",
};
export type Access = keyof typeof access;
export type McpTab = "connect" | "tools" | "access";

type AccessSettings = {
  session: string;
  readAlways: () => Promise<boolean>;
  setAlways: (allow: boolean) => Promise<void>;
};
type Context = AccessSettings & {
  mode: Access;
  tab: McpTab;
  next?: Access;
  pending?: Review;
  sequence?: CompositionPreview;
  limit?: z.infer<typeof renderLimitStatus>;
  error?: string;
};
type Approval = { type: "APPROVE"; mode: Access; apply: () => Promise<object> };
type Event =
  | { type: "DIRECT" | "DONE" | "DISMISS" }
  | { type: "OPEN_ACCESS"; tab?: "connect" | "access" }
  | { type: "TAB"; tab: McpTab }
  | { type: "ACCESS"; mode: Access }
  | { type: "REVIEW"; item: Review }
  | { type: "PREVIEW"; project: Project }
  | { type: "INCREASE"; project: Project; increase: FileIncrease }
  | { type: "FRAMES"; ready: boolean }
  | Approval;

export const mcpReview = setup({
  // XState infers context and events from its type-only setup field.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, typescript/no-unnecessary-type-assertion
  types: {} as { context: Context; input: AccessSettings; events: Event },
  actors: {
    settings: fromPromise(async ({ input }: { input: AccessSettings }): Promise<Access> =>
      (await input.readAlways()) ? "always" : "review",
    ),
    preview: fromPromise(
      async ({ input }: { input: Context & { project: Project; increase?: FileIncrease } }) => {
        const { pending, session, project } = input;
        if (!pending) {
          throw Error("Missing review");
        }
        const target = {
          id: session,
          project,
          request: pending.request,
          ...(input.increase && { increase: input.increase }),
        };
        if (pending.call.name === "propose_composition") {
          return compositionPreview.or(renderLimitFailure).parse(
            await window.desktop.invoke("previewComposition", {
              ...target,
              edit: pending.call.arguments,
            }),
          );
        }
        if (pending.call.name !== "propose_clip_edit") {
          throw Error("This command has no media preview");
        }
        const result = z
          .literal(true)
          .or(renderLimitFailure)
          .parse(
            await window.desktop.invoke("previewClipEdit", {
              ...target,
              edit: pending.call.arguments,
            }),
          );
        return result === true ? undefined : result;
      },
    ),
    apply: fromPromise(async ({ input }: { input: Approval }) => {
      await input.apply();
      return input.mode;
    }),
    saveAccess: fromPromise(async ({ input }: { input: Context & { next: Access } }) => {
      const allow = input.next === "always";
      if (allow !== (input.mode === "always")) {
        await input.setAlways(allow);
      }
      return input.next;
    }),
  },
  actions: {
    expireReview: assign({
      error: ({ context }) =>
        context.pending?.call.name === "export_video"
          ? "Export destination expired. Request a new export."
          : "Media review expired. Request a new import.",
    }),
    clear: assign({ pending: undefined, sequence: undefined, error: undefined, limit: undefined }),
  },
  guards: { fromDialog: stateIn({ savingAccess: "fromDialog" }) },
  delays: {
    expiry: ({ context: { pending } }) => Math.max(0, (deadline(pending) ?? 0) - Date.now()),
  },
}).createMachine({
  context: ({ input }) => ({ ...input, mode: "review", tab: "access" }),
  initial: "loading",
  states: {
    loading: {
      on: { DISMISS: {} },
      invoke: {
        src: "settings",
        input: ({ context }) => context,
        onDone: { target: "idle", actions: assign({ mode: ({ event }) => event.output }) },
        onError: "idle",
      },
    },
    idle: {
      on: {
        DISMISS: { actions: "clear" },
        OPEN_ACCESS: {
          target: "choosingAccess",
          actions: assign({ tab: ({ event }) => event.tab ?? "access" }),
        },
        DIRECT: "direct",
        REVIEW: {
          target: "route",
          actions: assign({ pending: ({ event }) => event.item, error: undefined }),
        },
      },
    },
    choosingAccess: {
      tags: "accessDialog",
      on: {
        TAB: { actions: assign({ tab: ({ event }) => event.tab }) },
        ACCESS: {
          guard: ({ context }) => context.tab === "access",
          target: "savingAccess.fromDialog",
          actions: assign({ next: ({ event }) => event.mode }),
        },
      },
    },
    direct: { tags: "working", on: { DONE: "idle", DISMISS: {} } },
    route: {
      always: [
        {
          guard: ({ context }) => deadline(context.pending) !== undefined,
          target: "timedReview",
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
    timedReview: {
      after: { expiry: { target: "failed", actions: "expireReview" } },
      on: {
        // A suspended window can resume after the deadline but before its timer runs.
        APPROVE: [
          {
            guard: ({ context }) => (deadline(context.pending) ?? 0) > Date.now(),
            target: "applying",
          },
          { target: "failed", actions: "expireReview" },
        ],
      },
    },
    awaitingPreview: { on: { PREVIEW: "rendering" } },
    // A host limit can change between attempts even without a project setting.
    limited: {
      on: {
        PREVIEW: "rendering",
        INCREASE: {
          target: "rendering",
          guard: ({ context: { limit }, event }) => {
            const offer = limit?.adjustable && suggestedIncrease(limit.resource, limit);
            return (
              !!offer &&
              offer.fromMiB === event.increase.fromMiB &&
              offer.toMiB === event.increase.toMiB
            );
          },
        },
      },
    },
    rendering: {
      entry: assign({ error: undefined, limit: undefined }),
      invoke: {
        src: "preview",
        input: ({ event, context }) => {
          assertEvent(event, ["PREVIEW", "INCREASE"]);
          return {
            ...context,
            project: event.project,
            increase: event.type === "INCREASE" ? event.increase : undefined,
          };
        },
        onDone: [
          {
            guard: ({ event }) => !!event.output && "renderLimit" in event.output,
            target: "limited",
            actions: assign(({ event }) => {
              const { message, renderLimit, limitMiB, nextFileMiB } = renderLimitFailure.parse(
                event.output,
              );
              return {
                error: message,
                limit:
                  renderLimit === "fixed"
                    ? { adjustable: false as const, resource: renderLimit }
                    : {
                        adjustable: true as const,
                        id: crypto.randomUUID(),
                        resource: renderLimit,
                        limitMiB,
                        nextFileMiB,
                      },
              };
            }),
          },
          {
            guard: ({ event }) => !!event.output,
            target: "ready",
            actions: assign({ sequence: ({ event }) => compositionPreview.parse(event.output) }),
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
      initial: "afterApproval",
      states: {
        afterApproval: {},
        fromDialog: { tags: "accessDialog" },
      },
      on: { DISMISS: {} },
      entry: "clear",
      invoke: {
        src: "saveAccess",
        input: ({ context }) => ({ ...context, next: context.next ?? context.mode }),
        onDone: [
          {
            guard: "fromDialog",
            target: "choosingAccess",
            actions: assign({ mode: ({ event }) => event.output, next: undefined }),
          },
          {
            target: "idle",
            actions: assign({ mode: ({ event }) => event.output, next: undefined }),
          },
        ],
        onError: {
          target: "choosingAccess",
          actions: assign({
            next: undefined,
            tab: "access",
            error: "Could not save MCP access. Your previous setting still applies.",
          }),
        },
      },
    },
    failed: {},
  },
  on: {
    DISMISS: { target: ".idle", actions: "clear" },
  },
});
