import { mediaComposition } from "./composition.js";
import { z } from "zod";
import { domainRule } from "./domains.js";
import { reply, editorAction, extraction, exportOptions } from "./model.js";
import { adjustableLimit, renderLimitFailure } from "./render-limits.js";
import { sequenceInput } from "./sequence.js";

// The same typed editor operations are advertised on both transports.
// Only the local stdio client has to echo a revision. Gateway turns already
// carry a specific, verified session and editor snapshot.
export const editorTools = {
  get_editor_state: {
    description:
      "Inspect the current unsaved cut, Media metadata, playhead, selection, notes and markers. Times are frames. Read before proposing work.",
    input: z.strictObject({}),
  },
  extract_audio: {
    description:
      "Extract a reusable WAV for one or more timeline video clip IDs, mute embedded sound and link audio beneath each cut. Optional stream is a zero-based audio index (default 0). Skip silent clips and duplicates.",
    input: extraction,
  },
  propose_edits: {
    description:
      "Propose up to 10 undoable edits for review. A card is text on the video track. Use 90 frames for a three-second title. Set card position to start or end. Use place for an existing asset. Use holdOpening with a video clip id and frames N (1–30) to show clip-relative frame N from the start without shifting audio or duration. Zero clears the hold. Video snaps to the nearest clip boundary. Split at an absolute timeline frame. Batch order matters. No edits are applied until the editor approves.",
    input: z.strictObject({ edits: reply.shape.edits.min(1) }),
  },
  request_action: {
    description:
      "Ask the editor to run a UI command after confirmation. Seek uses a frame. Select uses a clip ID. Use timelineCuts to review existing video splits and trims without scanning for pauses. Import opens the native file picker. Cannot switch projects or approve proposals.",
    input: editorAction,
  },
};
export const editorCall = z.discriminatedUnion("name", [
  z.strictObject({
    name: z.literal("get_editor_state"),
    arguments: editorTools.get_editor_state.input,
  }),
  z.strictObject({ name: z.literal("extract_audio"), arguments: extraction }),
  z.strictObject({ name: z.literal("propose_edits"), arguments: editorTools.propose_edits.input }),
  z.strictObject({
    name: z.literal("request_action"),
    arguments: editorTools.request_action.input,
  }),
]);
export type EditorCall = z.infer<typeof editorCall>;

// A device preference, separate from the cut and its undo history.
export const setTheme = z.strictObject({
  name: z.literal("set_theme"),
  arguments: z.strictObject({ theme: z.enum(["light", "dark", "system"]) }),
});

// Clearing review context is a distinct, local-only edit. Keep it out of
// the model's operation list and the authenticated OpenClaw tool catalog.
export const clearAnnotations = z.strictObject({
  name: z.literal("clear_annotations"),
  arguments: z.strictObject({}),
});

// Only the local editor MCP can switch the active project.
export const projectPath = z
  .string()
  .max(4096)
  .refine((value) => {
    // The renderer accepts either syntax. Only drive-rooted paths treat
    // backslashes as separators here. The host rechecks ~/ paths on use.
    const drive = /^[a-z]:[\\/]/i.test(value);
    if ((!drive && !/^~?\//.test(value)) || /[\p{Cc}\p{Cf}]/u.test(value)) {
      return false;
    }
    if (drive && /[:*?"<>|]|[. ](?:[\\/]|$)/.test(value.slice(2))) {
      return false;
    }
    const start = drive ? 3 : value.startsWith("~/") ? 2 : 1;
    const parts = value.slice(start).split(drive ? /[\\/]/ : "/");
    if (parts.at(-1) === "") {
      parts.pop();
    }
    return parts.length > 0 && parts.every((part) => part && part !== "." && part !== "..");
  });

// Only the local editor MCP can request a host destination.
export const videoExport = z.strictObject({
  name: z.literal("export_video"),
  arguments: exportOptions
    .partial()
    .extend({
      path: projectPath
        .optional()
        .describe("Existing folder or full MP4 path on this device. Omit to prompt."),
      rememberResolution: z
        .boolean()
        .optional()
        .describe("Save the explicit resolution as the device default after export."),
    })
    .refine((args) => !args.rememberResolution || !!args.resolution),
});

const projectDestination = z.strictObject({ path: projectPath });
export const openProject = z.strictObject({
  name: z.literal("open_project"),
  arguments: projectDestination,
});
export const createProject = z.strictObject({
  name: z.literal("create_project"),
  arguments: projectDestination,
});

// This capability is only exposed on the local socket. An OpenClaw turn
// cannot widen its own sandbox policy.
export const allowDomain = z.strictObject({
  name: z.literal("allow_domain"),
  arguments: z
    .strictObject({ ...domainRule.shape, includeSubdomains: z.boolean().default(false) })
    .refine((rule) => domainRule.safeParse(rule).success),
});

// Local clients author a single transformation. It must be reviewed in the
// editor, even if the client has direct access to ordinary timeline commands.
export const videoProgram = z.strictObject({ script: z.string().trim().min(1).max(10_500) });
export const proposeComposition = z.strictObject({
  name: z.literal("propose_composition"),
  arguments: mediaComposition,
});
export const proposeSequence = z.strictObject({
  name: z.literal("propose_sequence"),
  arguments: sequenceInput,
});
// Local MCP may navigate to settings for a failed preview, never set a limit.
export const renderLimitStatus = z.discriminatedUnion("adjustable", [
  z.strictObject({
    adjustable: z.literal(true),
    id: z.uuid(),
    resource: adjustableLimit,
    limitMiB: renderLimitFailure.shape.limitMiB,
    nextFileMiB: renderLimitFailure.shape.nextFileMiB,
  }),
  z.strictObject({ adjustable: z.literal(false), resource: z.literal("fixed") }),
]);
export const openRenderLimits = z.strictObject({
  name: z.literal("open_render_limits"),
  arguments: z.strictObject({ failureId: z.uuid() }),
});
// Playback and inspection do not confer permission to change the project.
export const cutReviewStatus = z.strictObject({
  batchId: z.uuid(),
  clipId: extraction.shape.clipIds.element,
  count: z.int().positive(),
  current: z.int().positive(),
  included: z.int().nonnegative(),
  removedFrames: z.int().nonnegative(),
  withinLimit: z.boolean(),
});
export const controlCutReview = z.strictObject({
  name: z.literal("control_cut_review"),
  arguments: z
    .strictObject({
      batchId: z.uuid(),
      action: z.enum(["inspect", "play", "apply"]),
      cut: z.int().positive().optional(),
      mode: z.enum(["Proposed", "Original", "Removed only"]).optional(),
    })
    .refine(
      ({ action, cut, mode }) =>
        (action === "apply" ? cut === undefined : cut !== undefined) &&
        (action === "play" || mode === undefined),
    ),
});
export const cutResult = z.union([
  z.strictObject({ status: z.enum(["applied", "review_changed"]) }),
  z.strictObject({
    status: z.enum(["inspected", "playing"]),
    cut: z.int().positive(),
    start: z.int().nonnegative(),
    end: z.int().positive(),
    decision: z.enum(["Keep", "Shorten", "Cut", "undecided"]),
    included: z.boolean(),
  }),
]);
export type CutControls = {
  requestClose: () => void;
  status: z.infer<typeof cutReviewStatus> | undefined;
  control: (
    input: z.infer<typeof controlCutReview>["arguments"],
  ) => z.infer<typeof cutResult> | { error: "busy" };
};
export const reviewCuts = z.strictObject({
  name: z.literal("review_cuts"),
  arguments: z.strictObject({
    clipId: extraction.shape.clipIds.element.optional(),
    includeEdges: z.boolean().optional(),
  }),
});
export const reviewTranscript = z.strictObject({
  name: z.literal("review_transcript"),
  arguments: z
    .strictObject({
      search: z.string().trim().min(1).max(120).optional(),
      fillers: z
        .array(z.enum(["um", "uh", "ah"]))
        .min(1)
        .max(3)
        .optional(),
      scope: z.enum(["selection", "timeline"]).optional(),
      clipId: extraction.shape.clipIds.element.optional(),
    })
    .refine((a) => !(a.search && a.fillers) && !(a.scope && a.clipId)),
});
export type TranscriptRequest = z.infer<typeof reviewTranscript>["arguments"];
export const correctTranscript = z.strictObject({
  name: z.literal("correct_transcript"),
  arguments: z
    .strictObject({
      search: z.string().trim().min(1).max(160).regex(/^\S+$/u),
      replacement: z.string().trim().min(1).max(160),
      scope: z.enum(["selection", "timeline"]).optional(),
      clipId: extraction.shape.clipIds.element.optional(),
    })
    .refine((a) => !(a.scope && a.clipId)),
});
export type TranscriptCorrection = z.infer<typeof correctTranscript>["arguments"];
export const proposeClipEdit = z.strictObject({
  name: z.literal("propose_clip_edit"),
  arguments: videoProgram.extend({
    clipId: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
    description: z.string().trim().min(1).max(500),
  }),
});
