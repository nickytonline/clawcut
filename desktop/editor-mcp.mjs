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
  openProject,
  createProject,
  editorCall,
  editorTools,
  proposeClipEdit,
  proposeComposition,
} from "../out/editor-tools.js";
import { programGuide } from "./composition.mjs";
import { compile, projectSchema } from "../out/model.js";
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
            " Prefer propose_composition for new footage using Media IDs and propose_clip_edit for existing clips. Clawcut runs both in offline OpenShell."
          : local
            ? (name === "extract_audio"
                ? description
                : name === "propose_edits"
                  ? "Submit up to 10 undoable edits in order. Card titles use start or end and integer frames. Split at an absolute frame. Place uses an existing asset. Use holdOpening with a video clip id and frames N (1–30) to show clip-relative frame N from the start without shifting audio or duration. Zero clears the hold."
                  : "Dispatch a UI command. Only seek takes a frame and only select takes a clipId. Save updates the open project. Check unsaved in get_editor_state after dispatch. Import and export use native pickers. To upload bytes without a picker, use import_media or import_image.") +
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
  project: projectSchema,
  at: z.int().nonnegative(),
  selected: z
    .string()
    .regex(/^[a-zA-Z0-9_-]{1,64}$/)
    .optional(),
});
export function publicState(value) {
  const { revision: version, project, at, selected, direct, unsaved, theme } = state.parse(value);
  const plan = compile(project);
  return {
    revision: version,
    name: project.name,
    direct,
    unsaved,
    theme,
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
  const bridge = {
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
      let reviewingUpload = false;
      const gate = Promise.withResolvers();
      const cancel = () => gate.reject(new EditorError("The editor request expired."));
      const opening = call.name === "open_project" || call.name === "create_project";
      const timeout = setTimeout(
        cancel,
        call.name === "extract_audio"
          ? 7_200_000
          : call.name === "allow_domain" || opening
            ? 30_000
            : 5000,
      );
      pending.set(request, { session, gate, opening });
      signal?.addEventListener("abort", cancel, { once: true });
      try {
        signal?.throwIfAborted();
        send({ session: session.id, request, revision: version, call });
        const response = await gate.promise;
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
        if (!reviewingUpload) {
          clearUpload(session, request);
        }
        clearTimeout(timeout);
        signal?.removeEventListener("abort", cancel);
        pending.delete(request);
      }
    },
    reply(session, request, value) {
      const entry = pending.get(request);
      if (
        entry &&
        active() === session &&
        (entry.session === session || (entry.opening && value?.status === "opened"))
      ) {
        entry.gate.resolve(value);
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
      return super.send({ ...message, result: { ...message.result, resultType: "complete" } });
    }
    return super.send(message);
  }
}

function serve(socket, dispatch, list) {
  const server = new Server(identity, { capabilities, instructions });
  registerSkills(server, list);
  let seen;
  server.setRequestHandler(ListToolsRequestSchema, () => ({ ...complete, tools: catalog(true) }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => {
    const { revision: version, ...args } = params.arguments ?? {};
    const parsed = localCall.safeParse({ name: params.name, arguments: args });
    if (!parsed.success || (params.name === "get_editor_state" && version !== undefined)) {
      throw new McpError(ErrorCode.InvalidParams, "Invalid editor tool or arguments");
    }
    try {
      if (params.name !== "get_editor_state") {
        if (!seen || version !== seen) {
          throw new EditorError("Read the current editor state first.");
        }
        seen = undefined;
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
