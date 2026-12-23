import { createActor } from "xstate";
import { expect, it } from "vite-plus/test";
import {
  ask as modelAsk,
  cancel as modelCancel,
  cancelFailed,
  finish as modelFinish,
  latest,
  onlyCurrentProposal,
  phase,
  proposal as modeledProposal,
  reset,
} from "./agent-review.tla";
import { agentReview } from "./agent-review";
import { sample } from "./sample";

it("agrees with the TLA-TS model for each request event from every modeled state", () => {
  const p = sample();
  const ids = ["a", "b"] as const;
  type Id = (typeof ids)[number];
  const cancel = { event: { type: "CANCEL" }, step: modelCancel } as const;
  const ask = (request: Id) =>
    ({ event: { type: "ASK", request }, step: () => modelAsk(request) }) as const;
  const finish = (request: Id, owner: Id | null) => {
    const proposal = owner ? { request: owner, revision: "v1", p, next: p, edits: [] } : undefined;
    return {
      event: { type: "FINISH", request, proposal } as const,
      step: () => modelFinish(request, owner),
    };
  };
  const events = [
    cancel,
    { event: { type: "CANCEL_FAILED" }, step: cancelFailed },
    { event: { type: "RESET" }, step: reset },
    ...ids.flatMap((id) => [ask(id), finish(id, null), ...ids.map((owner) => finish(id, owner))]),
  ] as const;
  // Idle, running, stopping and reviewing, with each possible request owner.
  const starts = [
    [],
    ...ids.flatMap((id) => [[ask(id)], [ask(id), cancel], [ask(id), finish(id, id)]]),
  ];
  for (const start of starts) {
    for (const next of events) {
      reset();
      const actor = createActor(agentReview).start();
      for (const { event, step } of [...start, next]) {
        actor.send(event);
        step();
      }
      const { value, context } = actor.getSnapshot();
      actor.stop();
      const asking = phase === "running" || phase === "stopping";
      const trace = [...start, next]
        .map(({ event }) => JSON.stringify(event, ["type", "request", "proposal"]))
        .join(" → ");
      expect(onlyCurrentProposal(), trace).toBe(true);
      expect(value, trace).toEqual(
        asking ? { asking: phase } : phase === "review" ? { review: "original" } : "idle",
      );
      expect(context.request ?? null, trace).toBe(asking ? latest : null);
      expect(context.proposal?.request ?? null, trace).toBe(modeledProposal);
    }
  }
});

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
