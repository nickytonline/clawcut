import { createActor } from "xstate";
import { expect, it } from "vite-plus/test";
import { dialogEvent, editorDialog } from "./editor-dialog";

it("requires a fresh asset target and ignores unknown menu commands", () => {
  const actor = createActor(editorDialog).start();
  actor.send({ type: "ASSET", name: "renameAsset", id: "a1" });
  actor.send({ type: "CLOSE" });
  expect(actor.getSnapshot().context.dialog).toBeUndefined();
  expect(dialogEvent("removeAsset")).toBeUndefined();
  expect(dialogEvent("unknown")).toBeUndefined();
  expect(dialogEvent("moveAsset", "a2")).toEqual({ type: "ASSET", name: "moveAsset", id: "a2" });
  actor.stop();
});
