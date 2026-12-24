import { it, expect, vi } from "vite-plus/test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ResourceUpdatedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { sample } from "../src/sample";
import { testClient } from "../tests/mcp-client.mjs";
import { connectSocket, socketPath } from "./mcp-socket.mjs";
import { editorBridge, listenEditor } from "./editor-mcp.mjs";
import { transcriptUpdates } from "./transcript-updates.mjs";

async function fixture(t) {
  const revision = randomUUID();
  const status = { revision, shared: false, version: 1 };
  const speech = {
    status: () => status,
    allowed: (recipient) => recipient === "shared" && status.shared,
    locate: vi.fn(() => ({ coverage: { done: 900, total: 900 }, frames: [30, 240] })),
    read: vi.fn(() => ({ phrases: [{ text: "sensitive" }] })),
  };
  const session = { id: randomUUID(), speech };
  const state = {
    revision,
    unsaved: true,
    direct: false,
    project: sample(),
    at: 0,
    theme: "system",
    preferredResolution: "4K",
  };
  const updates = transcriptUpdates(() => session);
  const seek = vi.fn(() => ({ status: state.direct ? "dispatched" : "pending_review" }));
  const bridge = editorBridge(
    () => session,
    (p) =>
      queueMicrotask(() =>
        bridge.reply(
          session,
          p.request,
          p.call.name === "request_action" ? seek(p.call.arguments, p.revision) : state,
        ),
      ),
  );
  const home = await fs.mkdtemp(path.join(tmpdir(), "transcript-"));
  const stop = await listenEditor(bridge.call, home, undefined, updates);
  t.onTestFinished(async () => {
    stop();
    await fs.rm(home, { recursive: true, force: true });
  });
  return { home, status, session, updates, speech, revision, seek, state };
}

it("only notifies subscribed clients and checks current transcript access on every read", async (t) => {
  const { home, status, updates, speech, revision } = await fixture(t);
  const connect = async () => {
    const client = new Client({ name: "test", version: "1" });
    const receive = vi.fn();
    client.setNotificationHandler(ResourceUpdatedNotificationSchema, receive);
    await client.connect(new StdioClientTransport({ ...testClient, env: { HOME: home } }));
    return { client, receive };
  };
  const a = await connect(),
    b = await connect();
  try {
    const call = async (name, args = {}) => a.client.callTool({ name, arguments: args });
    const state = async () => JSON.parse((await call("get_editor_state")).content[0].text);
    const { uri } = (await state()).transcript;
    const denied = await call("get_transcript", { revision });
    expect(denied).toMatchObject({
      isError: true,
      structuredContent: { code: "transcript_access_required" },
    });
    expect(denied.content[0].text).toContain("Local MCP clients → Allow");
    expect(JSON.stringify(denied)).not.toContain("sensitive");
    expect(status.shared).toBe(false);
    expect(speech.read).not.toHaveBeenCalled();
    await a.client.subscribeResource({ uri });
    status.shared = true;
    updates.changed();
    await vi.waitFor(() => expect(a.receive).toHaveBeenCalledOnce());
    expect(b.receive).not.toHaveBeenCalled();
    expect(JSON.stringify(await a.client.readResource({ uri }))).not.toContain("sensitive");
    await state();
    expect((await call("get_transcript", { revision, search: "demo" })).content[0].text).toContain(
      "sensitive",
    );
    await state();
    status.shared = false;
    expect((await call("get_transcript", { revision })).structuredContent.code).toBe(
      "transcript_access_required",
    );
    await state();
    status.revision = randomUUID();
    const unavailable = await call("get_transcript", { revision });
    expect(unavailable.isError).toBe(true);
    expect(unavailable.structuredContent).toBeUndefined();
    expect(unavailable.content[0].text).not.toContain("Allow");
    await a.client.unsubscribeResource({ uri });
    updates.changed();
    await state();
    expect(a.receive).toHaveBeenCalledOnce();
  } finally {
    await a.client.close();
    await b.client.close();
  }
});

it("acknowledges per-request subscriptions before sending updates and ends on switch", async (t) => {
  const { home, updates, session } = await fixture(t);
  const socket = await connectSocket(await socketPath(home));
  const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
  const next = async () => JSON.parse((await lines.next()).value);
  const { uri } = updates.current();
  const _meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28" };
  try {
    socket.write(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "subscriptions/listen",
        id: 33,
        params: { _meta, notifications: { resourceSubscriptions: [uri] } },
      }) + "\n",
    );
    expect((await next()).method).toBe("notifications/subscriptions/acknowledged");
    updates.changed();
    expect(await next()).toMatchObject({
      method: "notifications/resources/updated",
      params: { uri, _meta: { "io.modelcontextprotocol/subscriptionId": 33 } },
    });
    session.id = randomUUID();
    updates.changed();
    expect(await next()).toMatchObject({ id: 33, result: { resultType: "complete" } });
  } finally {
    socket.destroy();
  }
});

it("locates and seeks through one MCP call, preserving transcript and command permissions", async (t) => {
  const { home, status, revision, speech, state, seek } = await fixture(t);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StdioClientTransport({ ...testClient, env: { HOME: home } }));
  try {
    const locate = async (occurrence) => {
      await client.callTool({ name: "get_editor_state", arguments: {} });
      return client.callTool({
        name: "seek_to_speech",
        arguments: { revision, search: "release", occurrence },
      });
    };
    expect((await locate("first")).structuredContent.code).toBe("transcript_access_required");
    expect(speech.locate).not.toHaveBeenCalled();
    expect(seek).not.toHaveBeenCalled();
    status.shared = true;
    expect(JSON.parse((await locate("last")).content[0].text)).toMatchObject({
      status: "pending_review",
      frame: 240,
    });
    expect(seek).toHaveBeenCalledWith({ action: "seek", frame: 240 }, revision);
    state.direct = true;
    expect(JSON.parse((await locate("first")).content[0].text)).toMatchObject({
      status: "dispatched",
      frame: 30,
    });
    expect(seek).toHaveBeenLastCalledWith({ action: "seek", frame: 30 }, revision);
    speech.locate.mockReturnValueOnce({
      coverage: { done: 900, total: 900 },
      frames: [],
      ambiguous: true,
    });
    expect(JSON.parse((await locate("first")).content[0].text).status).toBe("ambiguous");
    speech.locate.mockReturnValueOnce({
      coverage: { done: 450, total: 900 },
      frames: [30],
    });
    expect(JSON.parse((await locate("last")).content[0].text).status).toBe("incomplete");
    status.revision = randomUUID();
    expect((await locate("first")).isError).toBe(true);
    expect(seek).toHaveBeenCalledTimes(2);
  } finally {
    await client.close();
  }
});
