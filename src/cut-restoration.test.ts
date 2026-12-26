import { createActor } from "xstate";
import { it, expect, vi } from "vite-plus/test";
import { cutRestoration } from "./cut-restoration";

it("only undoes the most recent restore once, in the review that made it", () => {
  const undo = vi.fn();
  const actor = createActor(cutRestoration.provide({ actions: { undo } })).start();
  const change = {
    revision: "one",
    key: "a",
    position: 211,
    frames: 90,
    at: 20_000,
    longest: false,
  };
  actor.send({ type: "UNDO", revision: "one" });
  actor.send({ type: "RESTORED", change });
  actor.send({ type: "RESTORED", change: { ...change, key: "b", revision: "two" } });
  actor.send({ type: "UNDO", revision: "one" });
  expect(undo).not.toHaveBeenCalled();
  expect(actor.getSnapshot().matches("restored")).toBe(true);
  actor.send({ type: "UNDO", revision: "two" });
  actor.send({ type: "UNDO", revision: "two" });
  expect(undo).toHaveBeenCalledTimes(1);
  expect(actor.getSnapshot().matches("reviewing")).toBe(true);
  expect(actor.getSnapshot().context.change?.key).toBe("b");
  actor.stop();
});
