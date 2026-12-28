import { createInterface } from "node:readline";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import fs from "node:fs/promises";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { spawn, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { editorBridge, listenEditor } from "./editor-mcp.mjs";
import { connectSocket, socketPath } from "./mcp-socket.mjs";
import { editorCall } from "../out/editor-tools.js";

import { rawClient, testClient, nodeClient, nativeAdapter } from "../tests/mcp-client.mjs";

const dispatch = () => ({});

it.skipIf(process.platform === "win32")(
  "restricts socket access and refuses to replace an active endpoint or unrelated file",
  async () => {
    const home = await fs.mkdtemp(path.join(tmpdir(), "mcp-"));
    let stop;
    try {
      stop = await listenEditor(dispatch, home);
      const file = await socketPath(home);
      const directory = path.dirname(file);
      for (const [entry, mode] of [
        [file, 0o600],
        [directory, 0o700],
      ]) {
        const stat = await fs.lstat(entry);
        expect(stat.mode & 0o777).toBe(mode);
        expect(stat.uid).toBe(process.getuid());
      }
      await expect(listenEditor(dispatch, home)).rejects.toThrow("Another Clawcut");
      (await connectSocket(file)).destroy();
      for (const [entry, unsafeMode, safeMode] of [
        [file, 0o666, 0o600],
        [directory, 0o755, 0o700],
      ]) {
        await fs.chmod(entry, unsafeMode);
        try {
          const rejected = spawnSync(nativeAdapter, [], {
            env: { HOME: home },
            timeout: 2000,
            encoding: "utf8",
          });
          expect(rejected.status).toBe(1);
          expect(rejected.stdout).toBe("");
          expect(rejected.stderr).toContain("private editor socket");
        } finally {
          await fs.chmod(entry, safeMode);
        }
      }
      if (process.getuid() !== 0) {
        // Exercise the kernel denial when directory traversal isn't granted.
        await fs.chmod(directory, 0o600);
        try {
          await expect(connectSocket(file)).rejects.toMatchObject({ code: "EACCES" });
        } finally {
          await fs.chmod(directory, 0o700);
        }
      }
      await stop();
      await expect(connectSocket(file)).rejects.toMatchObject({ code: "ENOENT" });
      const closed = spawnSync(testClient.command, testClient.args, {
        env: { HOME: home },
        encoding: "utf8",
      });
      expect(closed.status).toBe(1);
      expect(closed.stdout).toBe("");
      expect(closed.stderr).toContain("Open Clawcut");
      await fs.writeFile(file, "keep");
      await expect(listenEditor(dispatch, home)).rejects.toThrow("Unsafe");
      expect(await fs.readFile(file, "utf8")).toBe("keep");
      await fs.chmod(directory, 0o755);
      await expect(socketPath(home)).rejects.toThrow("owner-only");
      await fs.rename(directory, directory + "-moved");
      await fs.symlink(directory + "-moved", directory);
      await expect(socketPath(home)).rejects.toThrow("owner-only");
    } finally {
      stop?.();
      await fs.rm(home, { recursive: true, force: true });
    }
  },
);

it("drains a delayed response after stdio EOF and releases the client", async () => {
  const home = await fs.mkdtemp(path.join(tmpdir(), "mcp-eof-"));
  const stop = await listenEditor(async () => {
    await delay(100);
    return { revision: "after-eof" };
  }, home);
  const child = spawn(nativeAdapter, [], {
    env: { HOME: home },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const closed = once(child, "close");
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  try {
    child.stdin.end(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "get_editor_state", arguments: {} },
      }) + "\n",
    );
    const reply = JSON.parse((await lines.next()).value);
    expect(JSON.parse(reply.result.content[0].text)).toEqual({ revision: "after-eof" });
    expect(await closed).toEqual([0, null]);
  } finally {
    child.kill();
    await stop();
    await fs.rm(home, { recursive: true, force: true });
  }
}, 10_000);

it.each([
  { name: "native", ...testClient },
  ...(process.platform === "win32" ? [] : [{ name: "legacy Node", ...nodeClient }]),
])(
  "discovers tools through the $name adapter and exits when the editor closes",
  async ({ command, args }) => {
    const home = await fs.mkdtemp(path.join(tmpdir(), "mcp-"));
    const stop = await listenEditor(dispatch, home);
    const client = new Client({ name: "adapter-test", version: "1" });
    try {
      await client.connect(
        new StdioClientTransport({ command, args, cwd: home, env: { HOME: home, PATH: "" } }),
      );
      const { tools } = await client.listTools();
      expect(tools[0].name).toBe("get_editor_state");
      const closed = Promise.withResolvers();
      client.onclose = () => closed.resolve();
      await stop();
      await closed.promise;
    } finally {
      await client.close();
      await stop();
      await fs.rm(home, { recursive: true, force: true });
    }
  },
);

it.each([
  ["get_editor_state", { project: "/tmp/example" }],
  ["export_video", { path: "/tmp/demo.mp4" }],
  ["open_project", {}],
  ["create_project", { path: "/tmp/example" }],
  ["request_action", { action: "open" }],
  ["request_action", { action: "approve" }],
  ["request_action", { action: "import", path: "file.mov" }],
  ["request_action", { action: "export", frame: 42 }],
  ["request_action", { action: "seek" }],
  ["request_action", { action: "select", clipId: "../file" }],
  ["propose_edits", { edits: [] }],
  ["propose_edits", { edits: [{ op: "card", position: "start", text: "Demo", frames: 0 }] }],
  [
    "propose_edits",
    { edits: [{ op: "insert", id: "chosen", asset: "a0", frames: 90, position: "start" }] },
  ],
])("rejects unsupported %s arguments %j", (name, args) => {
  expect(editorCall.safeParse({ name, arguments: args }).success).toBe(false);
});

it("binds image approval to one request, revision, session and review deadline", async () => {
  const session = { id: crypto.randomUUID() };
  let active = session;
  let packet;
  const bridge = editorBridge(
    () => active,
    (message) => {
      packet = message;
      bridge.reply(session, message.request, { status: "pending_review" });
    },
    () => ({ width: 1, height: 1, thumbnail: "YQ==", extension: "png" }),
  );
  const version = crypto.randomUUID();
  const call = { name: "import_image", arguments: { name: "still", data: "YQ==" } };
  const take = () => bridge.takeUpload(session, packet.request, version);
  vi.useFakeTimers();
  try {
    await bridge.call(call, version);
    expect(packet.call.arguments).not.toHaveProperty("data");
    expect(() => bridge.takeUpload(session, packet.request, crypto.randomUUID())).toThrow(
      "expired",
    );
    expect(() => bridge.takeUpload(session, crypto.randomUUID(), version)).toThrow("expired");
    active = { id: crypto.randomUUID() };
    expect(take).toThrow("expired");
    active = session;
    vi.advanceTimersByTime(120_001);
    expect(take).toThrow("expired");
    await bridge.call(call, version);
    bridge.clearUpload(session);
    expect(take).toThrow("expired");
    await bridge.call(call, version);
    expect(take().name).toBe("still.png");
    expect(take).toThrow("expired");
  } finally {
    vi.useRealTimers();
  }
});

it("drops an in-flight decode when the project changes", async () => {
  let active = { id: crypto.randomUUID() };
  const decode = Promise.withResolvers();
  const send = vi.fn();
  const bridge = editorBridge(
    () => active,
    send,
    () => decode.promise,
  );
  const result = bridge.call(
    { name: "import_image", arguments: { name: "still", data: "YQ==" } },
    crypto.randomUUID(),
  );
  active = { id: crypto.randomUUID() };
  decode.resolve({ width: 1, height: 1, thumbnail: "YQ==", extension: "png" });
  await expect(result).rejects.toThrow("project changed");
  expect(send).not.toHaveBeenCalled();
});

it("elicits a missing export path via the SDK and never exports on decline or invalid input", async () => {
  const home = await fs.mkdtemp(path.join(tmpdir(), "mcp-export-"));
  const revision = crypto.randomUUID();
  const exported = vi.fn(() => ({ status: "pending_review" }));
  const stop = await listenEditor(
    (call) => (call.name === "get_editor_state" ? { revision } : exported(call.arguments)),
    home,
  );
  const client = new Client(
    { name: "export-test", version: "1" },
    {
      capabilities: { elicitation: { form: {} } },
    },
  );
  const prompt = vi
    .fn()
    .mockResolvedValueOnce({ action: "decline" })
    .mockResolvedValueOnce({ action: "cancel" })
    .mockResolvedValueOnce({ action: "accept", content: { path: "../folder" } })
    .mockResolvedValueOnce({ action: "accept", content: { path: "~/Movies" } });
  client.setRequestHandler(ElicitRequestSchema, prompt);
  try {
    await client.connect(
      new StdioClientTransport({
        ...testClient,
        env: { HOME: home },
      }),
    );
    const run = async (args = {}) => {
      await client.callTool({ name: "get_editor_state", arguments: {} });
      return client.callTool({
        name: "export_video",
        arguments: { revision, formats: ["vtt"], ...args },
      });
    };
    for (const _action of ["decline", "cancel"]) {
      expect(JSON.parse((await run()).content[0].text)).toEqual({ status: "cancelled" });
    }
    expect((await run()).isError).toBe(true);
    expect(exported).not.toHaveBeenCalled();
    expect((await run()).isError).toBeFalsy();
    expect(exported).toHaveBeenCalledExactlyOnceWith({ path: "~/Movies", formats: ["vtt"] });
    expect((await run({ path: "/tmp/out.mp4" })).isError).toBeFalsy();
    expect(prompt).toHaveBeenCalledTimes(4);
    expect(prompt.mock.calls[0][0].params.requestedSchema.required).toEqual(["path"]);
  } finally {
    await client.close();
    await stop();
    await fs.rm(home, { recursive: true, force: true });
  }
});

async function modernClient(dispatch) {
  const home = await fs.mkdtemp(path.join(tmpdir(), "mcp-form-"));
  const stop = await listenEditor(dispatch, home);
  const socket = rawClient(home);
  const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
  let id = 0;
  const tool = async (name, args = {}, extra = {}, capabilities = { elicitation: {} }) => {
    const _meta = {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientCapabilities": capabilities,
    };
    socket.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: ++id,
        method: "tools/call",
        params: { _meta, name, arguments: args, ...extra },
      }) + "\n",
    );
    const reply = JSON.parse((await lines.next()).value);
    expect(reply.error).toBeUndefined();
    return reply.result;
  };
  return {
    tool,
    close: async () => {
      socket.destroy();
      await stop();
      await fs.rm(home, { recursive: true, force: true });
    },
  };
}

const formatResponse = (requestState, fps = "30") => ({
  requestState,
  inputResponses: { format: { action: "accept", content: { resolution: "1080p", fps } } },
});

it("binds format elicitation to the current project, settings and supplied choices", async () => {
  const state = {
    revision: crypto.randomUUID(),
    portrait: true,
    assetTarget: { source: "exportDefaults", resolution: "4K", fps: 60 },
  };
  const read = vi.fn(() => state);
  const { tool, close } = await modernClient(read);
  try {
    const prepare = (extra = {}, prepareVideo = {}) =>
      tool("get_editor_state", { prepareVideo }, extra);
    const prompt = await prepare();
    expect(prompt.resultType).toBe("input_required");
    expect(prompt.inputRequests.format.method).toBe("elicitation/create");
    expect(prompt.inputRequests.format.params.message).toContain("2160 × 3840");
    const reply = formatResponse(prompt.requestState);
    expect((await prepare(reply, { fps: 60 })).isError).toBe(true);
    const result = await prepare(reply);
    expect(JSON.parse(result.content[0].text)).toMatchObject({
      status: "confirmed",
      assetTarget: { width: 1080, height: 1920, fps: 30 },
    });
    expect((await prepare(reply)).isError).toBe(true);
    expect((await prepare(formatResponse((await prepare()).requestState, "24"))).isError).toBe(
      true,
    );
    const stale = await prepare();
    state.assetTarget.fps = 30;
    expect((await prepare(formatResponse(stale.requestState))).isError).toBe(true);
    const switched = await prepare();
    state.revision = crypto.randomUUID();
    expect((await prepare(formatResponse(switched.requestState))).isError).toBe(true);
    const { requestState } = await prepare();
    state.assetTarget.fps = 60;
    const cancelled = await prepare({
      requestState,
      inputResponses: { format: { action: "cancel" } },
    });
    expect(JSON.parse(cancelled.content[0].text)).toEqual({ status: "cancelled" });
    state.assetTarget.fps = 30;
    expect((await prepare(formatResponse(requestState))).isError).toBe(true);
    state.assetTarget = null;
    expect(JSON.parse((await prepare()).content[0].text).status).toBe("settings_pending");
    for (const [call] of read.mock.calls) {
      expect(call).toEqual({ name: "get_editor_state", arguments: {} });
    }
  } finally {
    await close();
  }
});

it("binds a modern export form retry to one connection, revision and set of options", async () => {
  const revision = crypto.randomUUID();
  const exported = vi.fn(() => ({ status: "pending_review" }));
  const { tool, close } = await modernClient((call) =>
    call.name === "get_editor_state" ? { revision } : exported(call.arguments),
  );
  try {
    const args = { revision, resolution: "1440p" };
    await tool("get_editor_state");
    const prompt = await tool("export_video", args);
    expect(prompt.resultType).toBe("input_required");
    expect(prompt.inputRequests.destination.method).toBe("elicitation/create");
    expect(prompt.inputRequests.destination.params.requestedSchema.required).toEqual(["path"]);
    expect(exported).not.toHaveBeenCalled();
    const retry = {
      requestState: prompt.requestState,
      inputResponses: { destination: { action: "accept", content: { path: "~/Movies" } } },
    };
    expect((await tool("export_video", { ...args, resolution: "4K" }, retry)).isError).toBe(true);
    expect((await tool("export_video", args, retry)).resultType).toBe("complete");
    expect(exported).toHaveBeenCalledExactlyOnceWith({ resolution: "1440p", path: "~/Movies" });
    expect((await tool("export_video", args, retry)).isError).toBe(true);
    await tool("get_editor_state");
    const cancel = await tool("export_video", args);
    const response = await tool("export_video", args, {
      requestState: cancel.requestState,
      inputResponses: { destination: { action: "cancel" } },
    });
    expect(JSON.parse(response.content[0].text)).toEqual({ status: "cancelled" });
    expect(exported).toHaveBeenCalledTimes(1);
    await tool("get_editor_state");
    await tool("export_video", args, {}, { elicitation: { url: {} } });
    expect(exported).toHaveBeenLastCalledWith({ resolution: "1440p" });
  } finally {
    await close();
  }
});

it("binds the settings prompt to a failed preview and asks in chat without forms", async () => {
  const revision = crypto.randomUUID();
  const failureId = crypto.randomUUID();
  const args = { revision, failureId };
  const opened = vi.fn(() => ({ status: "dispatched" }));
  const { tool, close } = await modernClient((call) =>
    call.name === "get_editor_state"
      ? {
          revision,
          name: "Studio",
          renderLimit: { adjustable: true, id: failureId, resource: "memory", limitMiB: 512 },
        }
      : opened(call),
  );
  try {
    const read = () => tool("get_editor_state");
    const open = (args, response, capabilities) =>
      tool("open_render_limits", args, response, capabilities);
    expect((await open(args)).isError).toBe(true);
    await read();
    expect((await open({ ...args, confirmedInChat: true }, {}, {})).isError).toBe(true);
    await read();
    const prompt = await open(args);
    expect(prompt.inputRequests.limits.params.message).toContain("memory limit");
    expect(prompt.inputRequests.limits.params.message).toContain("512 MiB");
    expect(prompt.inputRequests.limits.params.message).toContain("Studio");
    expect(prompt.inputRequests.limits.params.message).toContain("Select “Open render limits”");
    const yes = {
      requestState: prompt.requestState,
      inputResponses: { limits: { action: "accept", content: { open: true } } },
    };
    expect((await open({ ...args, failureId: crypto.randomUUID() }, yes)).isError).toBe(true);
    expect(opened).not.toHaveBeenCalled();
    expect(JSON.parse((await open(args, yes)).content[0].text).status).toBe("dispatched");
    expect((await open(args, yes)).isError).toBe(true);
    await read();
    const cancel = await open(args);
    const no = await open(args, {
      requestState: cancel.requestState,
      inputResponses: { limits: { action: "cancel" } },
    });
    expect(JSON.parse(no.content[0].text).status).toBe("cancelled");
    for (const content of [{ open: false }, {}]) {
      await read();
      const asked = await open(args);
      const unchecked = await open(args, {
        requestState: asked.requestState,
        inputResponses: { limits: { action: "accept", content } },
      });
      expect(JSON.parse(unchecked.content[0].text).status).toBe("cancelled");
    }
    await read();
    const chat = await open(args, {}, {});
    expect(JSON.parse(chat.content[0].text)).toMatchObject({
      status: "needs_confirmation",
      question: expect.stringContaining("Open Render limits"),
    });
    expect(JSON.parse(chat.content[0].text).question).not.toContain("Select “Open render limits”");
    expect(opened).toHaveBeenCalledOnce();
    await read();
    const confirmed = await open({ ...args, confirmedInChat: true }, {}, {});
    expect(JSON.parse(confirmed.content[0].text)).toMatchObject({
      status: "dispatched",
      nextStep: expect.stringContaining("Retry preview"),
    });
    await read();
    expect((await open({ ...args, confirmedInChat: true }, {}, {})).isError).toBe(true);
    expect(opened).toHaveBeenCalledTimes(2);
    expect(opened).toHaveBeenLastCalledWith({
      name: "open_render_limits",
      arguments: { failureId },
    });
  } finally {
    await close();
  }
});

it("accepts one offered increase for the current file failure only", async () => {
  const revision = crypto.randomUUID();
  const failureId = crypto.randomUUID();
  const args = { revision, failureId };
  const renderLimit = {
    id: failureId,
    resource: "file",
    limitMiB: 64,
    nextFileMiB: 128,
    adjustable: true,
  };
  const dispatched = vi.fn(() => ({ status: "retrying" }));
  const { tool, close } = await modernClient((call) =>
    call.name === "get_editor_state" ? { revision, name: "Studio", renderLimit } : dispatched(call),
  );
  try {
    async function offer() {
      await tool("get_editor_state");
      const prompt = await tool("open_render_limits", args);
      const form = prompt.inputRequests.limits.params;
      expect(form.message).toContain("Studio");
      expect(form.requestedSchema.properties.choice.enum).toEqual([
        "Increase to 128 MiB and retry",
        "Custom limits",
      ]);
      return (choice) =>
        tool("open_render_limits", args, {
          requestState: prompt.requestState,
          inputResponses: { limits: { action: "accept", content: { choice } } },
        });
    }
    const wrong = await offer();
    expect(JSON.parse((await wrong("Increase to 512 MiB and retry")).content[0].text).status).toBe(
      "cancelled",
    );
    const stale = await offer();
    renderLimit.id = crypto.randomUUID();
    const approval = "Increase to 128 MiB and retry";
    expect(JSON.parse((await stale(approval)).content[0].text).status).toBe("review_changed");
    expect(dispatched).not.toHaveBeenCalled();
    renderLimit.id = failureId;
    const accept = await offer();
    expect(JSON.parse((await accept(approval)).content[0].text).status).toBe("retrying");
    expect((await accept(approval)).isError).toBe(true);
    expect(dispatched).toHaveBeenCalledOnce();
    expect(dispatched).toHaveBeenCalledWith({
      name: "open_render_limits",
      arguments: { failureId },
      increase: { fromMiB: 64, toMiB: 128 },
    });
  } finally {
    await close();
  }
});

it("binds cut form retries to one scan and opens review for URL-only clients", async () => {
  const revision = crypto.randomUUID();
  const args = { revision, clipId: "v" };
  const cuts = { clipId: "v", ranges: [{ start: 15, end: 45 }] };
  const scan = vi.fn(() => ({
    cuts,
    included: 1,
    removedFrames: 30,
    withinLimit: true,
    independent: false,
  }));
  const open = vi.fn((call) => ({
    status: call.prepared?.choice === "apply" ? "applied" : "pending_review",
  }));
  const { tool, close } = await modernClient((call) => {
    if (call.name === "get_editor_state") {
      return { revision };
    }
    if (call.name === "scan_cuts") {
      return scan();
    }
    return open(call);
  });
  try {
    await tool("get_editor_state");
    const prompt = await tool("review_cuts", args);
    expect(prompt.resultType).toBe("input_required");
    expect(prompt.inputRequests.cuts.method).toBe("elicitation/create");
    expect(open).not.toHaveBeenCalled();
    const response = {
      requestState: prompt.requestState,
      inputResponses: { cuts: { action: "accept", content: { choice: "Apply 1 cut" } } },
    };
    expect((await tool("review_cuts", { ...args, clipId: "other" }, response)).isError).toBe(true);
    const result = await tool("review_cuts", args, response);
    expect(JSON.parse(result.content[0].text).status).toBe("applied");
    expect(open).toHaveBeenCalledExactlyOnceWith({
      name: "review_cuts",
      arguments: { clipId: "v" },
      prepared: { cuts, choice: "apply" },
    });
    expect((await tool("review_cuts", args, response)).isError).toBe(true);
    await tool("get_editor_state");
    const fallback = await tool("review_cuts", args, {}, { elicitation: { url: {} } });
    expect(JSON.parse(fallback.content[0].text)).toEqual({ status: "pending_review" });
    expect(open).toHaveBeenLastCalledWith({ name: "review_cuts", arguments: { clipId: "v" } });
    expect(scan).toHaveBeenCalledTimes(1);
  } finally {
    await close();
  }
});

it("checks modern form capabilities on every attempt before accepting a destination", async () => {
  const revision = crypto.randomUUID();
  const exported = vi.fn();
  const { tool, close } = await modernClient((call) =>
    call.name === "get_editor_state" ? { revision } : exported(call.arguments),
  );
  try {
    await tool("get_editor_state");
    const prompt = await tool("export_video", { revision });
    const reply = {
      requestState: prompt.requestState,
      inputResponses: { destination: { action: "accept", content: { path: "~/Movies" } } },
    };
    const denied = await tool("export_video", { revision }, reply, { elicitation: { url: {} } });
    expect(denied.isError).toBe(true);
    expect((await tool("export_video", { revision }, reply)).isError).toBe(true);
    expect(exported).not.toHaveBeenCalled();
  } finally {
    await close();
  }
});
