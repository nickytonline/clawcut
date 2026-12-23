import { createActor, toPromise } from "xstate";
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
  proposeComposition,
} from "../out/editor-tools.js";
import { programGuide } from "./composition.mjs";
import {
  captionSources,
  defaultCaptionSource,
  compile,
  projectSchema,
  reportSchema,
  exportResolution,
  sidecarFormat,
} from "../out/model.js";
import { imageData, imageLimit } from "./image-import.mjs";
import { preparedImage, preparedMedia } from "./editor-uploads.mjs";
import { webCalls, webTools, WebError } from "./web.mjs";
import { connectSocket, socketPath } from "./mcp-socket.mjs";

const revision = z.uuid();
const instructions = `Prefer Clawcut tools for project work. Read get_editor_state before each edit or command. Use propose_edits for ordinary timeline edits. For new visuals, animation, narration or music, send a program to propose_composition. For custom changes to a timeline clip use propose_clip_edit. Let Clawcut run creative code in offline OpenShell by default. Import original source assets first, then reference their IDs. External rendering and imports remain available when requested or needed. Explain any limitation before switching execution outside Clawcut. A pending_review response means wait for the person in Clawcut.`;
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
const localCall = z.discriminatedUnion("name", [
  editorCall,
  proposeClipEdit,
  proposeComposition,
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
    const schema = local && name !== "get_editor_state" ? input.safeExtend({ revision }) : input;
    return {
      name,
      description:
        local && name === "get_editor_state"
          ? description +
            " Includes export defaults and available caption sources. Use export_video to render. Prefer propose_composition for new footage using Media IDs and propose_clip_edit for existing clips. Clawcut runs both in offline OpenShell."
          : local
            ? (name === "extract_audio"
                ? description
                : name === "propose_edits"
                  ? "Submit up to 10 undoable edits in order. Card titles use start or end and integer frames. Split at an absolute frame. Place uses an existing asset. Use holdOpening with a video clip id and frames N (1–30) to show clip-relative frame N from the start without shifting audio or duration. Zero clears the hold."
                  : "Dispatch a UI command. Only seek takes a frame and only select takes a clipId. Save updates the open project. Check unsaved in get_editor_state after dispatch. Import and export open desktop dialogs. Use export_video for a destination and export options. To upload bytes without a picker, use import_media or import_image.") +
              " Read the current revision first. Runs immediately when direct is true, otherwise awaits human review." +
              (name === "propose_edits"
                ? " Changing an existing title card’s duration always returns pending_review with a sync warning."
                : "")
            : description,
      inputSchema: z.toJSONSchema(schema, { target: "draft-7" }),
      annotations: { readOnlyHint: name === "get_editor_state", openWorldHint: false },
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
        annotations: { readOnlyHint: false, openWorldHint: false },
      },
      {
        name: "propose_clip_edit",
        description:
          "Propose a one-off edit on one timeline image or video (max 300 frames). Read the current revision. Provide a plain-language description and offline Python defining edit(image, i). Return a same-size RGB Pillow image for each zero-based frame i. Globals: Image, np, cv2, math, width, height, fps=30, frames. Canvas 1280x720 or 720x1280. No file, network, shell or audio access. Ask for location if unclear. The person previews and accepts in Clawcut even in direct mode. Returns pending_review. No media or script output is returned.",
        inputSchema: z.toJSONSchema(proposeClipEdit.shape.arguments.extend({ revision }), {
          target: "draft-7",
        }),
        annotations: { readOnlyHint: false, openWorldHint: false },
      },
      {
        name: "propose_composition",
        description:
          "Preferred workflow for creating footage, animation and sound in Clawcut. Read the revision first. Canvas 1280x720 or portrait 720x1280. Each scene may reference one image or video assetId from get_editor_state. For video, offset is the optional zero-based source frame (default 0). The range must fit. Inside frame(t), source is the fitted still or current video frame. Original sound is excluded. Use source.copy() before drawing. " +
          programGuide +
          " Returns pending_review. Even in direct mode, the person chooses whether to render offline in OpenShell, then append or replace the cut.",
        inputSchema: z.toJSONSchema(proposeComposition.shape.arguments.extend({ revision }), {
          target: "draft-7",
        }),
        annotations: { readOnlyHint: false, openWorldHint: false },
      },
      {
        name: "import_image",
        description:
          "Add one still PNG, JPEG or WebP to Media. Supply a display name and canonical base64 data (8 MiB decoded, 16 megapixels). No paths or URLs. Read the revision first. Returns assetId and name if applied, otherwise pending_review.",
        inputSchema: z.toJSONSchema(imageInput.extend({ revision }), { target: "draft-7" }),
        annotations: { readOnlyHint: false, openWorldHint: false },
      },
      {
        name: "import_media",
        description:
          "Add a video or audio file to Media without a picker. Supply the original filename including extension and canonical base64 data (8 MiB decoded, five minutes, 16 megapixels). Supports MP4, M4V, MOV, M4A, WebM, MKV, WAV, MP3, AAC, FLAC, OGG and AVI. No paths or URLs. Read the revision first. Returns assetId and name if applied, otherwise pending_review.",
        inputSchema: z.toJSONSchema(mediaInput.extend({ revision }), { target: "draft-7" }),
        annotations: { readOnlyHint: false, openWorldHint: false },
      },
      {
        name: "export_video",
        description:
          "Export the current cut including unsaved edits. Read get_editor_state for revision, exportDefaults and captionSources. Pass path as an existing absolute or ~/ folder (uses the project name) or a full .mp4 path. Omit path to ask for it via MCP or the native Save dialog. Defaults to MP4 only at the saved resolution (initially 4K). Override resolution with 1080p, 1440p or 4K. formats accepts any subset of [srt, vtt, txt] or all three. source selects local Whisper (audio) or imported transcript (markers). Defaults to audio when available. Set rememberResolution only to explicitly change the device default after success. Review returns pending_review. Direct access waits for exported or cancelled. Replacement and upscaling still require confirmation in Clawcut.",
        inputSchema: z.toJSONSchema(videoExport.shape.arguments.safeExtend({ revision }), {
          target: "draft-7",
          io: "input",
        }),
        annotations: { readOnlyHint: false, openWorldHint: false, destructiveHint: true },
      },
      {
        name: "set_theme",
        description:
          "Set Clawcut’s appearance for all projects on this device. Use system to follow the OS. Read theme and revision from get_editor_state first. Applies immediately with direct access, otherwise awaits review. Leaves the video unchanged.",
        inputSchema: z.toJSONSchema(setTheme.shape.arguments.extend({ revision }), {
          target: "draft-7",
        }),
        annotations: { readOnlyHint: false, openWorldHint: false, idempotentHint: true },
      },
      {
        name: "clear_annotations",
        description:
          "Remove all notes and markers from the current cut in one undoable edit. Read the revision first. Leaves clips and Media unchanged.",
        inputSchema: z.toJSONSchema(clearAnnotations.shape.arguments.extend({ revision }), {
          target: "draft-7",
        }),
        annotations: { readOnlyHint: false, openWorldHint: false, destructiveHint: true },
      },
      {
        name: "open_project",
        description:
          "Open a saved project by absolute or ~/ folder path without dialogs in any access mode. Requires a fresh revision and a saved, idle editor. After opened, read the new editor state.",
        inputSchema: z.toJSONSchema(openProject.shape.arguments.extend({ revision }), {
          target: "draft-7",
        }),
        annotations: { readOnlyHint: false, openWorldHint: false, destructiveHint: false },
      },
      {
        name: "create_project",
        description:
          "Create and open an empty project without dialogs in any access mode. Supply an absolute or ~/ folder path with an existing parent. The folder must be new or empty. Its name becomes the project name. Requires a fresh revision and a saved, idle editor. After opened, read the new editor state.",
        inputSchema: z.toJSONSchema(createProject.shape.arguments.extend({ revision }), {
          target: "draft-7",
        }),
        annotations: { readOnlyHint: false, openWorldHint: false, destructiveHint: false },
      },
      {
        name: "allow_domain",
        description:
          "Add a read-only HTTPS host to the current project's OpenShell policy. Supply host without protocol, path, wildcard or port. Set includeSubdomains to true only for recursive access. Read the revision first. Applying a change restarts the project agent. Revoke access in Project Settings.",
        inputSchema: z.toJSONSchema(allowDomain.shape.arguments.safeExtend({ revision }), {
          target: "draft-7",
          io: "input",
        }),
        annotations: { readOnlyHint: false, openWorldHint: true, idempotentHint: true },
      },
      ...webTools(revision),
    );
  }
  return tools;
}

const state = z.strictObject({
  revision,
  direct: z.boolean(),
  unsaved: z.boolean(),
  theme: setTheme.shape.arguments.shape.theme,
  preferredResolution: exportResolution,
  project: projectSchema,
  at: z.int().nonnegative(),
  selected: z
    .string()
    .regex(/^[a-zA-Z0-9_-]{1,64}$/)
    .optional(),
});
export function publicState(value) {
  const {
    revision: version,
    project,
    at,
    selected,
    direct,
    unsaved,
    theme,
    preferredResolution,
  } = state.parse(value);
  const plan = compile(project);
  const sources = captionSources(project, plan);
  return {
    revision: version,
    name: project.name,
    direct,
    unsaved,
    theme,
    exportDefaults: {
      resolution: preferredResolution,
      formats: [],
      source: defaultCaptionSource(sources),
      rememberResolution: false,
    },
    captionSources: sources,
    fps: plan.fps,
    duration: plan.duration,
    portrait: project.portrait,
    cardDefaults: project.cardDefaults,
    cards: project.cards,
    playhead: at,
    selected,
    assets: project.assets.map(
      ({ id, name, frames, kind, width, height, audio, audioStreams }) => ({
        id,
        name: name.split(/[\\/]/).at(-1),
        frames,
        kind,
        width,
        height,
        audio,
        audioStreams,
      }),
    ),
    clips: plan.clips.map(({ path: _path, ...clip }) => clip),
    notes: project.notes.map((note) => ({
      ...note,
      at: plan.clips.find((c) => c.id === note.clip)?.start ?? note.at,
    })),
    markers: project.markers,
  };
}

// Never forward exceptions from IPC, filesystem operations or schema validation.
class EditorError extends Error {}

// Only an explicit project switch can complete in a new renderer session.
export function editorBridge(active, send, inspect, web) {
  const pending = new Map();
  // One decode or review at a time across all local clients. Chat has a
  // different slot and cannot consume this request.
  let staged;
  function clearUpload(session, request) {
    if (staged && staged.session === session && (!request || request === staged.request)) {
      clearTimeout(staged.timer);
      staged.controller.abort();
      staged = undefined;
    }
  }
  // A renderer can redeem a broker-supplied destination once. A reviewed
  // request outlives its MCP response until approval, dismissal or expiry.
  let destination;
  function clearExport(session, request) {
    if (destination?.session === session && (!request || destination.request === request)) {
      clearTimeout(destination.timer);
      destination = undefined;
    }
  }
  const bridge = {
    retire(session, next, request) {
      clearUpload(session);
      clearExport(session);
      for (const actor of pending.values()) {
        actor.send({ type: "RETIRE", session, next, request });
      }
    },
    clearExport,
    takeExport(session, request, version) {
      if (
        !destination ||
        destination.session !== session ||
        active() !== session ||
        destination.request !== request ||
        destination.version !== version ||
        Date.now() >= destination.expires
      ) {
        throw Error("Export request expired. Request another export.");
      }
      const file = destination.path;
      clearExport(session, request);
      return file;
    },
    clearUpload,
    takeUpload(session, request, version) {
      if (
        !staged?.upload ||
        staged.session !== session ||
        active() !== session ||
        staged.request !== request ||
        staged.version !== version ||
        Date.now() >= staged.expires
      ) {
        throw Error("Media proposal expired.");
      }
      const { upload } = staged;
      clearUpload(session, request);
      return upload;
    },
    call: async (call, version, signal) => {
      const session = active();
      if (!session) {
        throw new EditorError("Open a project in Clawcut first.");
      }
      if (pending.size >= 8) {
        throw new EditorError("Editor busy. Try again.");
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
      if (fromWeb || call.name === "import_image" || call.name === "import_media") {
        if (staged) {
          throw new EditorError("Finish the current media import first.");
        }
        const controller = new AbortController();
        const slot = { session, request, version, controller };
        staged = slot;
        const stop = AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(fromWeb ? 45_000 : 15_000),
          ...(signal ? [signal] : []),
        ]);
        try {
          const { name, data, extension } = fromWeb
            ? await web(session, call, stop)
            : {
                ...call.arguments,
                extension:
                  call.name === "import_media"
                    ? call.arguments.name.split(".").at(-1).toLowerCase()
                    : undefined,
              };
          const meta = await inspect(session, data, stop, extension);
          stop.throwIfAborted();
          if (active() !== session || staged !== slot) {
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
          slot.upload = upload;
          slot.expires = Date.now() + 120_000;
          slot.timer = setTimeout(() => clearUpload(session, request), 120_000);
          call = {
            name: "review_upload",
            arguments: { name: upload.name, preview: upload.preview, expires: slot.expires },
          };
        } catch (error) {
          clearUpload(session, request);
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
        }
      }
      if (call.name === "export_video" && call.arguments.path) {
        if (destination) {
          throw new EditorError("Finish the current export review first.");
        }
        destination = {
          session,
          request,
          version,
          path: projectPath.parse(call.arguments.path),
          expires: Date.now() + 120_000,
          timer: setTimeout(() => clearExport(session, request), 120_000),
        };
      }
      let reviewingExport = false;
      let reviewingUpload = false;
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
        send({ session: session.id, request, revision: version, call });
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
        if (response?.error) {
          throw new EditorError(
            "Invalid target, conflicting edits or no change to review. Read the current editor state and retry.",
          );
        }
        if (call.name === "get_editor_state") {
          return publicState(response);
        }
        if (call.name === "export_video") {
          const result = z
            .union([
              z.strictObject({ status: z.enum(["pending_review", "cancelled"]) }),
              z.strictObject({
                status: z.literal("exported"),
                version: reportSchema.shape.version,
                resolution: exportResolution,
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
          reviewingExport = result.status === "pending_review";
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
        if (call.name === "propose_clip_edit" || call.name === "propose_composition") {
          return z.strictObject({ status: z.literal("pending_review") }).parse(response);
        }
        if (call.name === "allow_domain") {
          return z
            .strictObject({ status: z.enum(["pending_review", "applied", "already_allowed"]) })
            .parse(response);
        }
        if (call.name === "review_upload") {
          if (response?.status === "pending_review") {
            reviewingUpload = true;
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
        if (!reviewingExport) {
          clearExport(session, request);
        }
        if (!reviewingUpload) {
          clearUpload(session, request);
        }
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
  modern = new Set();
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
          this.modern.add(message.id);
        }
      }
      receive?.(message);
    };
    return super.start();
  }
  send(message) {
    if ("id" in message && this.modern.delete(message.id) && "result" in message) {
      if (message.result.resultType === "input_required") {
        // The legacy SDK adds a default content array to every tool result.
        const { inputRequests, requestState } = message.result;
        return super.send({
          ...message,
          result: { resultType: "input_required", inputRequests, requestState },
        });
      }
      return super.send({ ...message, result: { ...message.result, resultType: "complete" } });
    }
    return super.send(message);
  }
}

const destinationForm = {
  mode: "form",
  message: "Where should Clawcut save the exported video on this Mac?",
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

function serve(socket, dispatch, list) {
  const server = new Server(identity, { capabilities, instructions });
  registerSkills(server, list);
  let seen;
  let prompt;
  server.setRequestHandler(ListToolsRequestSchema, () => ({ ...complete, tools: catalog(true) }));
  server.setRequestHandler(toolRequest, async ({ params }, { signal, requestId }) => {
    const { revision: version, ...args } = params.arguments ?? {};
    const parsed = localCall.safeParse({ name: params.name, arguments: args });
    if (!parsed.success || (params.name === "get_editor_state" && version !== undefined)) {
      throw new McpError(ErrorCode.InvalidParams, "Invalid editor tool or arguments");
    }
    try {
      const modern = params._meta?.["io.modelcontextprotocol/protocolVersion"] !== undefined;
      const retry = params.requestState !== undefined || params.inputResponses !== undefined;
      if (retry) {
        if (
          !modern ||
          !prompt ||
          params.requestState !== prompt.id ||
          version !== prompt.version ||
          prompt.args !== JSON.stringify(parsed.data) ||
          Date.now() >= prompt.expires
        ) {
          throw new EditorError(
            "Invalid or expired destination prompt. Read the current editor state again.",
          );
        }
        prompt = undefined;
      } else if (params.name !== "get_editor_state") {
        if (!seen || version !== seen) {
          throw new EditorError("Read the current editor state first.");
        }
        seen = undefined;
      }
      if (parsed.data.name === "export_video" && !parsed.data.arguments.path) {
        const capability =
          params._meta?.["io.modelcontextprotocol/clientCapabilities"]?.elicitation;
        let answer;
        if (retry) {
          answer = params.inputResponses?.destination;
        } else if (
          modern &&
          capability &&
          typeof capability === "object" &&
          (capability.form || !Object.keys(capability).length)
        ) {
          prompt = {
            id: randomUUID(),
            version,
            args: JSON.stringify(parsed.data),
            expires: Date.now() + 300_000,
          };
          return {
            resultType: "input_required",
            requestState: prompt.id,
            inputRequests: {
              destination: { method: "elicitation/create", params: destinationForm },
            },
          };
        } else if (!modern && server.getClientCapabilities()?.elicitation?.form) {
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
            return { content: [{ type: "text", text: JSON.stringify({ status: "cancelled" }) }] };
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
        seen = result.revision;
      }
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    } catch (error) {
      return {
        isError: true,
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
  const transport = new EditorTransport(socket, socket, {
    maxBufferSize: 4 * Math.ceil(imageLimit / 3) + 65_536,
  });
  server.onerror = () => socket.destroy();
  socket.once("close", () => void server.close());
  void server.connect(transport).catch(() => socket.destroy());
}

export async function listenEditor(dispatch, home, list = async () => []) {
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
  const clients = new Set();
  const listener = createServer((socket) => {
    clients.add(socket);
    socket.on("error", () => socket.destroy());
    socket.once("close", () => clients.delete(socket));
    serve(socket, dispatch, list);
  });
  listener.maxConnections = 4;
  listener.listen(file);
  await once(listener, "listening");
  const close = () => {
    if (!listener.listening) {
      return;
    }
    for (const client of clients) {
      client.destroy();
    }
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
