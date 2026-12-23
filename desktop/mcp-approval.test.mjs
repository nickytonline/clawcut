import { expect, it, vi } from "vite-plus/test";
import { editorBridge } from "./editor-mcp.mjs";

it("keeps a reviewed destination until its original deadline and allows one redemption", async () => {
  vi.useFakeTimers();
  try {
    const session = {};
    const sent = [];
    const bridge = editorBridge(
      () => session,
      (message) => sent.push(message),
    );
    const ask = () => bridge.call({ name: "export_video", arguments: { path: "/demo" } }, "v1");
    const take = (request) => bridge.takeExport(session, request, "v1");
    const result = ask();
    const first = sent[0].request;
    vi.advanceTimersByTime(1000);
    bridge.reply(session, first, { status: "pending_review" });
    await result;
    await expect(ask()).rejects.toThrow("current export review");
    vi.advanceTimersByTime(119_000);
    expect(() => take(first)).toThrow("expired");

    const retry = ask();
    const second = sent[1].request;
    bridge.clearExport(session, first);
    expect(() => take(first)).toThrow("expired");
    expect(() => bridge.takeExport(session, second, "wrong")).toThrow("expired");
    expect(take(second)).toBe("/demo");
    expect(() => take(second)).toThrow("expired");
    bridge.reply(session, second, { status: "cancelled" });
    await retry;
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it("discards a failed export and releases both approvals on retirement", async () => {
  const session = {};
  const sent = [];
  const bridge = editorBridge(
    () => session,
    (message) => {
      sent.push(message);
      bridge.reply(
        session,
        message.request,
        sent.length === 1 ? { error: "busy" } : { status: "pending_review" },
      );
    },
    () => ({ width: 1, height: 1, thumbnail: "YQ==", extension: "png" }),
  );
  const ask = () => bridge.call({ name: "export_video", arguments: { path: "/demo" } }, "v1");
  await expect(ask()).rejects.toThrow();
  await ask();
  await bridge.call({ name: "import_image", arguments: { name: "still", data: "YQ==" } }, "v1");
  bridge.retire(session);
  expect(() => bridge.takeExport(session, sent[1].request, "v1")).toThrow("expired");
  expect(() => bridge.takeUpload(session, sent[2].request, "v1")).toThrow("expired");
});

it.each(["cancel", "timeout"])(
  "ignores late decoding after %s and permits immediate retry",
  async (reason) => {
    vi.useFakeTimers();
    try {
      const session = {};
      const controller = new AbortController();
      const slow = Promise.withResolvers();
      const image = { width: 1, height: 1, thumbnail: "YQ==", extension: "png" };
      const inspect = vi.fn().mockReturnValueOnce(slow.promise).mockReturnValue(image);
      const send = vi.fn((message) =>
        bridge.reply(session, message.request, { status: "pending_review" }),
      );
      const bridge = editorBridge(() => session, send, inspect);
      const ask = (signal) =>
        bridge.call(
          { name: "import_image", arguments: { name: "still", data: "YQ==" } },
          "v1",
          signal,
        );
      const first = ask(controller.signal);
      await expect(ask()).rejects.toThrow("current media import");
      if (reason === "cancel") {
        controller.abort();
      } else {
        vi.advanceTimersByTime(15_000);
      }
      expect(inspect.mock.calls[0][2].aborted).toBe(true);
      await ask();
      slow.resolve(image);
      await expect(first).rejects.toThrow();
      expect(send).toHaveBeenCalledOnce();
      expect(bridge.takeUpload(session, send.mock.calls[0][0].request, "v1").name).toBe(
        "still.png",
      );
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  },
);
