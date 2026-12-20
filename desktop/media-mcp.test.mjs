import { createServer } from "node:http";
import { expect, it, vi } from "vite-plus/test";
import { sample } from "../src/sample";
import { empty } from "../out/model.js";
import { mediaServer, networkToolName, requestedDomain, toolName } from "./media-mcp.mjs";

it.each([
  [undefined, false, "unverified"],
  [undefined, "clawcut-check-aaaaaaaaaaaa.invalid", "OpenShell denied"],
  ["example.com", 200, "HTTP 200"],
  ["example.com", 200, "www.example.com", "www.example.com"],
  ["example.com", 302, "HTTP 302"],
  ["example.com", "example.com", "OpenShell denied"],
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
    server.close();
  }
}
