import { createActor } from "xstate";
import { expect, it } from "vite-plus/test";
import { timelineGesture } from "./timeline-gesture";

it("keeps the drag with its first pointer until release or capture loss", () => {
  const actor = createActor(timelineGesture).start();
  const trim = { id: "a", from: 10, to: 30 };
  actor.send({ type: "TRIM", pointer: 1, trim });
  actor.send({ type: "SCRUB", pointer: 2 });
  actor.send({ type: "MOVE", pointer: 2, trim: { ...trim, from: 20 } });
  actor.send({ type: "END", pointer: 2 });
  expect(actor.getSnapshot().context.trim).toEqual(trim);
  actor.send({ type: "END", pointer: 1 });
  actor.send({ type: "SCRUB", pointer: 2 });
  expect(actor.getSnapshot().value).toBe("scrubbing");
  expect(actor.getSnapshot().context.trim).toBeUndefined();
  actor.stop();
});
