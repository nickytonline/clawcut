import { createActor } from "xstate";
import { expect, it } from "vite-plus/test";
import { noteNotice } from "./note-notice";

it("keeps the notice suppressed once closed with the checkbox checked", () => {
  const notice = createActor(noteNotice).start();
  notice.send({ type: "MODIFIED" });
  notice.send({ type: "TOGGLE" });
  notice.send({ type: "CLOSE" });
  notice.send({ type: "MODIFIED" });
  expect(notice.getSnapshot().value).toBe("dismissed");
});
