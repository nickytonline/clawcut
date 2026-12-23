import { createActor } from "xstate";
import { expect, it } from "vite-plus/test";
import { sendReview } from "./send-review";

it("invalidates approval on edits and all disclosures on a model change", () => {
  const actor = createActor(sendReview).start();
  actor.send({ type: "REVIEW" });
  actor.send({ type: "INSPECT" });
  actor.send({ type: "SHARING" });
  expect(actor.getSnapshot().hasTag("confirming")).toBe(true);
  actor.send({ type: "EDIT" });
  expect(actor.getSnapshot().hasTag("confirming")).toBe(false);
  expect(actor.getSnapshot().hasTag("inspecting")).toBe(true);
  actor.send({ type: "REVIEW" });
  actor.send({ type: "MODEL_CHANGED" });
  expect(actor.getSnapshot().tags.size).toBe(0);
  actor.stop();
});
