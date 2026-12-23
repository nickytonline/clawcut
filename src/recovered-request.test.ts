import { createActor } from "xstate";
import { expect, it, vi } from "vite-plus/test";
import { recoveredRequest } from "./recovered-request";

it("keeps cancellation pending across polls and refreshes history once on completion", () => {
  const refreshHistory = vi.fn();
  const actor = createActor(recoveredRequest.provide({ actions: { refreshHistory } })).start();
  const observe = { type: "OBSERVE", request: "one" } as const;
  const cancel = { type: "CANCEL", request: "one" } as const;
  expect(actor.getSnapshot().can(cancel)).toBe(false);
  actor.send(observe);
  actor.send(cancel);
  actor.send(observe);
  expect(actor.getSnapshot().matches({ active: "stopping" })).toBe(true);
  expect(actor.getSnapshot().can(cancel)).toBe(false);
  expect(refreshHistory).not.toHaveBeenCalled();
  actor.send({ type: "CANCEL_FAILED", request: "one" });
  expect(actor.getSnapshot().can(cancel)).toBe(true);
  actor.send(cancel);
  actor.send({ type: "OBSERVE" });
  actor.send({ type: "OBSERVE" });
  expect(refreshHistory).toHaveBeenCalledOnce();
  expect(actor.getSnapshot().matches("idle")).toBe(true);
  actor.stop();
});

it("ignores late cancellation failures when another request replaces the first between polls", () => {
  const refreshHistory = vi.fn();
  const actor = createActor(recoveredRequest.provide({ actions: { refreshHistory } })).start();
  actor.send({ type: "OBSERVE", request: "one" });
  actor.send({ type: "CANCEL", request: "one" });
  actor.send({ type: "OBSERVE", request: "two" });
  expect(refreshHistory).toHaveBeenCalledOnce();
  expect(actor.getSnapshot().matches({ active: "running" })).toBe(true);
  actor.send({ type: "CANCEL", request: "two" });
  actor.send({ type: "CANCEL_FAILED", request: "one" });
  expect(actor.getSnapshot().matches({ active: "stopping" })).toBe(true);
  expect(actor.getSnapshot().context.request).toBe("two");
  actor.stop();
});
