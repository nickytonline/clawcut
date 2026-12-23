import { createActor } from "xstate";
import { expect, it } from "vite-plus/test";
import { agentReview } from "./agent-review";
import { sample } from "./sample";

it("rejects duplicate requests, unrelated jobs and completions after a project reset", () => {
  const actor = createActor(agentReview).start();
  const job = {
    session: "session",
    clipId: "clip",
    job: "job",
    request: "one",
    mode: "first_half",
    phase: "running",
  } as const;
  actor.send({ type: "ASK", request: "one" });
  actor.send({ type: "ASK", request: "two" });
  actor.send({ type: "JOB", job: { ...job, request: "two" } });
  expect(actor.getSnapshot().context.job).toBeUndefined();
  actor.send({ type: "JOB", job });
  actor.send({ type: "CANCEL" });
  expect(actor.getSnapshot().matches({ asking: "stopping" })).toBe(true);
  actor.send({ type: "CANCEL_FAILED" });
  actor.send({ type: "JOB", job: { ...job, phase: "succeeded" } });
  actor.send({ type: "JOB", job });
  expect(actor.getSnapshot().context.job?.phase).toBe("succeeded");
  actor.send({ type: "RESET" });
  actor.send({ type: "ASK", request: "two" });
  actor.send({ type: "FINISH", request: "one" });
  expect(actor.getSnapshot().context.request).toBe("two");
  actor.stop();
});

it("preserves the preview return frame and requires fresh comparison frames after closing", () => {
  const actor = createActor(agentReview).start();
  const p = sample();
  const proposal = { request: "one", revision: "v1", p, next: p, edits: [] };
  actor.send({ type: "ASK", request: "one" });
  actor.send({ type: "FINISH", request: "one", proposal });
  actor.send({ type: "PREVIEW", frame: 33 });
  actor.send({ type: "PREVIEW", frame: 98 });
  expect(actor.getSnapshot().context.returnFrame).toBe(33);
  actor.send({ type: "ORIGINAL" });
  actor.send({ type: "COMPARE" });
  actor.send({ type: "FRAMES", ready: true });
  actor.send({ type: "CLOSE" });
  actor.send({ type: "COMPARE" });
  expect(actor.getSnapshot().can({ type: "INSTALL" })).toBe(false);
  actor.send({ type: "FRAMES", ready: true });
  actor.send({ type: "INSTALL" });
  expect(actor.getSnapshot().can({ type: "INSTALL" })).toBe(false);
  actor.send({ type: "INSTALL_FAILED" });
  expect(actor.getSnapshot().can({ type: "INSTALL" })).toBe(true);
  actor.stop();
});
