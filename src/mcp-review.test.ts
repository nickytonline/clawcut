import { createActor, fromPromise, waitFor } from "xstate";
import { expect, it, vi } from "vite-plus/test";
import { mcpReview, packet } from "./mcp-review";
import type { CompositionPreview } from "./composition";
import type { RenderLimitFailure } from "./render-limits";
import type { Review } from "./mcp-review";
import { sample } from "./sample";

const item: Review = {
  request: "first",
  revision: "v1",
  call: {
    name: "propose_clip_edit",
    arguments: { clipId: "c0", description: "test", script: "pass" },
  },
};

async function startIdle({
  preview = Promise.resolve(),
  always = false,
  setAlways = async (_allow: boolean) => {},
} = {}) {
  const actor = createActor(
    mcpReview.provide({
      actors: {
        preview: fromPromise(
          async (): Promise<CompositionPreview | RenderLimitFailure | undefined> => {
            await preview;
            return undefined;
          },
        ),
      },
    }),
    { input: { session: "session", readAlways: async () => always, setAlways } },
  ).start();
  await waitFor(actor, (s) => s.matches("idle"));
  return actor;
}

async function start(preview = Promise.resolve(), review = item) {
  const actor = await startIdle({ preview });
  actor.send({ type: "REVIEW", item: review });
  return actor;
}

it("only accepts access choices in the dialog and blocks requests until it closes", async () => {
  const setAlways = vi.fn(async () => {});
  const actor = await startIdle({ setAlways });
  actor.send({ type: "ACCESS", mode: "always" });
  expect(actor.getSnapshot().matches("idle")).toBe(true);
  actor.send({ type: "OPEN_ACCESS", tab: "connect" });
  actor.send({ type: "ACCESS", mode: "always" });
  actor.send({ type: "TAB", tab: "tools" });
  actor.send({ type: "ACCESS", mode: "session" });
  expect(actor.getSnapshot().context.tab).toBe("tools");
  expect(actor.getSnapshot().matches("choosingAccess")).toBe(true);
  actor.send({ type: "DIRECT" });
  actor.send({ type: "REVIEW", item });
  expect(actor.getSnapshot().hasTag("accessDialog")).toBe(true);
  actor.send({ type: "DISMISS" });
  expect(actor.getSnapshot().context.mode).toBe("review");
  actor.send({ type: "OPEN_ACCESS" });
  actor.send({ type: "ACCESS", mode: "session" });
  await waitFor(actor, (s) => s.matches("choosingAccess"));
  expect(actor.getSnapshot().context.mode).toBe("session");
  actor.send({ type: "TAB", tab: "connect" });
  expect(actor.getSnapshot().context.tab).toBe("connect");
  actor.send({ type: "DISMISS" });
  expect(setAlways).not.toHaveBeenCalled();
  actor.send({ type: "REVIEW", item });
  actor.send({ type: "OPEN_ACCESS" });
  expect(actor.getSnapshot().matches("awaitingPreview")).toBe(true);
  actor.stop();
});

it("keeps the previous grant until a change saves and lets a failed change be dismissed", async () => {
  const write = Promise.withResolvers<void>();
  const setAlways = vi.fn(() => write.promise);
  const actor = await startIdle({ setAlways, always: true });
  actor.send({ type: "OPEN_ACCESS" });
  actor.send({ type: "ACCESS", mode: "review" });
  actor.send({ type: "DISMISS" });
  actor.send({ type: "ACCESS", mode: "session" });
  expect(actor.getSnapshot().hasTag("accessDialog")).toBe(true);
  expect(actor.getSnapshot().can({ type: "DISMISS" })).toBe(false);
  expect(actor.getSnapshot().can({ type: "TAB", tab: "connect" })).toBe(false);
  expect(actor.getSnapshot().context.mode).toBe("always");
  expect(setAlways).toHaveBeenCalledExactlyOnceWith(false);
  write.reject(Error("disk full"));
  await waitFor(actor, (s) => s.matches("choosingAccess"));
  expect(actor.getSnapshot().context.error).toContain("previous setting");
  actor.send({ type: "DISMISS" });
  expect(actor.getSnapshot().matches("idle")).toBe(true);
  expect(actor.getSnapshot().context.error).toBeUndefined();
  expect(actor.getSnapshot().context.mode).toBe("always");
  actor.stop();
});

it("retries saving access after an approval without applying the edit again", async () => {
  const write = Promise.withResolvers<void>();
  const setAlways = vi.fn(async () => {}).mockReturnValueOnce(write.promise);
  const actor = await startIdle({ setAlways });
  const apply = vi.fn(async () => ({}));
  const approval = { type: "APPROVE", mode: "always", apply } as const;
  actor.send({
    type: "REVIEW",
    item: { ...item, call: { name: "clear_annotations", arguments: {} } },
  });
  actor.send(approval);
  await waitFor(actor, (s) => s.matches("savingAccess"));
  expect(actor.getSnapshot().hasTag("accessDialog")).toBe(false);
  write.reject(Error("disk full"));
  await waitFor(actor, (s) => s.matches("choosingAccess"));
  expect(actor.getSnapshot().context.pending).toBeUndefined();
  expect(actor.getSnapshot().context.mode).toBe("review");
  actor.send(approval);
  actor.send({ type: "ACCESS", mode: "always" });
  await waitFor(actor, (s) => s.matches("choosingAccess"));
  expect(actor.getSnapshot().context.tab).toBe("access");
  actor.send({ type: "DISMISS" });
  expect(apply).toHaveBeenCalledOnce();
  expect(setAlways).toHaveBeenCalledTimes(2);
  expect(actor.getSnapshot().context.mode).toBe("always");
  expect(actor.getSnapshot().context.error).toBeUndefined();
  actor.stop();
});

it("requires the actual comparison and locks approval until the edit finishes", async () => {
  const actor = await start();
  const apply = vi.fn(async () => ({}));
  const approval = { type: "APPROVE", mode: "session", apply } as const;
  actor.send(approval);
  actor.send({ type: "PREVIEW", project: sample() });
  await waitFor(actor, (s) => s.matches("loadingFrames"));
  actor.send(approval);
  actor.send({ type: "FRAMES", ready: true });
  actor.send({ type: "FRAMES", ready: false });
  actor.send(approval);
  expect(apply).not.toHaveBeenCalled();
  actor.send({ type: "FRAMES", ready: true });
  actor.send(approval);
  actor.send(approval);
  actor.send({ type: "DISMISS" });
  expect(actor.getSnapshot().matches("applying")).toBe(true);
  await waitFor(actor, (s) => s.matches("idle"));
  expect(apply).toHaveBeenCalledTimes(1);
  expect(actor.getSnapshot().context.mode).toBe("session");
  actor.stop();
});

it.each(["file", "memory", "memoryOrCpu", "dockerMemory", "fixed"])(
  "allows manual retry after a %s limit but requires a successful preview before approval",
  async (resource) => {
    const invoke = vi
      .fn()
      .mockResolvedValueOnce({ renderLimit: resource, message: "Render failed" })
      .mockResolvedValueOnce(true);
    vi.stubGlobal("window", { desktop: { invoke } });
    const actor = createActor(mcpReview, {
      input: { session: "session", readAlways: async () => true, setAlways: vi.fn() },
    }).start();
    try {
      await waitFor(actor, (s) => s.matches("idle"));
      actor.send({ type: "REVIEW", item });
      const preview = { type: "PREVIEW", project: sample() } as const;
      actor.send(preview);
      const failed = await waitFor(actor, (s) => !s.matches("rendering"));
      expect(failed.matches("limited")).toBe(true);
      expect(failed.context.error).toBe("Render failed");
      expect(failed.can({ type: "APPROVE", mode: "always", apply: vi.fn() })).toBe(false);
      expect(failed.can(preview)).toBe(true);
      expect(failed.context.limit).toMatchObject({ resource, adjustable: resource !== "fixed" });
      actor.send(preview);
      expect(actor.getSnapshot().context.limit).toBeUndefined();
      const next = await waitFor(actor, (s) => s.matches("loadingFrames"));
      expect(next.context.error).toBeUndefined();
      expect(next.context.pending).toBe(item);
      actor.send({ type: "DISMISS" });
      expect(actor.getSnapshot().context.limit).toBeUndefined();
    } finally {
      actor.stop();
      vi.unstubAllGlobals();
    }
  },
);

it("keeps the proposal retryable when a host cap replaces the project file limit", async () => {
  const invoke = vi
    .fn()
    .mockResolvedValueOnce({
      renderLimit: "file",
      limitMiB: 64,
      nextFileMiB: 128,
      message: "64 MiB per file",
    })
    .mockResolvedValueOnce({ renderLimit: "fixed", message: "Docker limited files to 64 MiB" })
    .mockResolvedValueOnce(true);
  vi.stubGlobal("window", { desktop: { invoke } });
  const actor = createActor(mcpReview, {
    input: { session: "session", readAlways: async () => false, setAlways: vi.fn() },
  }).start();
  try {
    await waitFor(actor, (s) => s.matches("idle"));
    actor.send({ type: "REVIEW", item });
    const preview = { type: "PREVIEW", project: sample() } as const;
    actor.send(preview);
    const first = await waitFor(actor, (s) => s.matches("limited"));
    expect(first.context.limit?.resource).toBe("file");
    const retry = { ...preview, type: "INCREASE", increase: { fromMiB: 64, toMiB: 128 } } as const;
    expect(first.can({ ...retry, increase: { fromMiB: 64, toMiB: 256 } })).toBe(false);
    actor.send(retry);
    expect(actor.getSnapshot().can(retry)).toBe(false);
    expect(invoke).toHaveBeenLastCalledWith(
      "previewClipEdit",
      expect.objectContaining({ increase: retry.increase }),
    );
    const second = await waitFor(actor, (s) => s.matches("limited"));
    expect(second.context.limit).toEqual({ resource: "fixed", adjustable: false });
    expect(second.context.error).toContain("Docker");
    expect(second.can({ type: "APPROVE", mode: "review", apply: vi.fn() })).toBe(false);
    expect(second.can(preview)).toBe(true);
    expect(second.can(retry)).toBe(false);
    actor.send(preview);
    const next = await waitFor(actor, (s) => s.matches("loadingFrames"));
    expect(next.context.pending).toBe(item);
    expect(next.context.error).toBeUndefined();
    expect(invoke).toHaveBeenCalledTimes(3);
  } finally {
    actor.stop();
    vi.unstubAllGlobals();
  }
});

it("ignores a dismissed render even after another review starts", async () => {
  const pending = Promise.withResolvers<void>();
  const actor = await start(pending.promise);
  actor.send({ type: "PREVIEW", project: sample() });
  actor.send({ type: "DISMISS" });
  actor.send({ type: "REVIEW", item: { ...item, request: "second" } });
  pending.resolve();
  await new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
  expect(actor.getSnapshot().value).toBe("awaitingPreview");
  expect(actor.getSnapshot().context.pending?.request).toBe("second");
  actor.stop();
});

it("requires an internal deadline only for exports with a supplied destination", () => {
  const envelope = { session: crypto.randomUUID(), request: crypto.randomUUID() };
  const call = { name: "export_video", arguments: { path: "~/Movies" } };
  const valid = (value: object) => packet.safeParse({ ...envelope, call: value }).success;
  expect(valid(call)).toBe(false);
  expect(valid({ ...call, expires: Date.now() + 1000 })).toBe(true);
  expect(valid({ ...call, arguments: {} })).toBe(true);
});

it.each(["timer", "wake"])(
  "blocks expired export approvals on %s and accepts a fresh review",
  async (trigger) => {
    vi.useFakeTimers();
    try {
      const request: Review = {
        ...item,
        call: { name: "export_video", arguments: { path: "~/Movies" }, expires: Date.now() + 1000 },
      };
      const actor = await start(undefined, request);
      expect(actor.getSnapshot().matches("timedReview")).toBe(true);
      if (trigger === "timer") {
        vi.advanceTimersByTime(1000);
        expect(actor.getSnapshot().matches("failed")).toBe(true);
      } else {
        vi.setSystemTime(Date.now() + 1000);
      }
      const apply = vi.fn(async () => ({}));
      const approval = { type: "APPROVE", mode: "always", apply } as const;
      actor.send(approval);
      expect(actor.getSnapshot().context.error).toContain("Export destination expired");
      expect(actor.getSnapshot().context.mode).toBe("review");
      expect(apply).not.toHaveBeenCalled();
      actor.send({ type: "DISMISS" });
      actor.send({
        type: "REVIEW",
        item: { ...item, request: "next", call: { name: "export_video", arguments: {} } },
      });
      vi.advanceTimersByTime(120_001);
      expect(actor.getSnapshot().matches("ready")).toBe(true);
      actor.send(approval);
      await waitFor(actor, (s) => s.matches("idle"));
      expect(apply).toHaveBeenCalledOnce();
      actor.stop();
    } finally {
      vi.useRealTimers();
    }
  },
);
