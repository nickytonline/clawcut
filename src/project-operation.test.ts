import { createActor } from "xstate";
import { expect, it } from "vite-plus/test";
import { projectOperation } from "./project-operation";

it("serializes project commands through a save-before-new decision", () => {
  const actor = createActor(projectOperation).start();
  actor.send({ type: "OPEN" });
  actor.send({ type: "CONFIRM_NEW" });
  actor.send({ type: "SAVE_FIRST" });
  actor.send({ type: "IMPORT" });
  expect(actor.getSnapshot().value).toBe("savingBeforeNew");
  actor.send({ type: "CONTINUE" });
  expect(actor.getSnapshot().value).toBe("opening");
  actor.send({ type: "FINISH" });
  expect(actor.getSnapshot().can({ type: "IMPORT" })).toBe(true);
  actor.stop();
});

it("keeps stream selection across probe completion and clears it on cancellation", () => {
  const actor = createActor(projectOperation).start();
  actor.send({ type: "CHECK_AUDIO" });
  actor.send({ type: "CHOOSE", streams: { clipIds: ["c0"], count: 2, revision: "v1" } });
  actor.send({ type: "FINISH" });
  expect(actor.getSnapshot().can({ type: "OPEN" })).toBe(false);
  expect(actor.getSnapshot().context.streams?.count).toBe(2);
  actor.send({ type: "CANCEL" });
  expect(actor.getSnapshot().can({ type: "EXTRACT" })).toBe(false);
  expect(actor.getSnapshot().context.streams).toBeUndefined();
  actor.stop();
});
