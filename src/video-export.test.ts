import { createActor, SimulatedClock } from "xstate";
import { expect, it } from "vite-plus/test";
import { videoExport } from "./video-export";

it("serializes UI and MCP exports and cancels an old success timer on retry", () => {
  const clock = new SimulatedClock();
  const actor = createActor(videoExport, { clock }).start();
  actor.send({ type: "CONFIGURE" });
  actor.send({ type: "START" });
  actor.send({ type: "REMEMBER" });
  expect(actor.getSnapshot().can({ type: "START" })).toBe(false);
  actor.send({ type: "DONE" });
  clock.increment(2000);
  actor.send({ type: "START" });
  clock.increment(1000);
  expect(actor.getSnapshot().matches("rendering")).toBe(true);
  actor.send({ type: "CANCEL" });
  expect(actor.getSnapshot().matches({ available: "idle" })).toBe(true);
  actor.send({ type: "START" });
  actor.send({ type: "FAIL" });
  expect(actor.getSnapshot().can({ type: "CONFIGURE" })).toBe(true);
  actor.stop();
});
