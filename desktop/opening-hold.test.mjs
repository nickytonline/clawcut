import { it, expect } from "vite-plus/test";
import { sample } from "../src/sample";
import { apply, compile, split, prepareReply } from "../out/model.js";
import { openingRepair } from "./opening-hold.mjs";

it("uses the specified first clip, selection, reference or playhead and only proposes a short trial", () => {
  const p = sample();
  expect(
    openingRepair(p, "Fix the intro, the bottom of Nick is cut off", "c1", 600).edits[0],
  ).toEqual({ op: "holdOpening", id: "c0", frames: 3 });
  expect(openingRepair(p, "Hold frame 5 at the start", "c1", 0).edits[0]).toMatchObject({
    id: "c1",
    frames: 5,
  });
  expect(openingRepair(p, "Hold frame 4 at the start", undefined, 370).edits[0].id).toBe("c1");
  expect(openingRepair(p, "Fix the clipped opening", "c1", 0, p.assets[0]).edits[0].id).toBe("c0");
  expect(openingRepair(p, "Remove the opening hold", "c0", 0).edits[0].frames).toBe(0);
  for (const q of [
    "Why is text cut off in the first frames?",
    "Do not fix the clipped intro",
    "Fix the intro audio",
    "What if I hold frame 3 at the start?",
    "Fix the intro colors",
  ]) {
    expect(openingRepair(p, q, "c0", 0)).toBeUndefined();
  }
  for (const q of [
    "Hold frame 31 at the start",
    "Hold frame -1 at the start",
    "Hold frame 1.2 at the start",
  ]) {
    expect(openingRepair(p, q, "c0", 0).edits).toEqual([]);
  }
});

it("holds only video, keeps timing and retains the source frame through splits and trims", () => {
  const p = sample();
  const edit = { op: "holdOpening", id: "c0", frames: 3 };
  const next = apply(p, [edit]);
  expect(compile(next).duration).toBe(compile(p).duration);
  expect(next.clips[0]).toEqual({ ...p.clips[0], openingHold: 3 });
  expect(next.clips.slice(1)).toEqual(p.clips.slice(1));
  expect(prepareReply(next, { answer: "OK", edits: [edit] }).changes).toEqual([]);
  expect(apply(next, [{ ...edit, frames: 0 }])).toEqual(p);
  expect(split(next, "c0", 2).clips[1]).toMatchObject({ offset: 2, openingHold: 1 });
  expect(split(next, "c0", 4).clips[1].openingHold).toBeUndefined();
  expect(apply(next, [{ op: "trim", id: "c0", offset: 1, frames: 340 }]).clips[0].openingHold).toBe(
    2,
  );
  expect(() => apply(p, [{ ...edit, id: "c4" }])).toThrow();
  expect(() => apply(p, [{ ...edit, frames: 31 }])).toThrow();
  expect(() => apply(p, [{ op: "trim", id: "c0", offset: 0, frames: 3 }, edit])).toThrow();
});
