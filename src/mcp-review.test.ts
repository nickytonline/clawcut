import { createActor, fromPromise, waitFor } from "xstate";
import { expect, it, vi } from "vite-plus/test";
import { mcpReview } from "./mcp-review";
import type { CompositionPreview } from "./composition";
import type { Access, Review } from "./mcp-review";
import { sample } from "./sample";

const item: Review = {
  request: "first",
  revision: "v1",
  call: {
    name: "propose_clip_edit",
    arguments: { clipId: "c0", description: "test", script: "pass" },
  },
};

async function start(preview = Promise.resolve()) {
  const actor = createActor(
    mcpReview.provide({
      actors: {
        settings: fromPromise(async (): Promise<Access> => "review"),
        preview: fromPromise(async (): Promise<CompositionPreview | undefined> => {
          await preview;
          return undefined;
        }),
      },
    }),
    { input: "session" },
  ).start();
  await waitFor(actor, (s) => s.matches("idle"));
  actor.send({ type: "REVIEW", item });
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
