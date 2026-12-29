import { createActor, SimulatedClock } from "xstate";
import { it, expect } from "vite-plus/test";
import {
  empty,
  projectSchema,
  compile,
  pauseTarget,
  pauseTargets,
  pauseCost,
  findPausesIntent,
  videoEditIntent,
} from "./model";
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
  { clipId: "v", start: 120, end: 150 },
  { clipId: "v", start: 107_900, end: 107_990 },
];

it("resolves a linked selection or playhead to the right recording before reusing a scan", () => {
  const { clips } = compile({ ...p, clips: [...p.clips, { ...p.clips[0], id: "other" }] });
  expect(pauseTarget(clips, "linked", 108_200)?.id).toBe("v");
  expect(pauseTarget(clips, "other", 0)?.id).toBe("other");
  expect(pauseTarget(clips, undefined, 108_000)?.id).toBe("other");
  expect(pauseTarget(clips, undefined, 107_999)?.id).toBe("v");
  expect(pauseTarget(clips, "gone", 0)).toBeUndefined();
});

it("leaves general removal requests for the planner, with visual edits still available", () => {
  for (const question of [
    "Remove dead air from the video.",
    "Remove repeated takes from my video.",
    "Remove the logo clip from the video.",
    "Remove false starts from this clip.",
    "Remove unnecessary introductions from the video.",
  ]) {
    expect(findPausesIntent(question)).toBeUndefined();
    expect(videoEditIntent(question)).toBe(false);
  }
  expect(videoEditIntent("Remove my name from this clip.")).toBe(true);
  expect(videoEditIntent("Edit: remove the words dead air from this video.")).toBe(true);
});

const scope = (text: string) => findPausesIntent(text)?.scope;

it("defaults to all videos but honors an explicit selection, timeline or playhead", () => {
  const { clips } = compile({ ...p, clips: [...p.clips, { ...p.clips[0], id: "next" }] });
  expect(pauseTargets(clips)).toEqual(["v", "next"]);
  expect(pauseTargets(clips, "linked")).toEqual(["v"]);
  expect(pauseTargets(clips, "next", ["next", "v"])).toEqual(["v", "next"]);
  expect(pauseTargets(clips, "gone")).toEqual([]);
  expect(pauseTargets(clips, undefined, [], scope("Find pauses in this clip."))).toEqual([]);
  expect(pauseTargets(clips, "v", [], scope("Find pauses across the entire timeline."))).toEqual([
    "v",
    "next",
  ]);
  expect(
    pauseTargets(clips, "v", [], scope("Find pauses in the video clip at the playhead."), 108_000),
  ).toEqual(["next"]);
});

it("previews checked cuts across recordings, retaining links and accounting for each split", () => {
  const project = { ...p, clips: [...p.clips, { ...p.clips[0], id: "next", muted: false }] };
  const first = { clipId: "v", start: 0, end: 12, edge: "start" } as const;
  const last = { clipId: "next", start: 215_988, end: 216_000, edge: "end" } as const;
  const second = { clipId: "next", start: 108_020, end: 108_040 };
  const cuts = [first, ranges[0], second, last];
  expect(adjusted(first, "Shorten")).toMatchObject({ start: 0, end: 9 });
  expect(adjusted(last, "Shorten")).toMatchObject({ start: 215_991, end: 216_000 });
  const costs = cuts.map(pauseCost(project));
  expect(costs).toEqual([0, 2, 1, 0]);
  const actor = createActor(cutReview, { input: { count: cuts.length } }).start();
  actor.send({ type: "FIT", ranges: cuts, costs, limit: 1 });
  expect(chosenRanges(cuts, actor.getSnapshot().context)).toEqual([first, second, last]);
  actor.stop();
  const preview = cutExample(project, second, "Proposed", cuts);
  expect(preview.join).toBe(108_020 - 12 - 30);
  const applied = projectSchema.parse(cutProject(project, cuts));
  expect(applied.clips).toHaveLength(project.clips.length + 3);
  expect(applied.clips[0]).toMatchObject({ id: "v", offset: 112, frames: 108 });
  expect(applied.clips[2]).toMatchObject({ linkedTo: "v", offset: 112, frames: 108 });
  expect(applied.clips[3].linkedTo).toBe(applied.clips[1].id);
  expect(compile(applied).duration).toBe(216_000 - 74);
  expect(cutExample(project, second, "Removed only", cuts)).toMatchObject({
    start: 108_020,
    end: 108_040,
  });
  expect(() => cutProject(project, [{ ...second, clipId: "v" }])).toThrow();
});

it("applies multiple ranges in original frames, retaining links", () => {
  const edited = projectSchema.parse(cutProject(p, ranges));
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
  expect(() => cutProject(p, ranges.toReversed())).toThrow();
  expect(() => cutProject(p, [{ clipId: "v", start: 40, end: 108_000 }])).toThrow();
});

it("compares the same join, the original, and only the removal even near the end", () => {
  const example = cutExample(p, ranges[1], "Proposed");
  expect(example.start).toBe(107_840);
  expect(example.plan.duration).toBe(107_910);
  expect(example.plan.clips[1].offset).toBe(108_090);
  expect(cutExample(p, ranges[1], "Original").plan.duration).toBe(108_000);
  expect(cutExample(p, ranges[0], "Removed only")).toMatchObject({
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
  const before = { clipId: "v", start: 60, end: 90 };
  const kept = { clipId: "v", start: 120, end: 150 };
  const after = { clipId: "v", start: 162, end: 195 };
  const selected = [before, after];
  const sample = cutExample(p, kept, "Proposed", selected);
  expect(sample).toMatchObject({ start: 30, join: 90, end: 120, plan: { duration: 180 } });
  const applied = compile(cutProject(p, selected));
  const sourceFrames = (plan: typeof applied) =>
    plan.clips.map((c) => [c.track, c.offset, c.frames, c.start]);
  expect(sourceFrames(sample.plan)).toEqual(sourceFrames(applied));
  expect(cutExample(p, after, "Proposed", selected)).toMatchObject({ join: 132, end: 132 });
  expect(cutExample(p, kept, "Original", selected)).toMatchObject({ join: 120, end: 150 });
  expect(cutExample(p, kept, "Proposed", [])).toEqual(cutExample(p, kept, "Original"));
});

it("fits the longest checked cuts, invalidates playback and restores the exact selection", () => {
  const batch = [
    { clipId: "v", start: 30, end: 90 },
    { clipId: "v", start: 105, end: 129 },
    { clipId: "v", start: 170, end: 190 },
    { clipId: "v", start: 230, end: 250 },
  ];
  const actor = createActor(cutReview, { input: { count: batch.length } }).start();
  const selected = () => chosenRanges(batch, actor.getSnapshot().context);
  actor.send({ type: "SELECT", index: 0, included: false });
  actor.send({ type: "DECIDE", index: 1, choice: "Shorten" });
  const previous = selected();
  const { playback, batchId } = actor.getSnapshot().context;
  const fit = { type: "FIT" as const, ranges: batch, limit: 1, costs: [1, 1, 1, 1] };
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
