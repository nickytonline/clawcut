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
