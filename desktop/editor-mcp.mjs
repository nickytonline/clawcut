import { blood } from "../out/blood.js";
import { suggestedIncrease } from "../out/render-limits.js";
import { findTimelineSpeech } from "./transcript-access.mjs";
import {
  transcriptQuery,
  transcriptDescription,
  speechTarget,
  seekSpeechDescription,
} from "./transcript-view.mjs";
import { createActor, toPromise } from "xstate";
import { approvalSlot } from "./mcp-approval.mjs";
import {
  formatForm,
  suggestedTarget,
  parseFormatAnswer,
  stateInput,
  targetFor,
  videoFormat,
} from "./asset-format.mjs";
import { cutForm, cutChoice, PauseScanError } from "./review-cuts.mjs";
import { editorClient } from "./editor-client.mjs";
import { LineBuffer } from "./line-buffer.mjs";
import { editorRequest } from "./editor-request.mjs";
import {
  capabilities,
  complete,
  identity,
  registerSkills,
  replay,
  replayCall,
} from "./skill-mcp.mjs";
import fs from "node:fs/promises";
import { createServer } from "node:net";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
  ErrorCode,
  McpError,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  allowDomain,
  clearAnnotations,
  setTheme,
  videoExport,
  projectPath,
  openProject,
  createProject,
  editorCall,
  editorTools,
  proposeClipEdit,
  reviewCuts,
  reviewTranscript,
  correctTranscript,
  controlCutReview,
  cutResult,
  cutReviewStatus,
  proposeComposition,
  proposeSequence,
  openRenderLimits,
  renderLimitStatus,
} from "../out/editor-tools.js";
import { programGuide } from "./composition.mjs";
import {
  publicTimeline,
  defaultCaptionSource,
  compile,
  pauseTargets,
  reviewScope,
  pauseCost,
  assetSchema,
  projectSchema,
  reportSchema,
  exportResolution,
  defaultExportFps,
  exportFrameRate,
  sidecarFormat,
} from "../out/model.js";
import { imageData, imageLimit } from "./image-import.mjs";
import { preparedImage, preparedMedia } from "./editor-uploads.mjs";
import { webCalls, webTools, WebError } from "./web.mjs";
import { adapterTarget } from "./mcp-adapter.mjs";
import { connectSocket, socketPath, listenWindows } from "./mcp-socket.mjs";

const revision = z.uuid();
const assemblyGuide =
  "Always assemble editable timelines with propose_sequence using Media IDs and integer timeline frames, including for external renders. The /assemble-video skill documents this workflow when available. Use propose_edits for targeted revisions. Never write project.json, run custom assembly scripts or flatten a timeline into one render. For large files open the picker with request_action import and refresh Media. If blocked, explain the limit and stop.";
const videoSetup =
  "Before building a video, call get_editor_state with prepareVideo: {} in the intended project to confirm resolution and frame rate before generating any assets, including external renders. Put explicit choices in prepareVideo without asking again. If status is needs_confirmation, ask assetTarget.question in chat. Wait for their answer even in direct mode. Stop on cancelled. Use the confirmed assetTarget for this video. Omit prepareVideo on routine reads. Match generated visuals and export_video to the agreed format. Explain any tool limits before proceeding. Top-level fps is the timeline timebase.";
const instructions = `${assemblyGuide} ${videoSetup} Read get_editor_state before each edit or command. For reviews, follow reviewScope unless the user names another target. With no selection review the entire timeline. The playhead alone does not select a clip. For quiet intervals use review_cuts without clipId to follow this scope. Use propose_edits for ordinary timeline edits. Use propose_composition only to create new visuals, animation, narration or music when its 720p 30 fps output fits the agreed format. For custom changes to a timeline clip use propose_clip_edit. Let Clawcut run creative code in offline OpenShell by default. Import original source assets first, then reference their IDs. External rendering and imports remain available when requested or needed. Explain any limitation before switching execution outside Clawcut. A pending_review response means wait for the person in Clawcut. If a preview fails, read get_editor_state. When renderLimit.adjustable is true, offer open_render_limits for that failure. When false, direct the person to the explanation in Clawcut. Keep the proposal open for Retry preview. Relay nextStep after confirmation.`;
const filename = z
  .string()
  .min(1)
  .max(255)
  .regex(/^[^/\\:\p{Cc}\p{Cf}]+$/u);
const imageInput = z.strictObject({
  name: filename.max(250),
  data: imageData,
});
const mediaInput = imageInput.extend({
  name: filename.regex(/^.+\.(mp4|m4v|mov|m4a|webm|mkv|wav|mp3|aac|flac|ogg|avi)$/iu),
});
const localImage = z.strictObject({ name: z.literal("import_image"), arguments: imageInput });
const limitInput = openRenderLimits.shape.arguments.extend({
  confirmedInChat: z
    .literal(true)
    .optional()
    .describe("Only after answering yes to needs_confirmation."),
});
const localCall = z.discriminatedUnion("name", [
  editorCall,
  reviewCuts,
  reviewTranscript,
  correctTranscript,
  controlCutReview,
  z.strictObject({ name: z.literal("get_transcript"), arguments: transcriptQuery }),
  z.strictObject({ name: z.literal("seek_to_speech"), arguments: speechTarget }),
  proposeClipEdit,
  proposeComposition,
  proposeSequence,
  openRenderLimits.extend({ arguments: limitInput }),
  replay,
  localImage,
  z.strictObject({ name: z.literal("import_media"), arguments: mediaInput }),
  clearAnnotations,
  setTheme,
  videoExport,
  openProject,
  createProject,
  allowDomain,
  ...webCalls,
]);
export function catalog(local = false) {
  const tools = Object.entries(editorTools).map(([name, { description, input }]) => {
    const schema = !local
      ? input
      : name === "get_editor_state"
        ? stateInput
        : input.safeExtend({ revision });
    return {
      name,
      description:
        local && name === "get_editor_state"
          ? description +
            ` ${assemblyGuide} ${videoSetup} If assetTarget is null, settings are loading. Read again before asking. Includes exportDefaults, captionSources and background transcript coverage when available. Use seek_to_speech to find and jump to spoken words. Use get_transcript to read without moving. If transcript.shared is false and speech is needed, explain how to allow Local MCP clients in Project Settings → Transcript access. Clawcut runs propose_composition and propose_clip_edit at 720p and 30 fps in offline OpenShell.`
          : local
            ? (name === "extract_audio"
                ? description
                : name === "propose_edits"
                  ? "Submit up to 10 undoable edits in order. For timeline assembly use propose_sequence. Card titles use start or end and integer frames. Split at an absolute frame. Place uses an existing asset. Use holdOpening with a video clip id and frames N (1–30) to show clip-relative frame N from the start without shifting audio or duration. Zero clears the hold."
                  : "Dispatch a UI command. Only seek takes a frame and only select takes a clipId. Save updates the open project. Check unsaved in get_editor_state after dispatch. Import and export open desktop dialogs. Use export_video for a destination and export options. To upload bytes without a picker, use import_media or import_image.") +
              " Read the current revision first. Runs immediately when direct is true, otherwise awaits human review." +
              (name === "propose_edits"
                ? " Changing an existing title card’s duration always returns pending_review with a sync warning."
                : "")
            : description,
      inputSchema: z.toJSONSchema(schema, { target: "draft-7" }),
    };
  });
  if (local) {
    tools.push(
      {
        name: "propose_skill",
        description:
          "Replay a shared deterministic skill on one visual clip. Use the SKILL.md URI and resources[0].digest from skills/list or skills/get, a clipId and the current editor revision. Direct mode applies immediately, otherwise review in Clawcut. Instructions alone cannot be replayed.",
        inputSchema: z.toJSONSchema(replay.shape.arguments.extend({ revision }), {
          target: "draft-7",
        }),
      },
      {
        name: "correct_transcript",
        description:
          "Correct transcript text only: replace a whole word or name with replacement, case-insensitively, preserving surrounding punctuation. Audio, video and timing never change. Defaults to selected clips or the timeline; use scope timeline for everywhere. Corrections affect all uses of matched source words in this project. Requires shared transcript access and a fresh revision. Direct mode applies one undoable correction; Review mode waits for human Apply. Use this for renaming words, not audio replacement.",
        inputSchema: z.toJSONSchema(correctTranscript.shape.arguments.safeExtend({ revision }), {
          target: "draft-7",
        }),
      },
      {
        name: "review_transcript",
        description:
          "Review removal of spoken words locally. Omit search to find fillers (um, uh, ah), or pass a literal whole phrase. Choose fillers or search, never both. Default to selected clips or the timeline; override with scope or clipId. Requires shared transcript access and a fresh revision. Opens human review of all-track cuts even in direct mode. Wait for Apply in Clawcut.",
        inputSchema: z.toJSONSchema(reviewTranscript.shape.arguments.safeExtend({ revision }), {
          target: "draft-7",
        }),
      },
      {
        name: "review_cuts",
        description:
          "Find pauses locally in selected video clips, or across the video timeline if nothing is selected. Supply clipId for one specific video. Set includeEdges to true to include quiet starts and ends. For existing splits or trims, use request_action with action timelineCuts. Read get_editor_state first. Clawcut asks the person to review or apply the batch via MCP form, or opens review directly when forms are unavailable. Stop on cancelled. For pending_review, read get_editor_state for cutReview.",
        inputSchema: z.toJSONSchema(reviewCuts.shape.arguments.extend({ revision }), {
          target: "draft-7",
        }),
      },
      {
        name: "control_cut_review",
        description:
          "Read get_editor_state for revision and cutReview.batchId before each call. Inspect or play a one-based cut in the open review. The start and exclusive end are original timeline frames. Play defaults to Proposed. For apply, omit cut and mode. Clawcut asks for a new MCP form confirmation of the included cuts, or leaves the review open for manual application. Stop on cancelled.",
        inputSchema: z.toJSONSchema(controlCutReview.shape.arguments.safeExtend({ revision }), {
          target: "draft-7",
        }),
      },
      {
        name: "propose_clip_edit",
        description:
          "Propose a one-off edit on one timeline image or video (max 300 frames). Read the current revision. Provide a plain-language description and offline Python defining edit(image, i). Return a same-size RGB Pillow image for each zero-based frame i. Globals: Image, np, cv2, math, width, height, fps=30, frames. Canvas 1280x720 or 720x1280. No file, network, shell or audio access. Ask for location if unclear. The person previews and accepts in Clawcut even in direct mode. Returns pending_review. No media or script output is returned.",
        inputSchema: z.toJSONSchema(proposeClipEdit.shape.arguments.extend({ revision }), {
          target: "draft-7",
        }),
      },
      {
        name: "propose_sequence",
        description:
          "Append an editable sequence in one undoable edit. Read get_editor_state first. Supply 1–24 ordered shots, each an image or video assetId or a fading card with text. Use integer frames at the timeline fps. Only video accepts a nonzero source offset. Optional beat adds a story marker at the start of that shot. Optional voiceId and musicId must each reference an audio asset covering the full sequence. Always returns pending_review on success, even in direct mode. Wait for approval and read back the cut before continuing.",
        inputSchema: z.toJSONSchema(proposeSequence.shape.arguments.extend({ revision }), {
          target: "draft-7",
        }),
      },
      {
        name: "propose_composition",
        description:
          "Create new footage, animation and sound in Clawcut. For assembly use propose_sequence. Read the revision first. For new videos, confirm any missing assetTarget choices before generating assets. This tool only renders at 30 fps on a 1280x720 or portrait 720x1280 canvas. Each scene may reference one image or video assetId from get_editor_state. For video, offset is the optional zero-based source frame (default 0). The range must fit. Inside frame(t), source is the fitted still or current video frame. Original sound is excluded. Use source.copy() before drawing. " +
          programGuide +
          " Returns pending_review. Even in direct mode, the person chooses whether to render offline in OpenShell, then append or replace the cut.",
        inputSchema: z.toJSONSchema(proposeComposition.shape.arguments.extend({ revision }), {
          target: "draft-7",
        }),
      },
      {
        name: "open_render_limits",
        description:
          "Offer the suggested file limit and retry, when available through a form, or open custom limits for a failed MCP preview. Only when renderLimit.adjustable is true, use the latest get_editor_state revision and renderLimit.id as failureId. On needs_confirmation, ask the question in chat. Only after yes, read again and repeat for the same failure with confirmedInChat true. Stop on cancellation. On dispatched or retrying, relay nextStep. Never approve a preview for the person.",
        inputSchema: z.toJSONSchema(limitInput.extend({ revision }), { target: "draft-7" }),
      },
      {
        name: "import_image",
        description:
          "Add one still PNG, JPEG or WebP to Media. Supply a display name and canonical base64 data (8 MiB decoded, 16 megapixels). No paths or URLs. Read the revision first. Returns assetId and name if applied, otherwise pending_review.",
        inputSchema: z.toJSONSchema(imageInput.extend({ revision }), { target: "draft-7" }),
      },
      {
        name: "import_media",
        description:
          "Add a video or audio file to Media without a picker. Supply the original filename including extension and canonical base64 data (8 MiB decoded, five minutes, 16 megapixels). Supports MP4, M4V, MOV, M4A, WebM, MKV, WAV, MP3, AAC, FLAC, OGG and AVI. No paths or URLs. Read the revision first. Returns assetId and name if applied, otherwise pending_review.",
        inputSchema: z.toJSONSchema(mediaInput.extend({ revision }), { target: "draft-7" }),
      },
      {
        name: "export_video",
        description:
          "Export the current cut including unsaved edits. Read get_editor_state for revision, exportDefaults and captionSources. Pass path as an existing absolute or ~/ folder (uses the project name) or a full .mp4 path. Omit path to ask for it via MCP or the native Save dialog. Defaults to MP4 only at the saved resolution (initially 4K). Override resolution with 1080p, 1440p or 4K. fps is 30 or 60 (default 60) at any resolution. Timeline frames remain at 30 fps. formats accepts any subset of [srt, vtt, txt] or all three. source selects local Whisper (audio) or imported transcript (markers). Defaults to audio when available. Set rememberResolution only to explicitly change the device default after success. Review returns pending_review. Direct access waits for exported or cancelled. Replacement and upscaling still require confirmation in Clawcut.",
        inputSchema: z.toJSONSchema(videoExport.shape.arguments.safeExtend({ revision }), {
          target: "draft-7",
          io: "input",
        }),
      },
      {
        name: "set_theme",
        description:
          "Set Clawcut’s appearance for all projects on this device. Use system to follow the OS. Read theme and revision from get_editor_state first. Applies immediately with direct access, otherwise awaits review. Leaves the video unchanged.",
        inputSchema: z.toJSONSchema(setTheme.shape.arguments.extend({ revision }), {
          target: "draft-7",
        }),
      },
      {
        name: "clear_annotations",
        description:
          "Remove all notes and markers from the current cut in one undoable edit. Read the revision first. Leaves clips and Media unchanged.",
        inputSchema: z.toJSONSchema(clearAnnotations.shape.arguments.extend({ revision }), {
          target: "draft-7",
        }),
      },
      {
        name: "open_project",
        description:
          "Open a saved project by absolute or ~/ folder path without dialogs in any access mode. Requires a fresh revision and a saved, idle editor. After opened, read the new editor state.",
        inputSchema: z.toJSONSchema(openProject.shape.arguments.extend({ revision }), {
          target: "draft-7",
        }),
      },
      {
        name: "create_project",
        description:
          "Create and open an empty project without dialogs in any access mode. Supply an absolute or ~/ folder path with an existing parent. The folder must be new or empty. Its name becomes the project name. Requires a fresh revision and a saved, idle editor. After opening, read get_editor_state. For a new video, pass prepareVideo with only the format choices already given to prompt for the rest before generating assets.",
        inputSchema: z.toJSONSchema(createProject.shape.arguments.extend({ revision }), {
          target: "draft-7",
        }),
      },
      {
        name: "allow_domain",
        description:
          "Add a read-only HTTPS host to the current project's OpenShell policy. Supply host without protocol, path, wildcard or port. Set includeSubdomains to true only for recursive access. Read the revision first. Applies to every path on the host. Revoke access in Project Settings.",
        inputSchema: z.toJSONSchema(allowDomain.shape.arguments.safeExtend({ revision }), {
          target: "draft-7",
          io: "input",
        }),
      },
      ...webTools(revision),
      {
        name: "get_transcript",
        description:
          transcriptDescription +
          " Requires Local MCP clients access under Transcript access in Project Settings or Global settings and a fresh revision.",
        inputSchema: z.toJSONSchema(transcriptQuery.extend({ revision }), { target: "draft-7" }),
      },
      {
        name: "seek_to_speech",
        description:
          seekSpeechDescription +
          " Requires Local MCP clients transcript access and a fresh revision. Respects the editor’s command approval mode.",
        inputSchema: z.toJSONSchema(speechTarget.extend({ revision }), { target: "draft-7" }),
      },
    );
  }
  const hints = blood({ op: "annotations", names: tools.map((tool) => tool.name) });
  return tools.map((tool, i) => ({ ...tool, annotations: hints[i] }));
}

const state = z.strictObject({
  revision,
  cutReview: cutReviewStatus.optional(),
  batch: z.array(assetSchema.shape.id).max(500).optional(),
  renderLimit: renderLimitStatus.optional(),
  direct: z.boolean(),
  unsaved: z.boolean(),
  theme: setTheme.shape.arguments.shape.theme,
  preferredResolution: exportResolution,
  exportDialog: videoFormat.optional(),
  exportSettingsPending: z.boolean().optional(),
  project: projectSchema,
  at: z.int().nonnegative(),
  selected: z
    .string()
    .regex(/^[a-zA-Z0-9_-]{1,64}$/)
    .optional(),
});
function assetTarget({ exportDialog, exportSettingsPending, preferredResolution, project }) {
  if (exportSettingsPending) {
    return null;
  }
  const resolution = exportDialog?.resolution ?? preferredResolution;
  const fps = exportDialog?.fps ?? defaultExportFps;
  const source = exportDialog ? "exportDialog" : "exportDefaults";
  return suggestedTarget({ resolution, fps, source }, project.portrait);
}

export function publicState(value) {
  const current = state.parse(value);
  const {
    revision: version,
    project,
    at,
    selected,
    direct,
    unsaved,
    theme,
    preferredResolution,
  } = current;
  const timeline = publicTimeline(project);
  return {
    revision: version,
    name: project.name,
    cutReview: current.cutReview,
    renderLimit: current.renderLimit,
    direct,
    unsaved,
    theme,
    assetTarget: assetTarget(current),
    exportDefaults: {
      resolution: preferredResolution,
      fps: defaultExportFps,
      formats: [],
      source: defaultCaptionSource(timeline.captionSources),
      rememberResolution: false,
    },
    ...timeline,
    cardDefaults: project.cardDefaults,
    playhead: at,
    selected,
    reviewScope: reviewScope(selected, current.batch),
  };
}

// Never forward exceptions from IPC, filesystem operations or schema validation.
class EditorError extends Error {}
class TranscriptAccessError extends EditorError {}

// Only an explicit project switch can complete in a new renderer session.
export function editorBridge(active, send, inspect, web, scan) {
  const pending = new Map();
  const uploads = approvalSlot(active, "Media proposal expired.");
  const destinations = approvalSlot(active, "Export request expired. Request another export.");
  const bridge = {
    retire(session, next, request) {
      uploads.clear(session);
      destinations.clear(session);
      for (const actor of pending.values()) {
        actor.send({ type: "RETIRE", session, next, request });
      }
    },
    clearExport: destinations.clear,
    takeExport: destinations.take,
    clearUpload: uploads.clear,
    takeUpload: uploads.take,
    call: async (call, version, signal) => {
      const session = active();
      if (!session) {
        throw new EditorError("Open a project in Clawcut first.");
      }
      if (pending.size >= 8) {
        throw new EditorError("Editor busy. Try again.");
      }
      if (call.name === "review_transcript" || call.name === "correct_transcript") {
        const status = session.speech?.status();
        if (
          !status ||
          status.revision !== version ||
          !status.total ||
          status.done !== status.total
        ) {
          throw new EditorError(
            "Wait for timeline transcription to finish, then refresh the editor state.",
          );
        }
        if (!status.shared) {
          throw new TranscriptAccessError(
            "Allow Local MCP clients in Transcript access to review spoken words.",
          );
        }
      }
      if (call.name === "get_transcript" || call.name === "seek_to_speech") {
        const state = await bridge.call(
          { name: "get_editor_state", arguments: {} },
          undefined,
          signal,
        );
        if (session !== active() || state.revision !== version) {
          throw new EditorError("Stale revision. Read the current editor state and retry.");
        }
        const status = session.speech?.status();
        if (!status || status.revision !== version) {
          throw new EditorError("Transcript is not ready. Refresh the editor state and retry.");
        }
        if (!status.shared) {
          throw new TranscriptAccessError(
            "To find spoken words, choose Project Settings → Transcript access → Local MCP clients → Allow. This shares speech from this project, including unused takes, with all local MCP clients.",
          );
        }
        let match;
        try {
          if (call.name === "get_transcript") {
            return session.speech.read(call.arguments, "shared", version);
          }
          match = findTimelineSpeech(session.speech, version, "shared", call.arguments);
        } catch {
          throw new EditorError(
            "Transcript source unavailable. Read the current editor state again.",
          );
        }
        if (match.frame === undefined) {
          return match;
        }
        if (match.frame >= state.duration) {
          throw new EditorError("The timeline changed. Refresh and retry.");
        }
        const result = await bridge.call(
          { name: "request_action", arguments: { action: "seek", frame: match.frame } },
          version,
          signal,
        );
        return { status: result.status, frame: match.frame, approximate: match.approximate };
      }
      const fromWeb = webCalls.some((schema) => schema.shape.name.value === call.name);
      if (fromWeb) {
        // Check the live renderer before touching the network, even on reads.
        const state = await bridge.call(
          { name: "get_editor_state", arguments: {} },
          undefined,
          signal,
        );
        if (session !== active() || state.revision !== version) {
          throw new EditorError("Stale revision. Read the current editor state and retry.");
        }
        if (call.name !== "import_web_asset") {
          return web(session, call, signal ?? AbortSignal.timeout(45_000));
        }
      }
      const request = randomUUID();
      const owner = { session, request, version };
      if (fromWeb || call.name === "import_image" || call.name === "import_media") {
        const stop = uploads.prepare(owner, fromWeb ? 45_000 : 15_000);
        if (!stop) {
          throw new EditorError("Finish the current media import first.");
        }
        const dismiss = () => uploads.clear(session, request);
        signal?.addEventListener("abort", dismiss, { once: true });
        try {
          signal?.throwIfAborted();
          const { name, data, extension } = fromWeb
            ? await web(session, call, stop)
            : {
                ...call.arguments,
                extension:
                  call.name === "import_media"
                    ? call.arguments.name.split(".").at(-1).toLowerCase()
                    : undefined,
              };
          stop.throwIfAborted();
          const meta = await inspect(session, data, stop, extension);
          stop.throwIfAborted();
          if (active() !== session) {
            throw new EditorError("The open project changed.");
          }
          if (meta.error === "missing_pillow") {
            throw new EditorError("Install Pillow in the Clawcut Python environment.");
          }
          const stem = name.replace(/\.(?:png|jpe?g|webp)$/i, "");
          const upload = extension
            ? preparedMedia(meta, data, name, extension, session.log)
            : preparedImage(meta, data, stem, session.log);
          if (
            !extension &&
            name.toLowerCase().replace(/\.jpeg$/, ".jpg") === upload.name.toLowerCase()
          ) {
            upload.name = name;
          }
          const expires = uploads.prepared(owner, upload);
          if (!expires) {
            throw new EditorError("Media proposal expired.");
          }
          call = {
            name: "review_upload",
            arguments: { name: upload.name, preview: upload.preview, expires },
          };
        } catch (error) {
          dismiss();
          if (error instanceof EditorError || error instanceof WebError) {
            throw error;
          }
          if (fromWeb) {
            throw new EditorError(
              "Could not decode the web asset. Check the format, duration and dimensions.",
            );
          }
          if (call.name === "import_media") {
            throw new EditorError(
              "Check the file extension and media data. The limits are five minutes and 16 megapixels.",
            );
          }
          throw new EditorError("Could not prepare a still PNG, JPEG or WebP up to 16 megapixels.");
        } finally {
          signal?.removeEventListener("abort", dismiss);
        }
      }
      if (call.name === "export_video" && call.arguments.path) {
        const expires = destinations.offer(owner, projectPath.parse(call.arguments.path));
        if (!expires) {
          throw new EditorError("Finish the current export review first.");
        }
        // Internal IPC metadata only. The client cannot choose the deadline.
        call = { ...call, expires };
      }
      const opening = call.name === "open_project" || call.name === "create_project";
      const actor = createActor(editorRequest, { input: { session, request, name: call.name } });
      const cancel = () => actor.send({ type: "CANCEL" });
      try {
        // Decoding an upload or checking a web revision may have yielded.
        if (pending.size >= 8) {
          throw new EditorError("Editor busy. Try again.");
        }
        signal?.throwIfAborted();
        actor.subscribe({ complete: () => pending.delete(request) });
        pending.set(request, actor);
        const result = toPromise(actor.start());
        signal?.addEventListener("abort", cancel, { once: true });
        // This private read keeps the live project and source paths inside the broker.
        const wire = call.name === "scan_cuts" ? { name: "get_editor_state", arguments: {} } : call;
        send({ session: session.id, request, revision: version, call: wire });
        const { error, value: response } = await result;
        if (error) {
          throw new EditorError(error);
        }
        if (opening && response?.status === "opened" && active() !== session) {
          return { status: "opened" };
        }
        if (active() !== session) {
          throw new EditorError("The open project changed.");
        }
        if (response?.error === "stale") {
          throw new EditorError("Stale revision. Read the current editor state and retry.");
        }
        if (response?.error === "busy") {
          throw new EditorError(
            "Finish the current review or operation, then read the editor state again.",
          );
        }
        if (response?.error === "unsaved") {
          throw new EditorError(
            "Save the current project or discard unsaved changes in Clawcut before opening another project.",
          );
        }
        if (response?.error === "source") {
          throw new EditorError(
            "Read get_editor_state and choose an image or video assetId from Media. Only videos accept offset. The requested frames must fit the source.",
          );
        }
        if (response?.error === "create") {
          throw new EditorError(
            "Could not create the project. Choose a new or empty folder in an existing writable directory, then read the editor state again.",
          );
        }
        if (response?.error === "open") {
          throw new EditorError(
            "Could not open the project. Check the folder path and project.json, then read the editor state again.",
          );
        }
        if (opening) {
          throw new EditorError("The project did not switch. Read the current editor state again.");
        }
        if (response?.error === "captions") {
          throw new EditorError(
            "No matching caption source. Check captionSources in get_editor_state, or omit formats for MP4 only.",
          );
        }
        if (response?.error === "empty") {
          throw new EditorError("Add a video clip or title card before exporting.");
        }
        if (response?.error === "export") {
          throw new EditorError(
            "Export failed. Check the destination folder, caption tools and Export history in Clawcut before retrying.",
          );
        }
        if (response?.error === "network") {
          throw new EditorError(
            "Could not update network permissions. Finish active agent work and review Project Settings.",
          );
        }
        if (response?.error && call.name === "propose_sequence") {
          throw new EditorError(
            "Cannot append this sequence. Read get_editor_state and check Media IDs, source ranges, audio coverage, track overlaps and project limits. No changes applied.",
          );
        }
        if (response?.error) {
          throw new EditorError(
            "Invalid target, conflicting edits or no change to review. Read the current editor state and retry.",
          );
        }
        if (call.name === "scan_cuts") {
          const current = state.parse(response);
          if (current.revision !== version || current.cutReview) {
            throw new EditorError("The timeline or review changed. Read the editor state again.");
          }
          const { project } = current;
          const { clipId, includeEdges } = call.arguments;
          const ids = pauseTargets(
            compile(project).clips,
            clipId ?? current.selected,
            clipId ? [] : current.batch,
          );
          let cuts;
          try {
            cuts = await scan(session, project, ids, signal, includeEdges);
          } catch (error) {
            throw error instanceof PauseScanError ? new EditorError(error.message) : error;
          }
          if (active() !== session) {
            throw new EditorError("The open project changed.");
          }
          const cost = pauseCost(project);
          return {
            cuts,
            included: cuts.ranges.length,
            removedFrames: cuts.ranges.reduce((sum, r) => sum + r.end - r.start, 0),
            withinLimit:
              project.clips.length + cuts.ranges.reduce((sum, r) => sum + cost(r), 0) <= 500,
            independent: project.clips.some((c) => c.track !== "video" && !c.linkedTo),
          };
        }
        if (call.name === "get_editor_state") {
          const state = publicState(response);
          const transcript = session.speech?.status();
          if (transcript && transcript.revision === state.revision) {
            state.transcript = {
              ...transcript,
              uri: "clawcut://project/" + session.id + "/transcript",
            };
          }
          return state;
        }
        if (call.name === "export_video") {
          const result = z
            .union([
              z.strictObject({ status: z.enum(["pending_review", "cancelled"]) }),
              z.strictObject({
                status: z.literal("exported"),
                version: reportSchema.shape.version,
                resolution: exportResolution,
                fps: exportFrameRate.optional(),
                filename: z
                  .string()
                  .max(255)
                  .regex(/^[^/\p{Cc}]+\.mp4$/iu)
                  .optional(),
                formats: z.array(sidecarFormat).max(3),
                captionError: z.boolean(),
                remembered: z.boolean(),
              }),
            ])
            .parse(response);
          if (result.status === "pending_review") {
            destinations.review(session, request);
          }
          return result;
        }
        if (call.name === "extract_audio") {
          const ids = editorTools.extract_audio.input.shape.clipIds.element.array().max(500);
          return z
            .strictObject({
              status: z.enum(["unchanged", "pending_review", "applied"]),
              skipped: z.strictObject({ silent: ids, duplicates: ids }),
            })
            .parse(response);
        }
        if (call.name === "control_cut_review") {
          return cutResult.parse(response);
        }
        if (call.name === "open_render_limits") {
          return z
            .strictObject({ status: z.enum(["dispatched", "retrying", "review_changed"]) })
            .parse(response);
        }
        if (call.name === "review_cuts") {
          return z.strictObject({ status: z.enum(["applied", "pending_review"]) }).parse(response);
        }
        if (call.name === "correct_transcript") {
          return z
            .union([
              z.strictObject({ status: z.literal("pending_review") }),
              z.strictObject({
                status: z.enum(["applied", "unchanged"]),
                count: z.int().nonnegative(),
              }),
            ])
            .parse(response);
        }
        if (
          call.name === "propose_clip_edit" ||
          call.name === "propose_composition" ||
          call.name === "propose_sequence" ||
          call.name === "review_transcript"
        ) {
          return z.strictObject({ status: z.literal("pending_review") }).parse(response);
        }
        if (call.name === "allow_domain") {
          return z
            .strictObject({ status: z.enum(["pending_review", "applied", "already_allowed"]) })
            .parse(response);
        }
        if (call.name === "review_upload") {
          if (response?.status === "pending_review") {
            uploads.review(session, request);
            return { status: "pending_review" };
          }
          const applied = z
            .strictObject({ status: z.literal("applied"), assetId: z.uuid() })
            .parse(response);
          return { ...applied, name: call.arguments.name };
        }
        if (call.name === "propose_edits" && response?.status === "pending_review") {
          return z
            .strictObject({
              status: z.literal("pending_review"),
              warning: z.string().max(500).optional(),
            })
            .parse(response);
        }
        return z
          .strictObject({
            status: z.enum([
              "pending_review",
              call.name === "request_action" ? "dispatched" : "applied",
            ]),
          })
          .parse(response);
      } finally {
        destinations.settled(session, request);
        uploads.settled(session, request);
        signal?.removeEventListener("abort", cancel);
        actor.stop();
      }
    },
    reply(session, request, value) {
      if (active() === session) {
        pending.get(request)?.send({ type: "REPLY", session, value });
      }
    },
  };
  return bridge;
}

// Keep the installed SDK's legacy initialize handshake. The newer stdio
// discovery path sends a version per request. SDK 1 also strips resultType
// while validating tools/call, so add the envelope after that validation.
class EditorTransport extends StdioServerTransport {
  // Track outstanding client requests and the response format each expects.
  pending = new Map();
  constructor(socket, options) {
    super(socket, socket, options);
    // The SDK has no option for the buffer, so replace its private field. If an
    // update renames it, imports only get slower and line-buffer.test.mjs fails.
    this._readBuffer = new LineBuffer(options);
    this.socket = socket;
    // A Unix half-close means no more input. Flush queued replies, but
    // never wait indefinitely for a prompt or a cancelled request.
    socket.once("end", () => {
      if (!this.pending.size) {
        socket.end();
        return;
      }
      const timer = setTimeout(() => socket.destroy(), 2000);
      socket.once("close", () => clearTimeout(timer));
    });
  }
  start() {
    const receive = this.onmessage;
    this.onmessage = (message) => {
      if ("id" in message && "method" in message) {
        const version = message.params?._meta?.["io.modelcontextprotocol/protocolVersion"];
        if (version !== undefined) {
          if (version !== "2026-07-28") {
            void super.send({
              jsonrpc: "2.0",
              id: message.id,
              error: {
                code: -32_022,
                message: "Unsupported protocol version",
                data: { supported: ["2026-07-28"], requested: version },
              },
            });
            return;
          }
        }
        this.pending.set(message.id, version !== undefined);
      } else if (message.method === "notifications/cancelled") {
        this.pending.delete(message.params?.requestId);
      }
      receive?.(message);
    };
    return super.start();
  }
  async send(message) {
    // Server-initiated requests can use the same ID as a client request.
    if (!("id" in message) || "method" in message) {
      return super.send(message);
    }
    const modern = this.pending.get(message.id);
    if (modern && "result" in message) {
      if (message.result.resultType === "input_required") {
        // The legacy SDK adds a default content array to every tool result.
        const { inputRequests, requestState } = message.result;
        message = {
          ...message,
          result: { resultType: "input_required", inputRequests, requestState },
        };
      } else {
        message = { ...message, result: { ...message.result, resultType: "complete" } };
      }
    }
    await super.send(message);
    this.pending.delete(message.id);
    if (this.socket.readableEnded && !this.pending.size) {
      this.socket.end();
    }
  }
}

const destinationForm = {
  mode: "form",
  message: "Where should Clawcut save the exported video on this computer?",
  requestedSchema: {
    type: "object",
    properties: {
      path: {
        type: "string",
        title: "Export folder or MP4 path",
        description:
          "Enter an existing folder such as ~/Movies or a file such as ~/Movies/Demo.mp4.",
        minLength: 1,
        maxLength: 4096,
      },
    },
    required: ["path"],
  },
};
const toolRequest = CallToolRequestSchema.extend({
  params: CallToolRequestSchema.shape.params.extend({
    inputResponses: z.unknown().optional(),
    requestState: z.string().optional(),
  }),
});
const destinationAnswer = z.union([
  z.object({ action: z.literal("accept"), content: z.strictObject({ path: projectPath }) }),
  z.object({ action: z.enum(["decline", "cancel"]) }),
]);

function toolResult(value) {
  return { content: [{ type: "text", text: JSON.stringify(value) }] };
}

function inputRequired(key, form, requestState) {
  return blood({ op: "protocol", method: "prompt", key, form, state: requestState });
}

// Pass only negotiation metadata and form answers into the wire codec.
// Upload bytes, scripts and the editor's revision authority stay with the host.
function negotiate(params, capability, modern, key) {
  const _meta = modern
    ? params._meta
    : {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientCapabilities": { elicitation: capability },
      };
  return blood({
    op: "protocol",
    method: "negotiate",
    key,
    params: { _meta, inputResponses: modern ? params.inputResponses : undefined },
  });
}

async function elicitFormat(server, form, options, timeout) {
  const expired = "Video format prompt expired. Confirm the format again.";
  if (!timeout) {
    throw new EditorError(expired);
  }
  try {
    return await server.elicitInput(form, { ...options, timeout });
  } catch (error) {
    if (error instanceof McpError && error.code === ErrorCode.RequestTimeout) {
      throw new EditorError(expired);
    }
    throw error;
  }
}

async function prepareVideo({
  submitted,
  choices,
  read,
  client,
  server,
  modern,
  supportsForm,
  retry,
  params,
  options,
}) {
  let current = await read();
  const signature = () => ({ choices, target: current.assetTarget });
  function confirmed(format) {
    client.read(current.revision);
    return toolResult({
      ...current,
      status: "confirmed",
      timelineAssembly: assemblyGuide,
      assetTarget: targetFor(format, current.portrait, "confirmed"),
    });
  }

  let answer;
  if (retry) {
    answer = submitted;
    if (
      !modern ||
      !client.answerFormat(params.requestState, current.revision, signature(), answer?.action)
    ) {
      throw new EditorError(
        "Invalid or expired video format prompt. Read the current settings again.",
      );
    }
  } else {
    if (!current.assetTarget) {
      return toolResult({ status: "settings_pending", assetTarget: null });
    }
    if (choices.resolution && choices.fps) {
      return confirmed(choices);
    }
    const target = suggestedTarget(current.assetTarget, current.portrait, choices);
    if (!supportsForm) {
      return toolResult({ ...current, status: "needs_confirmation", assetTarget: target });
    }
    const form = formatForm(target, choices);
    const id = client.promptFormat(current.revision, signature());
    if (modern) {
      return inputRequired("format", form, id);
    }
    answer = await elicitFormat(server, form, options, client.formatTimeLeft(id));
    // The export dialog can change without a project revision change.
    current = await read();
    if (!client.answerFormat(id, current.revision, signature(), answer?.action)) {
      throw new EditorError("Video settings or project changed. Confirm the format again.");
    }
  }
  const response = parseFormatAnswer(choices, answer);
  if (!response.success) {
    throw new EditorError("Invalid video format. Confirm the resolution and frame rate again.");
  }
  if (response.data.action !== "accept") {
    return toolResult({ status: "cancelled" });
  }
  return confirmed({ ...choices, ...response.data.content });
}

const limitNextStep =
  "In Clawcut, choose a limit, select Save limits, close Project Settings, then select Retry preview.";

function limitQuestion({ name, renderLimit: { resource, limitMiB } }) {
  const amount = limitMiB ? " (" + limitMiB + " MiB)" : "";
  const reason = {
    file: "The preview hit its temporary file size limit" + amount + ".",
    memory: "The preview hit its memory limit" + amount + ".",
    memoryOrCpu:
      "The preview hit its memory" + amount + " or CPU time limit. More memory may help.",
    dockerMemory: "Docker has less memory than requested" + amount + ". Lower render memory.",
  }[resource];
  return (
    reason +
    " Open Render limits for " +
    JSON.stringify(name) +
    " in Clawcut? You choose what to save."
  );
}

function limitChoices({ name, renderLimit }) {
  const increase = suggestedIncrease(renderLimit.resource, renderLimit);
  if (!increase) {
    return;
  }
  const { fromMiB, toMiB } = increase;
  const label = "Increase to " + toMiB + " MiB and retry";
  return {
    increase,
    label,
    form: {
      mode: "form",
      message:
        "The preview hit the " +
        fromMiB +
        " MiB temporary file size limit. Save " +
        toMiB +
        " MiB per file for " +
        JSON.stringify(name) +
        " on this device and retry? You’ll still review the result in Clawcut.",
      requestedSchema: {
        type: "object",
        properties: {
          choice: { type: "string", title: "Render limits", enum: [label, "Custom limits"] },
        },
        required: ["choice"],
      },
    },
  };
}

async function offerRenderLimits({
  submitted,
  call,
  version,
  client,
  server,
  modern,
  supportsForm,
  retry,
  params,
  dispatch,
  options,
}) {
  const { signal } = options;
  const { failureId, confirmedInChat } = call.arguments;
  async function recover(increase) {
    const command = { name: call.name, arguments: { failureId }, ...(increase && { increase }) };
    const result = await dispatch(command, version, signal);
    return toolResult(
      result.status === "retrying"
        ? {
            ...result,
            nextStep:
              "Clawcut is retrying the preview. Review the result in Clawcut before applying it. If blocked again, read get_editor_state.",
          }
        : result.status === "dispatched"
          ? { ...result, nextStep: limitNextStep }
          : result,
    );
  }
  const expired = "The render limits prompt expired or changed. Read the editor state again.";
  async function readFailure() {
    const current = await dispatch({ name: "get_editor_state", arguments: {} }, undefined, signal);
    signal.throwIfAborted();
    return current.revision === version &&
      current.renderLimit?.adjustable &&
      current.renderLimit.id === failureId
      ? current
      : undefined;
  }
  let id, answer;
  if (retry) {
    if (!modern || confirmedInChat) {
      throw new EditorError(expired);
    }
    id = params.requestState;
    answer = submitted;
  } else {
    if (!client.command(version)) {
      throw new EditorError("Read the current editor state first.");
    }
    if (confirmedInChat) {
      if (!client.answerLimits(version, failureId, "chat")) {
        throw new EditorError(expired);
      }
      return recover();
    }
    const current = await readFailure();
    if (!current) {
      return toolResult({ status: "review_changed" });
    }
    const question = limitQuestion(current);
    function askInChat() {
      client.promptLimits(version, failureId, "chat");
      return toolResult({ status: "needs_confirmation", question });
    }
    if (!supportsForm) {
      return askInChat();
    }
    const form = limitChoices(current)?.form ?? {
      mode: "form",
      message: question + " Select “Open render limits” to confirm.",
      requestedSchema: {
        type: "object",
        properties: { open: { type: "boolean", title: "Open render limits" } },
        required: ["open"],
      },
    };
    id = client.promptLimits(version, failureId, "form");
    if (modern) {
      return inputRequired("limits", form, id);
    }
    try {
      answer = await server.elicitInput(form, { ...options, timeout: 300_000 });
    } catch (error) {
      if (
        error instanceof McpError &&
        error.code === ErrorCode.MethodNotFound &&
        client.answerLimits(version, failureId, "form", id)
      ) {
        signal.throwIfAborted();
        return askInChat();
      }
      throw error;
    }
  }
  signal.throwIfAborted();
  if (!client.answerLimits(version, failureId, "form", id)) {
    throw new EditorError(expired);
  }
  if (answer?.action !== "accept") {
    return toolResult({ status: "cancelled" });
  }
  const current = await readFailure();
  if (!current) {
    return toolResult({ status: "review_changed" });
  }
  const offer = limitChoices(current);
  if (offer && answer.content?.choice === offer.label) {
    return recover(offer.increase);
  }
  if (offer ? answer.content?.choice === "Custom limits" : answer.content?.open === true) {
    return recover();
  }
  return toolResult({ status: "cancelled" });
}

async function reviewBatch({
  submitted,
  call,
  version,
  client,
  server,
  modern,
  supportsForm,
  params,
  retry,
  dispatch,
  options,
}) {
  const { signal } = options;
  const opening = call.name === "review_cuts";
  let id, answer;
  if (retry) {
    if (!modern) {
      throw new EditorError("Invalid cut review response.");
    }
    id = params.requestState;
    answer = submitted;
  } else {
    if (!client.command(version)) {
      throw new EditorError("Read the current editor state first.");
    }
    // The UI already owns this path, including scan progress and cancellation.
    if (opening && !supportsForm) {
      return toolResult(await dispatch(call, version, signal));
    }
    let batch;
    if (opening) {
      batch = await dispatch({ name: "scan_cuts", arguments: call.arguments }, version, signal);
      if (!batch.included) {
        return toolResult({ status: "no_pauses", count: 0 });
      }
    } else {
      const current = await dispatch(
        { name: "get_editor_state", arguments: {} },
        undefined,
        signal,
      );
      if (current.revision !== version || current.cutReview?.batchId !== call.arguments.batchId) {
        return toolResult({ status: "review_changed" });
      }
      batch = {
        ...current.cutReview,
        independent: current.clips.some((c) => c.track !== "video" && !c.linkedTo),
      };
    }
    signal.throwIfAborted();
    if (!supportsForm || !batch.withinLimit || !batch.included) {
      if (!opening) {
        return toolResult({ status: "pending_review" });
      }
      return toolResult(
        await dispatch(
          { ...call, prepared: { cuts: batch.cuts, choice: "review" } },
          version,
          signal,
        ),
      );
    }
    const form = cutForm(batch);
    id = client.promptCuts(version, call, batch);
    if (modern) {
      return inputRequired("cuts", form, id);
    }
    try {
      answer = await server.elicitInput(form, { ...options, timeout: 300_000 });
    } catch (error) {
      // Some clients advertise forms but have no elicitation handler.
      const fallback = client.takeCuts(id, version, call);
      if (!fallback || !(error instanceof McpError) || error.code !== ErrorCode.MethodNotFound) {
        throw error;
      }
      signal.throwIfAborted();
      if (!opening) {
        return toolResult({ status: "pending_review" });
      }
      return toolResult(
        await dispatch(
          { ...call, prepared: { cuts: fallback.cuts, choice: "review" } },
          version,
          signal,
        ),
      );
    }
  }
  signal.throwIfAborted();
  const batch = client.takeCuts(id, version, call);
  if (!batch) {
    throw new EditorError("The cut prompt expired or changed. Read the editor state again.");
  }
  const choice = cutChoice(answer, batch);
  if (!choice) {
    return toolResult({ status: "cancelled" });
  }
  if (!opening && choice === "review") {
    return toolResult({ status: "pending_review" });
  }
  // Neither the ranges nor the decision are accepted as public tool arguments.
  const command = opening ? { ...call, prepared: { cuts: batch.cuts, choice } } : call;
  const result = await dispatch(command, version, signal);
  return toolResult({ ...result, count: batch.included, removedFrames: batch.removedFrames });
}

function serve(socket, dispatch, list, updates) {
  const server = new Server(identity, {
    capabilities: updates ? { ...capabilities, resources: { subscribe: true } } : capabilities,
    instructions,
  });
  registerSkills(server, list, updates);
  const client = editorClient();
  server.setRequestHandler(ListToolsRequestSchema, () => ({ ...complete, tools: catalog(true) }));
  server.setRequestHandler(toolRequest, async ({ params }, { signal, requestId }) => {
    const { revision: version, ...args } = params.arguments ?? {};
    // The local transport owns the form. The editor only receives a plain state read.
    const stateArgs = params.name === "get_editor_state" ? stateInput.safeParse(args) : undefined;
    const parsed = localCall.safeParse({
      name: params.name,
      arguments: stateArgs ? {} : args,
    });
    if (!parsed.success || (stateArgs && (!stateArgs.success || version !== undefined))) {
      throw new McpError(ErrorCode.InvalidParams, "Invalid editor tool or arguments");
    }
    try {
      const modern = params._meta?.["io.modelcontextprotocol/protocolVersion"] !== undefined;
      const retry = params.requestState !== undefined || params.inputResponses !== undefined;
      const needsPath = parsed.data.name === "export_video" && !parsed.data.arguments.path;
      const key =
        params.name === "open_render_limits"
          ? "limits"
          : params.name === "review_cuts" || params.name === "control_cut_review"
            ? "cuts"
            : stateArgs?.data?.prepareVideo
              ? "format"
              : "destination";
      const { supported: supportsForm, answer: submitted } = negotiate(
        params,
        server.getClientCapabilities()?.elicitation,
        modern,
        key,
      );
      const formRequest = {
        submitted,
        call: parsed.data,
        version,
        client,
        server,
        modern,
        supportsForm,
        params,
        retry,
        dispatch,
        options: { signal, relatedRequestId: requestId },
      };
      if (parsed.data.name === "open_render_limits") {
        return await offerRenderLimits(formRequest);
      }
      if (
        parsed.data.name === "review_cuts" ||
        (parsed.data.name === "control_cut_review" && parsed.data.arguments.action === "apply")
      ) {
        return await reviewBatch(formRequest);
      }
      if (stateArgs?.data?.prepareVideo) {
        return await prepareVideo({
          submitted,
          choices: stateArgs.data.prepareVideo,
          read: () => dispatch(parsed.data, undefined, signal),
          client,
          server,
          modern,
          supportsForm,
          retry,
          params,
          options: { signal, relatedRequestId: requestId },
        });
      }
      if (retry) {
        if (!client.answer(modern, params.requestState, version, parsed.data)) {
          throw new EditorError(
            "Invalid or expired destination prompt. Read the current editor state again.",
          );
        }
      } else if (needsPath && modern && supportsForm) {
        const requestState = client.prompt(version, parsed.data);
        if (!requestState) {
          throw new EditorError("Read the current editor state first.");
        }
        return inputRequired("destination", destinationForm, requestState);
      } else if (params.name !== "get_editor_state" && !client.command(version)) {
        throw new EditorError("Read the current editor state first.");
      }
      if (needsPath) {
        let answer;
        if (retry) {
          answer = submitted;
        } else if (!modern && supportsForm) {
          answer = await server.elicitInput(destinationForm, {
            signal,
            relatedRequestId: requestId,
          });
        }
        if (retry || answer !== undefined) {
          const response = destinationAnswer.safeParse(answer);
          if (!response.success) {
            throw new EditorError(
              "Supply an absolute or ~/ folder or MP4 path. Read the editor state and retry.",
            );
          }
          if (response.data.action !== "accept") {
            return toolResult({ status: "cancelled" });
          }
          parsed.data.arguments.path = response.data.content.path;
        }
      }
      const call =
        parsed.data.name === "propose_skill"
          ? await replayCall(list, parsed.data.arguments)
          : parsed.data;
      const result = await dispatch(call, version, signal);
      if (params.name === "get_editor_state") {
        client.read(result.revision);
      }
      return toolResult(result);
    } catch (error) {
      return {
        isError: true,
        ...(error instanceof TranscriptAccessError
          ? { structuredContent: { code: "transcript_access_required", message: error.message } }
          : null),
        content: [
          {
            type: "text",
            text:
              error instanceof EditorError || error instanceof WebError
                ? error.message
                : "Editor unavailable. Read the current editor state and retry.",
          },
        ],
      };
    }
  });
  // Override the SDK's 10 MiB receive default for an 8 MiB base64 payload.
  const transport = new EditorTransport(socket, {
    maxBufferSize: 4 * Math.ceil(imageLimit / 3) + 65_536,
  });
  updates?.connect(server, transport, socket);
  server.onerror = () => socket.destroy();
  socket.once("close", () => {
    client.close();
    void server.close();
  });
  void server.connect(transport).catch(() => socket.destroy());
}

export async function listenEditor(dispatch, home, list = async () => [], updates, options = {}) {
  const clients = new Set();
  const accept = (socket) => {
    clients.add(socket);
    socket.on("error", () => socket.destroy());
    socket.once("close", () => clients.delete(socket));
    serve(socket, dispatch, list, updates);
  };
  const disconnect = () => {
    for (const client of clients) {
      client.destroy();
    }
  };
  if (process.platform === "win32") {
    const { adapter } = adapterTarget({ development: true, ...options });
    return listenWindows(adapter, accept, () => {
      disconnect();
      options.stopped?.();
    });
  }
  const file = await socketPath(home, true);
  // Never unlink a live editor's socket or replace an unrelated file.
  let old;
  try {
    old = await fs.lstat(file);
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw error;
    }
  }
  if (old) {
    if (!old.isSocket() || old.uid !== process.getuid()) {
      throw Error("Unsafe MCP socket.");
    }
    let previous;
    try {
      previous = await connectSocket(file);
    } catch (error) {
      if (error.code !== "ECONNREFUSED") {
        throw error;
      }
    }
    if (previous) {
      previous.destroy();
      throw Error("Another Clawcut editor owns the MCP socket.");
    }
    await fs.unlink(file);
  }
  const listener = createServer({ allowHalfOpen: true }, accept);
  listener.maxConnections = 4;
  listener.listen(file);
  await once(listener, "listening");
  const close = () => {
    if (!listener.listening) {
      return;
    }
    disconnect();
    listener.close();
  };
  try {
    await fs.chmod(file, 0o600);
  } catch (error) {
    close();
    throw error;
  }
  return close;
}
