import { createActor } from "xstate";
import { expect, it } from "vite-plus/test";
import { previewSource } from "./preview-source";

it("tolerates duplicate source errors and never retries a failed proxy implicitly", () => {
  const actor = createActor(previewSource).start();
  actor.send({ type: "SOURCE_ERROR" });
  actor.send({ type: "SOURCE_ERROR" });
  expect(actor.getSnapshot().value).toBe("preparing");
  actor.send({ type: "PROXY_READY" });
  expect(actor.getSnapshot().value).toBe("proxy");
  actor.send({ type: "PROXY_ERROR" });
  actor.send({ type: "PROXY_READY" });
  expect(actor.getSnapshot().value).toBe("failed");
  actor.stop();
});
