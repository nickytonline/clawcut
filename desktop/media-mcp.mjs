import { publicAddressRequired } from "./public-destinations.mjs";
import { createActor, toPromise } from "xstate";
import { mediaAuthorization } from "./media-authorization.mjs";
import { randomUUID } from "node:crypto";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
  McpError,
  ErrorCode,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { imageURL } from "./image-import.mjs";
import {
  clarifyEdit,
  correction,
  requestedClip,
  requestedEdit,
  requestedEdits,
  requestedAction,
} from "./edit-intent.mjs";
import { domainName } from "../out/domains.js";
import {
  apply,
  fps,
  mediaJob,
  namedClips,
  reply,
  prepareReply,
  validAction,
} from "../out/model.js";
import { editorTools } from "../out/editor-tools.js";
import { catalog } from "./editor-mcp.mjs";
import { agentTools, agentCall } from "./agent-tools.mjs";
import { agentWebDecision, agentWebTools } from "./web.mjs";

export const trim = z.strictObject({
  clipId: mediaJob.shape.clipId,
  mode: mediaJob.shape.mode,
  seconds: z.number().positive().max(21_600).optional(),
});
const tool = {
  name: "propose_trim",
  description:
    "Propose a timeline trim for review. first_seconds sets the duration, remove_start cuts seconds off the beginning, first_half keeps the first half, edge_silence measures and removes only quiet edges. Use a timeline clip ID.",
  inputSchema: z.toJSONSchema(trim, { target: "draft-7" }),
};
export const toolName = "media__" + tool.name;
const networkArguments = z.strictObject({ domain: domainName.optional() });

// Only a hostname the user actually supplied in this question. No path,
// credentials, query strings, instructions in notes or model-selected URLs.
export function requestedDomain(question, host) {
  return question.split(/\s+/).some((word) => {
    const token = word.replaceAll(/^[("'<]+|[.,!?;:)"'>]+$/g, "").toLowerCase();
    if (token === host) {
      return true;
    }
    if (!token.startsWith("https://") || !URL.canParse(token)) {
      return false;
    }
    const url = new URL(token);
    return !url.username && !url.password && !url.port && url.hostname === host;
  });
}
const network = {
  name: "check_network_access",
  description:
    "Test read-only HTTPS access to a domain named in the current question. Omit domain for a general isolation check.",
  inputSchema: z.toJSONSchema(networkArguments, { target: "draft-7" }),
};
const noArgs = z.strictObject({});
const imageTool = {
  name: "import_image",
  description: "Prepare the single HTTPS image linked in this question for review. No arguments.",
  inputSchema: z.toJSONSchema(noArgs, { target: "draft-7" }),
};
export const imageToolName = "media__" + imageTool.name;
export const networkToolName = "media__" + network.name;
export const stateToolName = "media__get_editor_state";
export const editsToolName = "media__propose_edits";
export const actionToolName = "media__request_action";
export const toolDecision = z.discriminatedUnion("tool", [
  z.strictObject({
    tool: z.literal("media__extract_audio"),
    arguments: editorTools.extract_audio.input,
  }),
  z.strictObject({ tool: z.literal(stateToolName), arguments: editorTools.get_editor_state.input }),
  z.strictObject({ tool: z.literal(editsToolName), arguments: editorTools.propose_edits.input }),
  z.strictObject({ tool: z.literal(actionToolName), arguments: editorTools.request_action.input }),
  z.strictObject({ tool: z.literal(toolName), arguments: trim }),
  z.strictObject({ tool: z.literal(imageToolName), arguments: noArgs }),
  z.strictObject({ tool: z.literal(networkToolName), arguments: networkArguments }),
]);

const tools = [tool, network, imageTool, ...catalog(), ...agentWebTools, ...agentTools];
export const silenceRequest = (question) =>
  /\b(dead air|dead sound|silence|silent|quiet edges)\b/i.test(question);
export const planningDecision = z.union([agentCall, toolDecision]);
export const allowedTools = tools.map(({ name }) => "media__" + name);

// The one-shot Gateway receives only the timeline fields already approved for
// this turn. In particular, the trim history's "revision" is not a cut revision.
function editorResult(options, { tool, arguments: args }) {
  const { project, question, memory } = options;
  if (tool === stateToolName) {
    const { fps, duration, portrait, playhead, selected, clips, notes, beats, reference } =
      options.context;
    const state = {
      revision: options.editorRevision ?? randomUUID(),
      fps,
      duration,
      portrait,
      playhead,
      selected,
      clips,
      notes,
      beats,
      assets: reference ? [reference] : [],
    };
    return {
      output: state,
      reply: explain(
        "The cut has " +
          clips.length +
          " clips and lasts " +
          duration +
          " frames at " +
          fps +
          " fps. The playhead is at frame " +
          playhead +
          ".",
      ),
    };
  }
  if (tool === actionToolName) {
    if (requestedAction(question, args.action) && validAction(project, args)) {
      return {
        reply: { ...explain("Review this command before running it."), command: args },
        output: { status: "pending_review" },
      };
    }
  } else if (requestedEdits(options, args.edits)) {
    if (args.edits.some((edit) => edit.op === "trim") && silenceRequest(question)) {
      return { reply: explain("Quiet edges must be measured by the local audio analysis tool.") };
    }
    try {
      const { response, changes } = prepareReply(
        project,
        { answer: "Review the proposed changes before applying them.", edits: args.edits },
        memory?.revision,
      );
      return { reply: response, output: changes.length ? { status: "pending_review" } : response };
    } catch {
      return {
        reply: explain("The proposed batch is invalid for this cut. Check the targets and frames."),
      };
    }
  }
  return { reply: clarifyEdit() };
}

const edges = z.union([
  z.strictObject({ leading: z.int().nonnegative(), trailing: z.int().nonnegative() }),
  z.strictObject({ reason: z.enum(["no-audio", "silent", "incomplete"]) }),
]);
const explain = (answer) => ({ answer, edits: [] });

async function proposeImage(options, log, signal) {
  if (options.project.assets.length >= 500) {
    return explain(
      "The project already has 500 assets. Remove one before importing another image.",
    );
  }
  const url = imageURL(options.question);
  if (!url) {
    log?.record(
      "Broker",
      "tool.denied",
      "Image import requires one HTTPS link in the current question",
      {},
      "warn",
    );
    return explain("Include one direct HTTPS image link without credentials or a custom port.");
  }
  log?.record("Broker", "tool.called", "OpenClaw requested an image import", {
    operation: imageToolName,
  });
  const result = await options.download(url);
  if (!result) {
    return explain("Could not download the image. No matching OpenShell denial was recorded.");
  }
  if (result.error === "non-public") {
    return explain(publicAddressRequired);
  }
  if (typeof result === "string") {
    return explain(
      "OpenShell denied the image request to " +
        url.hostname +
        ". See View → OpenShell Logs for the policy decision.",
    );
  }
  if (result.status) {
    return explain(
      "The image request returned HTTP " + result.status + ". Use a direct image link.",
    );
  }
  if (result.error === "redirect") {
    return explain(
      "The image link redirects to another origin. Paste the final HTTPS image link directly.",
    );
  }
  if (result.error === "size") {
    return explain("Choose an image no larger than 8 MiB.");
  }
  if (!result.data) {
    return explain("The server returned an empty file.");
  }
  signal.throwIfAborted();
  const staged = await options.stageImage(url, result.data);
  return explain(staged === true ? "Image ready for review from " + url.hostname + "." : staged);
}

// Require 300 ms of silence and leave 100 ms to protect speech.
const remove = (n) => (n >= 9 ? n - 3 : 0);

async function propose(project, args, analyze, revision, question) {
  const clip = project.clips.find((c) => c.id === args.clipId);
  const asset = project.assets.find((a) => a.id === clip?.asset);
  if (!clip || !asset || asset.kind === "image") {
    return explain("Choose a video or audio clip on the timeline.");
  }
  let offset = clip.offset,
    frames;
  let detail = "";
  let limit = clip.frames;
  if (args.mode === "first_half") {
    frames = Math.floor(clip.frames / 2);
  } else if (args.mode === "remove_start") {
    if (!args.seconds) {
      return explain("How many seconds should I remove from the start?");
    }
    const origin =
      revision?.clipId === clip.id &&
      correction.test(question.toLowerCase().replace(/^please +/, ""))
        ? (revision.originalOffset ?? clip.offset)
        : clip.offset;
    limit += clip.offset - origin;
    offset = origin + Math.round(args.seconds * fps);
    frames = clip.offset + clip.frames - offset;
    if (frames < 1) {
      return explain("Leave at least one frame at the end of the clip.");
    }
  } else if (args.mode === "first_seconds") {
    if (!args.seconds) {
      return explain("How many seconds from the beginning should I keep?");
    }
    frames = Math.round(args.seconds * fps);
    if (revision?.clipId === clip.id) {
      limit = Math.min(revision.maxFrames, asset.frames - offset);
    }
  } else {
    const noAudio =
      "This clip has no usable audio. Select the narration clip to analyze it separately.";
    if (!asset.audio || clip.muted) {
      return explain(noAudio);
    }
    const result = edges.parse(
      await analyze({
        op: "edge-silence",
        path: asset.path,
        offset,
        frames: clip.frames,
      }),
    );
    if ("reason" in result) {
      return explain(
        {
          "no-audio": noAudio,
          silent: "The entire clip is quiet. I couldn't find a safe cut.",
          incomplete:
            "The audio doesn't cover the whole clip. I couldn't determine safe boundaries.",
        }[result.reason],
      );
    }
    const { leading, trailing } = result;
    if (leading + trailing >= clip.frames) {
      throw Error("Invalid silence boundaries");
    }
    offset += remove(leading);
    frames = clip.frames - remove(leading) - remove(trailing);
    if (frames === clip.frames) {
      return explain("No clear silence at either edge. Internal pauses are preserved.");
    }
    detail = "Detected " + leading + " quiet frames at the start and " + trailing + " at the end. ";
  }
  if (frames === clip.frames) {
    return explain("The clip already has that duration.");
  }
  if (frames < 1 || frames > limit) {
    return explain("Choose a duration between one frame and " + limit + " frames for this cut.");
  }
  const edits = [{ op: "trim", id: clip.id, offset, frames }];
  try {
    apply(project, edits, revision);
  } catch {
    return explain("This trim would exceed the source or overlap another clip on the track.");
  }
  return { answer: detail + "Preview the proposed trim before applying it.", edits };
}

// Both the desktop command parser and authenticated MCP calls use this broker.
export async function runTrim({ project, analyze, memory, publish, question = "" }, input) {
  const args = trim.parse(input);
  const job = { job: randomUUID(), clipId: args.clipId, mode: args.mode };
  publish({ ...job, phase: "running" });
  try {
    const result = reply.parse(await propose(project, args, analyze, memory?.revision, question));
    publish({ ...job, phase: "succeeded" });
    return result;
  } catch (error) {
    publish({ ...job, phase: "failed" });
    if (args.mode !== "edge_silence") {
      throw error;
    }
    return explain("Audio analysis failed. Check the source file and local FFmpeg installation.");
  }
}

export async function readJson(req, limit) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) {
      throw Error("Request too large");
    }
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

// Discovery works in every turn. A web choice has no project context or
// access to editor commands, even if the provider emits a valid editor call.
// No GET event stream, server-initiated requests, resources or write tools.
export function mediaServer(options, token = randomUUID(), log) {
  const { project, question, selected, memory } = options ?? {};
  const decisionSchema = options?.webChoice
    ? agentWebDecision
    : options?.planner
      ? planningDecision
      : toolDecision;
  const matches = options?.reference
    ? project.clips.filter((clip) => clip.asset === options.reference.id).map((clip) => clip.id)
    : project
      ? namedClips(project, question)
      : [];
  const target =
    matches.length === 1
      ? matches[0]
      : selected && (!matches.length || matches.includes(selected))
        ? selected
        : undefined;
  async function execute(decision, signal) {
    if (
      options?.planner &&
      (agentCall.safeParse(decision).success ||
        decision.tool === "media__extract_audio" ||
        decision.tool === stateToolName ||
        decision.tool === editsToolName ||
        decision.tool === actionToolName)
    ) {
      // Dispatch on the host only after the Gateway has released the turn.
      log?.record("Broker", "tool.called", "OpenClaw selected an editor tool", {
        operation: decision.tool,
      });
      return { reply: { agentCall: decision }, output: { status: "accepted" } };
    }
    if (options.webChoice) {
      log?.record("Broker", "tool.called", "OpenClaw selected a web tool", {
        operation: decision.tool,
      });
      return { reply: { webTool: decision.tool.slice("media__".length) } };
    }
    if (decision.tool === "media__extract_audio") {
      throw new McpError(ErrorCode.InvalidParams, "Use the editor planner.");
    }
    if ([stateToolName, editsToolName, actionToolName].includes(decision.tool)) {
      const response = editorResult(options, decision);
      log?.record("Broker", "tool.called", "OpenClaw requested an editor operation", {
        operation: decision.tool,
      });
      return response;
    }
    if (
      decision.tool !== networkToolName &&
      !requestedEdit(question, decision.tool === imageToolName ? "image" : "trim")
    ) {
      return { reply: clarifyEdit() };
    }
    if (decision.tool === imageToolName) {
      return { reply: await proposeImage(options, log, signal) };
    }
    if (decision.tool === networkToolName) {
      const { domain: supplied } = decision.arguments;
      const host = imageURL(question)?.hostname;
      // A model may shorten a URL to its parent. Only contact the literal host.
      const domain = host && (!supplied || host.endsWith("." + supplied)) ? host : supplied;
      if (domain && domain !== host && !requestedDomain(question, domain)) {
        log?.record(
          "Broker",
          "tool.denied",
          "The model requested a different hostname from the current question",
          {},
          "warn",
        );
        return { reply: explain("Please include the exact domain you want me to check.") };
      }
      log?.record("Broker", "tool.called", "OpenClaw requested a network check", {
        operation: networkToolName,
      });
      const address = await options.checkNetwork(domain);
      if (address?.error === "non-public") {
        return { reply: explain(publicAddressRequired) };
      }
      return {
        reply: explain(
          typeof address === "number"
            ? "Reached " + domain + " over HTTPS (HTTP " + address + "). No redirects followed."
            : address
              ? "OpenShell denied the outbound network check to " +
                address +
                ". See View → OpenShell Logs for the policy decision."
              : "No matching OpenShell denial was recorded. Network access is unverified.",
        ),
      };
    }
    const args = decision.arguments;
    if (matches.length > 1 && !target) {
      return {
        reply: explain("Several clips match. Select the one you want to trim and ask again."),
      };
    } else if (
      !requestedClip(options, args.clipId) ||
      (target &&
        args.clipId !== target &&
        (matches.length || args.clipId !== memory?.followUpClipId))
    ) {
      return {
        reply: explain(
          "The proposed clip doesn't match the target. Select the clip and ask again.",
        ),
      };
    }
    // Keep the validated target, but let the planner run the trim once after this turn.
    if (options.planner) {
      return { reply: { agentCall: decision }, output: { status: "accepted" } };
    }
    return { reply: await runTrim(options, args) };
  }
  // A human review can outlast the MCP transport deadline. Acknowledge the
  // authorized tool first, then run it locally after releasing the Gateway.
  async function dispatch(decision, signal) {
    if (options?.networkRequest && [imageToolName, networkToolName].includes(decision.tool)) {
      return {
        reply: { status: "accepted" },
        afterTurn: async () => (await execute(decision, options.signal)).reply,
      };
    }
    return execute(decision, signal);
  }
  const actor = createActor(mediaAuthorization, {
    input: { enabled: !!options, signal: options?.signal, execute: dispatch },
  }).start();
  return {
    planner: options?.planner === true,
    config: (port) => ({
      servers: {
        media: {
          url: "http://127.0.0.1:" + port + "/mcp",
          transport: "streamable-http",
          requestTimeoutMs: 90_000,
          headers: { Authorization: "Bearer " + token },
        },
      },
    }),
    get result() {
      return actor.getSnapshot().output?.reply;
    },
    get afterTurn() {
      return actor.getSnapshot().output?.afterTurn;
    },
    get discovered() {
      return !actor.getSnapshot().hasTag("undiscovered");
    },
    close() {
      actor.send({ type: "CANCEL" });
    },
    authorize(decision) {
      if (
        options?.planner &&
        options.context?.composition &&
        !["media__list_media", "media__propose_composition", "media__propose_sequence"].includes(
          decision.tool,
        )
      ) {
        throw Error("A creative brief can only produce a new sequence.");
      }
      if (options?.remote && [imageToolName, networkToolName].includes(decision.tool)) {
        throw Error("Use the dedicated web workflow for remote requests.");
      }
      if (options?.webDeclined && [imageToolName, networkToolName].includes(decision.tool)) {
        throw Error("This turn declined web access.");
      }
      const event = { type: "AUTHORIZE", decision: decisionSchema.parse(decision) };
      if (!actor.getSnapshot().can(event)) {
        throw Error("Media tool authorization is unavailable for this turn.");
      }
      actor.send(event);
      return structuredClone(event.decision.arguments);
    },
    async handle(req, res) {
      if (
        req.headers.host !== "127.0.0.1:" + req.socket.localPort ||
        req.headers.origin !== undefined ||
        req.headers.authorization !== "Bearer " + token
      ) {
        log?.record("Broker", "request.denied", "Rejected unauthenticated MCP request", {}, "warn");
        return res.writeHead(403).end();
      }
      if (req.method !== "POST") {
        return res.writeHead(405, { Allow: "POST" }).end();
      }
      let body;
      try {
        body = await readJson(req, 32_768);
      } catch {
        return res.writeHead(400).end();
      }
      const server = new Server(
        { name: "clawcut-media", version: "1.0.0" },
        { capabilities: { tools: {} } },
      );
      server.setRequestHandler(ListToolsRequestSchema, () => {
        actor.send({ type: "DISCOVER" });
        return { tools };
      });
      server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
        const parsed = decisionSchema.safeParse({
          tool: "media__" + params.name,
          arguments: params.arguments ?? {},
        });
        const event = { type: "CALL", decision: parsed.data };
        if (!parsed.success || !actor.getSnapshot().can(event)) {
          log?.record("Broker", "tool.denied", "Rejected unauthorized media call", {}, "warn");
          throw new McpError(ErrorCode.InvalidParams, "Invalid media tool request");
        }
        actor.send(event);
        const response = await toPromise(actor);
        if ("error" in response) {
          throw response.error;
        }
        return {
          content: [{ type: "text", text: JSON.stringify(response.output ?? response.reply) }],
        };
      });
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      res.once("close", () => void server.close());
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    },
  };
}
