import { createActor, fromPromise, waitFor } from "xstate";
import { expect, it, vi } from "vite-plus/test";
import { mcpReview, packet } from "./mcp-review";
import type { CompositionPreview } from "./composition";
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

async function start(preview = Promise.resolve(), review = item) {
  const actor = createActor(
    mcpReview.provide({
      actors: {
        preview: fromPromise(async (): Promise<CompositionPreview | undefined> => {
          await preview;
          return undefined;
        }),
      },
    }),
    { input: { session: "session", readAlways: async () => false, setAlways: async () => {} } },
  ).start();
  await waitFor(actor, (s) => s.matches("idle"));
  actor.send({ type: "REVIEW", item: review });
  return actor;
}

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
