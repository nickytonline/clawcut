import { createServer } from "node:http";
import { expect, it, vi } from "vite-plus/test";
import { sample } from "../src/sample";
import { empty, context as timelineContext } from "../out/model.js";
import {
  stateToolName,
  editsToolName,
  actionToolName,
  mediaServer,
  imageToolName,
  networkToolName,
  requestedDomain,
  toolName,
} from "./media-mcp.mjs";

it.each([
  [undefined, false, "unverified"],
  [undefined, "clawcut-check-aaaaaaaaaaaa.invalid", "Network check blocked"],
  ["example.com", 200, "HTTP 200"],
  ["example.com", 200, "www.example.com", "www.example.com"],
  ["example.com", 302, "HTTP 302"],
  ["example.com", "example.com", "Network check blocked"],
  ["example.com", { error: "non-public" }, "non-public IP"],
  ["example.com", false, "unverified"],
  ["other.example.com", 200, "include the exact domain"],
])(
  "checks only an authorized network target (%s, %s)",
  async (domain, target, expected, urlHost) => {
    const args = domain ? { domain } : {};
    const checkNetwork = vi.fn(async () => target);
    const media = mediaServer({
      project: empty("test"),
      question: domain
        ? "Check https://" + (urlHost ?? "EXAMPLE.com") + "/private.png?token=secret"
        : "check network access",
      checkNetwork,
    });
    await withMediaServer(media, async (call) => {
      const check = (args = {}) =>
        call("tools/call", { name: "check_network_access", arguments: args });
      expect(await check()).toHaveProperty("error");
      media.authorize({ tool: toolName, arguments: { clipId: "c0", mode: "first_half" } });
      expect(await check()).toHaveProperty("error");
      media.authorize({ tool: networkToolName, arguments: args });
      expect(await check({ domain: "different.com" })).toHaveProperty("error");
      expect(await check({ url: "https://example.invalid" })).toHaveProperty("error");
      expect(checkNetwork).not.toHaveBeenCalled();
      expect(await check(args)).toHaveProperty("result");
      expect(media.result.answer).toContain(expected);
      expect(media.result.answer).not.toContain("secret");
      expect(await check(args)).toHaveProperty("error");
      if (domain === "other.example.com") {
        expect(checkNetwork).not.toHaveBeenCalled();
      } else {
        expect(checkNetwork).toHaveBeenCalledExactlyOnceWith(urlHost ?? domain);
      }
    });
  },
);

it("explains a non-public IP denial without staging an image", async () => {
  const stageImage = vi.fn();
  const media = mediaServer({
    project: empty("test"),
    question: "Import the image https://example.com/picture.png",
    download: async () => ({ error: "non-public" }),
    stageImage,
  });
  await withMediaServer(media, async (call) => {
    media.authorize({ tool: imageToolName, arguments: {} });
    await call("tools/call", { name: "import_image", arguments: {} });
    expect(media.result.answer).toBe(
      "Request blocked. This site points to a non-public IP address.",
    );
    expect(stageImage).not.toHaveBeenCalled();
  });
});

it("requires the exact hostname in the question and ignores path, credentials and lookalikes", () => {
  expect(requestedDomain("Can I access (EXAMPLE.com)?", "example.com")).toBe(true);
  for (const input of [
    "notexample.com",
    "www.example.com",
    "https://other.com/example.com",
    "https://example.com@other.com",
    "https://user:password@example.com",
    "https://example.com:8000",
    "http://example.com",
    "https://example.com.other.com",
  ]) {
    expect(requestedDomain(input, "example.com")).toBe(false);
  }
});

it("blocks a model's trim tool replay before starting a media job", async () => {
  const publish = vi.fn();
  const media = mediaServer({
    project: empty("test"),
    question: "What if I removed another five seconds?",
    publish,
  });
  await withMediaServer(media, async (call) => {
    const args = media.authorize({
      tool: toolName,
      arguments: { clipId: "c0", mode: "remove_start", seconds: 5 },
    });
    await call("tools/call", { name: "propose_trim", arguments: args });
    expect(media.result).toMatchObject({
      edits: [],
      answer: expect.stringContaining("Which change"),
    });
    expect(publish).not.toHaveBeenCalled();
  });
});

it.each([
  ["Trim the dead air for this.", "c2", "c2", true],
  ["Trim the dead air from this clip.", "c4", "c4", true],
  ["Trim the dead air from this one.", "c5", "c5", true],
  ["Trim the dead air for this.", "c2", "c0", false],
  ["Trim the dead air for this.", undefined, "c0", false],
])(
  "resolves %s with selection %s and proposed target %s",
  async (question, selected, clipId, allowed) => {
    const project = sample();
    project.assets[0].audio = true;
    project.assets[2].audio = true;
    const analyze = vi.fn(async () => ({ leading: 30, trailing: 0 }));
    const media = mediaServer({
      project,
      question,
      selected,
      memory: { followUpClipId: "c0" },
      analyze,
      publish: vi.fn(),
    });
    await withMediaServer(media, async (call) => {
      const args = media.authorize({ tool: toolName, arguments: { clipId, mode: "edge_silence" } });
      await call("tools/call", { name: "propose_trim", arguments: args });
      if (allowed) {
        const clip = project.clips.find((c) => c.id === selected);
        const asset = project.assets.find((a) => a.id === clip.asset);
        expect(analyze).toHaveBeenCalledExactlyOnceWith({
          op: "edge-silence",
          path: asset.path,
          offset: clip.offset,
          frames: clip.frames,
        });
        expect(media.result.edits).toEqual([
          { op: "trim", id: selected, offset: 27, frames: clip.frames - 27 },
        ]);
      } else {
        expect(analyze).not.toHaveBeenCalled();
        expect(media.result.edits).toEqual([]);
      }
    });
  },
);

async function withMediaServer(media, checkCalls) {
  const server = createServer((req, res) => {
    void media.handle(req, res).catch(() => res.destroy());
  });
  await new Promise((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  try {
    const { url, headers } = media.config(server.address().port).servers.media;
    const call = async (method, params) => {
      const response = await fetch(url, {
        method: "POST",
        headers: {
          ...headers,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      return response.json();
    };
    await call("tools/list", {});
    await checkCalls(call);
  } finally {
    media.close();
    server.close();
  }
}

it("passes the authorized trim to the planner without starting a second analysis", async () => {
  const decision = { tool: toolName, arguments: { clipId: "c4", mode: "edge_silence" } };
  const publish = vi.fn();
  const media = mediaServer({
    project: sample(),
    selected: "c4",
    question: "Trim dead air from this clip.",
    planner: true,
    publish,
  });
  await withMediaServer(media, async (call) => {
    const args = media.authorize(decision);
    await call("tools/call", { name: "propose_trim", arguments: args });
    expect(media.result).toEqual({ agentCall: decision });
    expect(publish).not.toHaveBeenCalled();
  });
});

it("keeps the review scope on the host across the planner MCP boundary", async () => {
  const decision = { tool: "media__review_cuts", arguments: { includeEdges: true } };
  const media = mediaServer({ project: sample(), question: "Tighten the pacing.", planner: true });
  await withMediaServer(media, async (call) => {
    media.authorize(decision);
    const review = (args) => call("tools/call", { name: "review_cuts", arguments: args });
    expect(await review({ ...decision.arguments, clipId: "c0" })).toHaveProperty("error");
    expect(media.result).toBeUndefined();
    await review(decision.arguments);
    expect(media.result).toEqual({ agentCall: decision });
  });
});

it("accepts only the current planner step once and keeps inspection on the host", async () => {
  const options = { project: sample(), question: "Find Projects in this clip", selected: "c1" };
  const decision = { tool: "media__inspect_clip", arguments: { clipId: "c1", word: "Projects" } };
  expect(() => mediaServer(options).authorize(decision)).toThrow();
  const media = mediaServer({ ...options, planner: true, remote: true });
  expect(() => media.authorize({ tool: networkToolName, arguments: {} })).toThrow();
  await withMediaServer(media, async (call) => {
    const inspect = (args = decision.arguments) =>
      call("tools/call", { name: "inspect_clip", arguments: args });
    expect(await inspect()).toHaveProperty("error");
    media.authorize(decision);
    expect(await inspect({ ...decision.arguments, clipId: "c2" })).toHaveProperty("error");
    expect(media.result).toBeUndefined();
    expect((await inspect()).result.content).toEqual([
      { type: "text", text: '{"status":"accepted"}' },
    ]);
    expect(media.result).toEqual({ agentCall: decision });
    expect(await inspect()).toHaveProperty("error");
  });
});

it("accepts only a matching, address-free web tool once and isolates editor access", async () => {
  const media = mediaServer({ webChoice: true });
  const decision = { tool: "media__discover_web_assets", arguments: {} };
  expect(() => media.authorize({ tool: stateToolName, arguments: {} })).toThrow();
  expect(() =>
    media.authorize({ ...decision, arguments: { url: "https://example.com" } }),
  ).toThrow();
  expect(() => mediaServer({ project: sample(), question: "Hi" }).authorize(decision)).toThrow();
  const editor = mediaServer({
    project: sample(),
    question: "Use example.com as a title",
    webDeclined: true,
  });
  expect(() => editor.authorize({ tool: networkToolName, arguments: {} })).toThrow();
  await withMediaServer(media, async (call) => {
    const request = (name = "discover_web_assets", args = {}) =>
      call("tools/call", { name, arguments: args });
    expect(await request()).toHaveProperty("error");
    media.authorize(decision);
    expect(await request("fetch_webpage")).toHaveProperty("error");
    expect(await request("discover_web_assets", { url: "https://example.org/" })).toHaveProperty(
      "error",
    );
    expect(media.result).toBeUndefined();
    expect(await request()).toHaveProperty("result");
    expect(media.result).toEqual({ webTool: "discover_web_assets" });
    expect(await request()).toHaveProperty("error");
  });
});

it("shares only the requested turn's approved editor fields with the Gateway", async () => {
  const project = sample();
  const question = "Inspect editor state";
  const context = JSON.parse(
    timelineContext(project, question, 17, "c0", undefined, undefined, "a1"),
  );
  const media = mediaServer({ project, question, context, editorRevision: "current" });
  await withMediaServer(media, async (call) => {
    const request = () => call("tools/call", { name: "get_editor_state", arguments: {} });
    expect(await request()).toHaveProperty("error");
    media.authorize({ tool: stateToolName, arguments: {} });
    const { result } = await request();
    const state = JSON.parse(result.content[0].text);
    expect(state).toMatchObject({
      revision: "current",
      playhead: 17,
      selected: "c0",
      assets: [{ id: "a1" }],
      beats: [360, 600],
    });
    expect(JSON.stringify(state)).not.toMatch(
      /\.mov|media\/|peaks|question|conversation|skill|path/i,
    );
    expect(await request()).toHaveProperty("error");
  });
});

const card = { op: "card", text: "Demo", frames: 90, position: "start" };
it.each([
  ["Add a three-second opening title that says Demo", editsToolName, { edits: [card] }, true],
  ["What if we added an opening title?", editsToolName, { edits: [card] }, false],
  ["Add a title", editsToolName, { edits: [card, { op: "remove", id: "c0" }] }, false],
  [
    "Place this asset",
    editsToolName,
    { edits: [{ op: "place", asset: "a2", track: "video" }] },
    false,
  ],
  ["Seek to frame 42", actionToolName, { action: "seek", frame: 42 }, true],
  ["Discuss export", actionToolName, { action: "export" }, false],
  ["Export this cut", actionToolName, { action: "import" }, false],
])("checks one authorized editor operation against %s", async (question, tool, args, allowed) => {
  const project = sample();
  const media = mediaServer({ project, question, reference: project.assets[0] });
  await withMediaServer(media, async (call) => {
    const name = tool.slice("media__".length);
    media.authorize({ tool, arguments: args });
    const request = (input) => call("tools/call", { name, arguments: input });
    expect(await request({ ...args, extra: "unexpected" })).toHaveProperty("error");
    const { result } = await request(args);
    const output = JSON.parse(result.content[0].text);
    if (allowed) {
      expect(output.status).toBe("pending_review");
      expect(media.result).toMatchObject(args.edits ? args : { command: args });
    } else {
      expect(output.status).toBeUndefined();
      expect(media.result.edits).toEqual([]);
      expect(media.result.command).toBeUndefined();
    }
    expect(await request(args)).toHaveProperty("error");
    expect(project).toEqual(sample());
  });
});

it.each(["cancel", "close", "failure"])(
  "consumes authorization even on %s and ignores late downloads",
  async (end) => {
    const controller = new AbortController();
    const started = Promise.withResolvers();
    const download = Promise.withResolvers();
    const stageImage = vi.fn();
    const media = mediaServer({
      signal: controller.signal,
      project: sample(),
      question: "Import this image https://example.com/slide.png",
      download: () => {
        started.resolve();
        return download.promise;
      },
      stageImage,
    });
    const decision = { tool: imageToolName, arguments: {} };
    expect(() => media.authorize(decision)).toThrow("unavailable");
    await withMediaServer(media, async (call) => {
      const request = () => call("tools/call", { name: "import_image", arguments: {} });
      media.authorize(decision);
      const first = request();
      await started.promise;
      await call("tools/list", {});
      expect(await request()).toHaveProperty("error");
      expect(() => media.authorize(decision)).toThrow("unavailable");
      if (end === "cancel") {
        controller.abort();
      } else if (end === "close") {
        media.close();
      } else {
        download.reject(Error("download failed"));
      }
      expect(await first).toHaveProperty("error");
      download.resolve({ data: Buffer.from("late") });
      await call("tools/list", {});
      expect(await request()).toHaveProperty("error");
      expect(media.result).toBeUndefined();
      expect(stageImage).not.toHaveBeenCalled();
    });
  },
);

it("rejects a cancelled authorization before any work starts", async () => {
  const controller = new AbortController();
  const checkNetwork = vi.fn();
  const media = mediaServer({
    project: sample(),
    question: "Check network access",
    checkNetwork,
    signal: controller.signal,
  });
  await withMediaServer(media, async (call) => {
    media.authorize({ tool: networkToolName, arguments: {} });
    controller.abort();
    expect(
      await call("tools/call", { name: "check_network_access", arguments: {} }),
    ).toHaveProperty("error");
    expect(checkNetwork).not.toHaveBeenCalled();
  });
});

it.each([
  ["example.com", "Image download blocked"],
  [{ status: 404 }, "HTTP 404"],
  [{ data: "YQ==", type: "image/png" }, "ready for review"],
])(
  "waits until after the Gateway turn for inline approval of image reads (%s)",
  async (result, expected) => {
    const download = vi.fn(async () => result);
    const media = mediaServer({
      project: empty("test"),
      question: "Import this image https://example.com/test.png",
      signal: new AbortController().signal,
      networkRequest: vi.fn(),
      download,
      stageImage: async () => true,
    });
    await withMediaServer(media, async (call) => {
      media.authorize({ tool: imageToolName, arguments: {} });
      expect(await call("tools/call", { name: "import_image", arguments: {} })).toHaveProperty(
        "result",
      );
      expect(media.result).toEqual({ status: "accepted" });
      expect(download).not.toHaveBeenCalled();
      media.close();
      expect((await media.afterTurn()).answer).toContain(expected);
      expect(download).toHaveBeenCalledOnce();
    });
  },
);
