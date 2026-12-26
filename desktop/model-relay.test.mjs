import { expect, it, vi } from "vite-plus/test";
import { createActor, SimulatedClock, waitFor } from "xstate";
import { modelRelay } from "./model-relay.mjs";

const request = { type: "REQUEST" };
const result = { type: "REQUEST", result: { agentCall: { tool: "host-only" } } };
const reply = { content: "done" };
const tool = { tool_calls: [{ type: "function" }] };

function relay(overrides = {}) {
  const clock = new SimulatedClock();
  const input = {
    validate: vi.fn(async () => ({ body: "approved prompt", timeout: 90_000 })),
    provide: vi.fn(async () => "response"),
    decide: vi.fn(() => reply),
    providerFailure: vi.fn(() => Error("sanitized")),
    ...overrides,
  };
  const actor = createActor(modelRelay, { input, clock }).start();
  actor.send(request);
  return { actor, clock, ...input };
}

it("answers discovery locally and rejects replays", async () => {
  const { actor, provide } = relay({ validate: async () => undefined });
  const state = await waitFor(actor, (state) => state.matches("completed"));
  expect(JSON.parse(state.context.delta.content)).toEqual({ answer: "ready", edits: [] });
  expect(provide).not.toHaveBeenCalled();
  expect(state.can(request)).toBe(false);
});

it("rejects duplicates during validation and ends the turn on a missing tool", async () => {
  const gate = Promise.withResolvers();
  const { actor, provide } = relay({ validate: () => gate.promise });
  expect(actor.getSnapshot().can(request)).toBe(false);
  actor.send(request);
  gate.reject(Error("Missing tool"));
  const state = await waitFor(actor, (state) => state.matches("failed"));
  expect(provide).not.toHaveBeenCalled();
  expect(state.context.failure.message).toBe(
    "OpenClaw request failed. Check the model and provider.",
  );
  expect(state.context.delta).toBeUndefined();
  expect(state.can(result)).toBe(false);
});

it("records a failure when the decision is refused", async () => {
  const { actor } = relay({
    decide: () => {
      throw Error("private");
    },
  });
  const state = await waitFor(actor, (state) => state.matches("failed"));
  expect(state.context.failure.message).toContain("OpenClaw request failed");
  expect(state.context.delta).toBeUndefined();
  expect(state.can(request)).toBe(false);
});

it("does not start a provider after cancellation during validation", async () => {
  const gate = Promise.withResolvers();
  const { actor, provide } = relay({ validate: () => gate.promise });
  actor.send({ type: "CANCEL" });
  gate.resolve({ body: "late prompt", timeout: 90_000 });
  await gate.promise;
  expect(actor.getSnapshot().matches("cancelled")).toBe(true);
  expect(provide).not.toHaveBeenCalled();
});

it("ignores overlapping requests and closes after a direct answer", async () => {
  const gate = Promise.withResolvers();
  const { actor, provide } = relay({ provide: vi.fn(() => gate.promise) });
  const pending = await waitFor(actor, (state) => state.matches("requesting"));
  expect(pending.can(request)).toBe(false);
  actor.send(request);
  actor.send(result);
  gate.resolve("answer");
  const state = await waitFor(actor, (state) => state.matches("completed"));
  expect(provide).toHaveBeenCalledExactlyOnceWith("approved prompt", expect.any(AbortSignal));
  expect(state.context.delta).toEqual(reply);
  expect(state.can(result)).toBe(false);
});

it("allows a single broker result and keeps the planner decision on the host", async () => {
  const { actor, provide } = relay({ decide: () => tool });
  const waiting = await waitFor(actor, (state) => state.matches("awaitingResult"));
  expect(waiting.context.delta).toEqual(tool);
  expect(waiting.can(request)).toBe(false);
  actor.send(request);
  expect(actor.getSnapshot().can(result)).toBe(true);
  actor.send(result);
  const state = actor.getSnapshot();
  expect(state.matches("completed")).toBe(true);
  expect(JSON.parse(state.context.delta.content)).toEqual({ status: "accepted" });
  expect(state.can(result)).toBe(false);
  expect(provide).toHaveBeenCalledOnce();
});

it("rejects a tool result after cancellation", async () => {
  const { actor } = relay({ decide: () => tool });
  await waitFor(actor, (state) => state.matches("awaitingResult"));
  actor.send({ type: "CANCEL" });
  expect(actor.getSnapshot().can(result)).toBe(false);
});

it.each(["cancel", "timeout"])(
  "aborts on %s and ignores a late provider decision",
  async (reason) => {
    const gate = Promise.withResolvers();
    const { actor, clock, provide, decide, providerFailure } = relay({
      provide: vi.fn(() => gate.promise),
    });
    await waitFor(actor, (state) => state.matches("requesting"));
    if (reason === "cancel") {
      actor.send({ type: "CANCEL" });
      expect(actor.getSnapshot().matches("cancelled")).toBe(true);
      expect(providerFailure).not.toHaveBeenCalled();
    } else {
      clock.increment(89_999);
      expect(actor.getSnapshot().matches("requesting")).toBe(true);
      clock.increment(1);
      expect(actor.getSnapshot().matches("failed")).toBe(true);
      expect(providerFailure).toHaveBeenCalledWith(expect.objectContaining({ timedOut: true }));
    }
    expect(provide.mock.calls[0][1].aborted).toBe(true);
    gate.resolve("late decision");
    await gate.promise;
    expect(decide).not.toHaveBeenCalled();
    expect(actor.getSnapshot().context.failure?.message).toBe(
      reason === "cancel" ? undefined : "sanitized",
    );
    expect(actor.getSnapshot().can(request)).toBe(false);
  },
);

it("ends the turn on provider failure and exposes only the host diagnostic", async () => {
  const { actor, providerFailure } = relay({
    provide: async () => {
      throw Error("private");
    },
  });
  const state = await waitFor(actor, (state) => state.matches("failed"));
  expect(providerFailure).toHaveBeenCalledWith(expect.objectContaining({ timedOut: false }));
  expect(state.context.failure.message).toBe("sanitized");
  expect(state.context.delta).toBeUndefined();
  expect(state.can(request)).toBe(false);
});
