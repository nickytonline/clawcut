import { createActor, SimulatedClock } from "xstate";
import { it, expect } from "vite-plus/test";
import { empty, projectSchema, compile, pauseTarget } from "./model";
import { adjusted, chosenRanges, cutExample, cutProject, cutReview } from "./cut-review";

const asset = {
  id: "src",
  kind: "video",
  path: "media/src.mp4",
  name: "Demo",
  audio: true,
  width: 640,
  height: 360,
  frames: 108_100,
  peaks: [],
};
const clip = {
  id: "v",
  asset: "src",
  track: "video",
  start: 0,
  offset: 100,
  frames: 108_000,
  layout: "fit",
  fade: false,
  muted: true,
};
const p = projectSchema.parse({
  ...empty("Review"),
  assets: [
    asset,
    {
      ...asset,
      id: "a",
      kind: "audio",
      path: "media/a.wav",
      extractedFrom: { asset: "src", stream: 0 },
    },
  ],
  clips: [
    clip,
    { ...clip, id: "linked", track: "clipAudio", linkedTo: "v", asset: "a", muted: false },
  ],
});
const ranges = [
  { start: 120, end: 150 },
  { start: 107_900, end: 107_990 },
];

it("resolves a linked selection or playhead to the right recording before reusing a scan", () => {
  const { clips } = compile({ ...p, clips: [...p.clips, { ...p.clips[0], id: "other" }] });
  expect(pauseTarget(clips, "linked", 108_200)?.id).toBe("v");
  expect(pauseTarget(clips, "other", 0)?.id).toBe("other");
  expect(pauseTarget(clips, undefined, 108_000)?.id).toBe("other");
  expect(pauseTarget(clips, undefined, 107_999)?.id).toBe("v");
  expect(pauseTarget(clips, "gone", 0)).toBeUndefined();
});

it("applies multiple ranges in original frames, retaining links", () => {
  const edited = projectSchema.parse(cutProject(p, "v", ranges));
  const plan = compile(edited);
  expect(plan.duration).toBe(107_880);
  expect(plan.clips.map((c) => [c.start, c.frames, c.offset])).toEqual(
    Array.from({ length: 2 }, () => [
      [0, 120, 100],
      [120, 107_750, 250],
      [107_870, 10, 108_090],
    ]).flat(),
  );
  expect(plan.clips.slice(0, 3).map((c) => c.fade)).toEqual([false, false, false]);
  expect(compile(p).duration).toBe(108_000);
  expect(() => cutProject(p, "v", ranges.toReversed())).toThrow();
  expect(() => cutProject(p, "v", [{ start: 40, end: 108_000 }])).toThrow();
});

it("compares the same join, the original, and only the removal even near the end", () => {
  const example = cutExample(p, "v", ranges[1], "Proposed");
  expect(example.start).toBe(107_840);
  expect(example.plan.duration).toBe(107_910);
  expect(example.plan.clips[1].offset).toBe(108_090);
  expect(cutExample(p, "v", ranges[1], "Original").plan.duration).toBe(108_000);
  expect(cutExample(p, "v", ranges[0], "Removed only")).toMatchObject({
    start: 120,
    plan: { duration: 150 },
  });
});

it("keeps decisions distinct from navigation, blocks stale completions and waits by default", () => {
  const actor = createActor(cutReview, { input: { count: 2 } }).start();
  const selected = () => chosenRanges(ranges, actor.getSnapshot().context);
  actor.send({ type: "GO", index: -1 });
  expect(actor.getSnapshot().value).toEqual({ transport: "paused" });
  actor.send({ type: "TOGGLE" });
  actor.send({ type: "STOP", playback: 0, ended: true });
  expect(actor.getSnapshot().value).toEqual({ transport: "finished" });
  expect(selected()).toEqual(ranges);
  actor.send({ type: "DECIDE", choice: "Keep" });
  actor.send({ type: "GO", index: 1 });
  expect(actor.getSnapshot().context.mode).toBe("Proposed");
  actor.send({ type: "STOP", playback: 0, ended: true });
  expect(actor.getSnapshot().value).toEqual({ transport: "playing" });
  actor.send({ type: "SELECT_ALL", included: false });
  expect(selected()).toEqual([]);
  actor.send({ type: "DECIDE", choice: "Shorten" });
  expect(selected()).toEqual([adjusted(ranges[1], "Shorten")]);
  actor.send({ type: "GO", index: 0 });
  actor.send({ type: "DECIDE", choice: "Cut" });
  expect(selected()).toHaveLength(2);
  actor.stop();
});

it("auto-advances after a gap, waits on failure and original, cancels between cuts", () => {
  const clock = new SimulatedClock();
  const actor = createActor(cutReview, { input: { count: 3 }, clock }).start();
  const stop = (ended = true) =>
    actor.send({ type: "STOP", playback: actor.getSnapshot().context.playback, ended });
  actor.send({ type: "ALL" });
  stop(false);
  expect(actor.getSnapshot().value).toEqual({ transport: "paused" });
  actor.send({ type: "TOGGLE" });
  stop();
  expect(actor.getSnapshot().value).toEqual({ transport: "between" });
  clock.increment(700);
  expect(actor.getSnapshot().context.index).toBe(1);
  stop();
  actor.send({ type: "AUTO" });
  clock.increment(800);
  expect(actor.getSnapshot().context.index).toBe(1);
  actor.send({ type: "AUTO" });
  actor.send({ type: "MODE", mode: "Original" });
  stop();
  expect(actor.getSnapshot().value).toEqual({ transport: "finished" });
  actor.stop();
});

it("keeps the batch stable during playback and changes it on every decision", () => {
  const actor = createActor(cutReview, { input: { count: 120 } }).start();
  const id = () => actor.getSnapshot().context.batchId;
  const start = id();
  actor.send({ type: "GO", index: 86, mode: "Removed only" });
  expect(id()).toBe(start);
  actor.send({ type: "SELECT", index: 86, included: false });
  const kept = id();
  expect(kept).not.toBe(start);
  actor.send({ type: "SELECT_ALL", included: false });
  const excluded = id();
  expect(excluded).not.toBe(kept);
  actor.send({ type: "DECIDE", choice: "Shorten" });
  expect(id()).not.toBe(excluded);
  actor.stop();
});

it("restores a mixed selection and retains padding when toggling checkboxes", () => {
  const actor = createActor(cutReview, { input: { count: 2 } }).start();
  const selected = () => chosenRanges(ranges, actor.getSnapshot().context);
  expect(actor.getSnapshot().can({ type: "RESTORE_SELECTION" })).toBe(false);
  actor.send({ type: "DECIDE", choice: "Shorten" });
  actor.send({ type: "SELECT", index: 1, included: false });
  const partial = [adjusted(ranges[0], "Shorten")];
  expect(selected()).toEqual(partial);
  actor.send({ type: "SELECT_ALL", included: true });
  expect(selected()).toEqual([...partial, ranges[1]]);
  actor.send({ type: "SELECT_ALL", included: false });
  expect(selected()).toEqual([]);
  actor.send({ type: "SELECT", index: 1, included: true });
  expect(selected()).toEqual([ranges[1]]);
  actor.send({ type: "DECIDE", index: 2, choice: "Keep" });
  expect(selected()).toEqual([ranges[1]]);
  actor.send({ type: "RESTORE_SELECTION" });
  expect(selected()).toEqual(partial);
  actor.send({ type: "SELECT", index: 0, included: false });
  expect(selected()).toEqual([]);
  actor.send({ type: "SELECT", index: 0, included: true });
  expect(selected()).toEqual(partial);
  expect(actor.getSnapshot().context.index).toBe(0);
  actor.stop();
});

it("protects an untouched review and suspends navigation and auto-play until the editor decides", () => {
  const clock = new SimulatedClock();
  const actor = createActor(cutReview, { input: { count: 3 }, clock }).start();
  const snapshot = () => actor.getSnapshot();
  const firstBatch = snapshot().context.batchId;
  actor.send({ type: "LEAVE" });
  expect(snapshot().matches("transport")).toBe(true);
  actor.send({ type: "ALL" });
  actor.send({ type: "STOP", ended: true, playback: snapshot().context.playback });
  expect(snapshot().matches({ transport: "between" })).toBe(true);
  actor.send({ type: "REQUEST_CLOSE" });
  const playback = snapshot().context.playback;
  expect(snapshot().context.batchId).not.toBe(firstBatch);
  actor.send({ type: "GO", index: 2 });
  actor.send({ type: "SELECT_ALL", included: false });
  clock.increment(1000);
  expect(snapshot().matches("confirmingExit")).toBe(true);
  actor.send({ type: "KEEP_REVIEWING" });
  expect(snapshot().matches({ transport: "paused" })).toBe(true);
  expect(snapshot().context.index).toBe(0);
  expect(chosenRanges(ranges, snapshot().context)).toEqual(ranges);
  actor.send({ type: "DECIDE", index: 1, choice: "Keep" });
  actor.send({ type: "REQUEST_CLOSE" });
  actor.send({ type: "KEEP_REVIEWING" });
  actor.send({ type: "TOGGLE" });
  actor.send({ type: "STOP", ended: true, playback });
  expect(snapshot().matches({ transport: "playing" })).toBe(true);
  expect(snapshot().context.index).toBe(1);
  expect(chosenRanges(ranges, snapshot().context)).toEqual([ranges[0]]);
  actor.send({ type: "REQUEST_CLOSE" });
  actor.send({ type: "LEAVE" });
  expect(snapshot().status).toBe("done");
});

it("includes nearby edits and preserves kept pauses in the actual batch preview", () => {
  const before = { start: 60, end: 90 };
  const kept = { start: 120, end: 150 };
  const after = { start: 162, end: 195 };
  const selected = [before, after];
  const sample = cutExample(p, "v", kept, "Proposed", selected);
  expect(sample).toMatchObject({ start: 30, join: 90, end: 120, plan: { duration: 180 } });
  const applied = compile(cutProject(p, "v", selected));
  const sourceFrames = (plan: typeof applied) =>
    plan.clips.map((c) => [c.track, c.offset, c.frames, c.start]);
  expect(sourceFrames(sample.plan)).toEqual(sourceFrames(applied));
  expect(cutExample(p, "v", after, "Proposed", selected)).toMatchObject({ join: 132, end: 132 });
  expect(cutExample(p, "v", kept, "Original", selected)).toMatchObject({ join: 120, end: 150 });
  expect(cutExample(p, "v", kept, "Proposed", [])).toEqual(cutExample(p, "v", kept, "Original"));
});

it("fits the longest checked cuts, invalidates playback and restores the exact selection", () => {
  const batch = [
    { start: 30, end: 90 },
    { start: 105, end: 129 },
    { start: 170, end: 190 },
    { start: 230, end: 250 },
  ];
  const actor = createActor(cutReview, { input: { count: batch.length } }).start();
  const selected = () => chosenRanges(batch, actor.getSnapshot().context);
  actor.send({ type: "SELECT", index: 0, included: false });
  actor.send({ type: "DECIDE", index: 1, choice: "Shorten" });
  const previous = selected();
  const { playback, batchId } = actor.getSnapshot().context;
  const fit = { type: "FIT", ranges: batch, limit: 1 } as const;
  expect(actor.getSnapshot().can({ ...fit, limit: 0 })).toBe(false);
  actor.send(fit);
  expect(actor.getSnapshot().context.batchId).not.toBe(batchId);
  expect(selected()).toEqual([batch[2]]);
  expect(actor.getSnapshot().can(fit)).toBe(false);
  expect(actor.getSnapshot().matches({ transport: "paused" })).toBe(true);
  actor.send({ type: "TOGGLE" });
  actor.send({ type: "STOP", playback, ended: true });
  expect(actor.getSnapshot().matches({ transport: "playing" })).toBe(true);
  actor.send({ type: "RESTORE_SELECTION" });
  expect(selected()).toEqual(previous);
  actor.stop();
});
