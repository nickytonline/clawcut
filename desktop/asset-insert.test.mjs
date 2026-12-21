import { it, expect } from "vite-plus/test";
import { sample } from "../src/sample";
import { apply } from "../out/model.js";
import { assetInsert } from "./asset-insert.mjs";
import { requestedClip } from "./edit-intent.mjs";

it("uses import order for latest headshot and asks for a reference when uncertain", () => {
  const p = sample();
  const question =
    "Add a stinger at the beginning of the video, which is my picture (latest headshot)";
  expect(assetInsert(p, question).answer).toContain("Add asset");
  const older = {
    ...p.assets[0],
    kind: "image",
    id: "old",
    path: "media/old.jpeg",
    name: "headshot.JPEG",
    frames: 150,
  };
  const newest = { ...older, id: "new", path: "media/new.jpeg", name: "new head-shot.jpg" };
  p.assets.push(older, newest);
  expect(assetInsert(p, "Add my headshot at the start").edits).toEqual([]);
  const { edits } = assetInsert(p, question);
  expect(edits).toMatchObject([{ asset: "new", position: "start", frames: 150 }]);
  expect(assetInsert(apply(p, edits), question).edits).toEqual([]);
  expect(assetInsert(p, question, older).edits[0].asset).toBe("old");
  expect(assetInsert(p, "Add headshot.JPEG at the end").edits[0].asset).toBe("old");
});

it("only places a visual asset on an explicit, valid request", () => {
  const p = sample();
  const source = p.assets[0];
  for (const text of [
    "What if we add this at the beginning?",
    "Do not add this at the end",
    "Add a note at the beginning",
    "Add a fade at the start",
    "Add this at the start and at the end",
  ]) {
    expect(assetInsert(p, text, source)).toBeUndefined();
  }
  expect(assetInsert(p, "Add this at the start", p.assets[4]).edits).toEqual([]);
  expect(assetInsert(p, "Add this at the start for 13s", source).edits).toEqual([]);
  expect(assetInsert(p, "Add this to the end for .5s", source).edits[0]).toMatchObject({
    frames: 15,
    position: "end",
  });
  const options = { project: p, reference: source, question: "Mute this clip", selected: "c1" };
  expect(requestedClip(options, "c1")).toBe(false);
  expect(requestedClip(options, "c0")).toBe(true);
});
