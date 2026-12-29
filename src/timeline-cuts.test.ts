import { createActor, SimulatedClock } from "xstate";
import { it, expect } from "vite-plus/test";
import {
  compile,
  applyRenderedClip,
  reorder,
  removeClips,
  split,
  updateClip,
  projectSchema,
  moveToGlobal,
  projectAssets,
  removeAssets,
  releaseUnusedSources,
} from "./model";
import type { Project } from "./model";
import { sample } from "./sample";
import {
  timelineCuts,
  timelineExample,
  restoreFootage,
  withFootage,
  frameInCut,
} from "./timeline-cuts";
import { cutProject, cutReview } from "./cut-review";

function cuts(p: Project) {
  return timelineCuts(p, compile(p));
}
const original = sample();
const first = original.clips[0];
const divided = split(original, first.id, 120);
const marked = split(divided, divided.clips[1].id, 150);
const edited = removeClips(marked, new Set([marked.clips[1].id]));

it("distinguishes a split from removed footage and rebuilds the join from saved clip ranges", () => {
  expect(cuts(original)).toEqual([]);
  expect(cuts(divided)).toMatchObject([{ kind: "Split", at: 120, skipped: 0 }]);
  const saved = JSON.stringify(edited);
  const reopened = projectSchema.parse(JSON.parse(saved));
  expect(cuts(reopened)).toEqual(cuts(edited));
  expect(cuts(reopened)).toMatchObject([
    { kind: "Source gap", at: 120, skipped: 30, sourceStart: 120 },
  ]);
  const plan = compile(reopened);
  const point = cuts(reopened)[0];
  expect(timelineExample(plan, point, false)).toMatchObject({
    start: 60,
    join: 120,
    plan: { duration: 180 },
  });
  const source = timelineExample(plan, point, true);
  expect(source.plan.duration).toBe(30);
  expect(source.plan.clips).toMatchObject([{ track: "video", start: 0, offset: 120, frames: 30 }]);
  expect(compile(reopened)).toEqual(plan);
  const restored = projectSchema.parse(restoreFootage(reopened, point.key));
  expect(compile(restored).duration).toBe(compile(original).duration);
  expect(cuts(restored)).toMatchObject([{ kind: "Split", skipped: 0 }]);
  expect(restoreFootage(restored, point.key)).toBeUndefined();
  expect(restoreFootage(restored, cuts(restored)[0].key)).toBeUndefined();
});

it("never restores frames still used after reordering, inserting a card or rendering a replacement", () => {
  const second = divided.clips[1];
  const moved = reorder(divided, second.id, 2);
  const movedMiddle = reorder(marked, marked.clips[1].id, 3);
  const card = { ...first, id: "card", card: "Pause", asset: undefined, frames: 60 };
  const inserted = { ...divided, clips: [divided.clips[0], card, ...divided.clips.slice(1)] };
  const rendered = applyRenderedClip(marked, marked.clips[1].id, {
    ...original.assets[1],
    id: "replacement",
    path: "media/replacement.mp4",
    frames: 30,
  });
  for (const candidate of [moved, movedMiddle, inserted, rendered]) {
    const saved = JSON.stringify(candidate);
    const reopened = projectSchema.parse(JSON.parse(saved));
    expect(cuts(reopened).length).toBeGreaterThan(0);
    for (const cut of cuts(reopened)) {
      expect(cut.skipped).toBe(0);
      expect(restoreFootage(reopened, cut.key)).toBeUndefined();
    }
  }
  // The two edges of the original gap did not move, but its frames are now in use.
  expect(restoreFootage(movedMiddle, cuts(edited)[0].key)).toBeUndefined();
});

it("identifies the same source edges after an earlier ripple but treats a retrim as new", () => {
  const earlier = updateClip(edited, { ...edited.clips[0], offset: 10, frames: 110 });
  expect(cuts(earlier)[1]).toMatchObject({ at: 110, key: cuts(edited)[0].key });
  const changed = updateClip(edited, { ...edited.clips[0], frames: 115 });
  expect(cuts(changed)[0].key).not.toBe(cuts(edited)[0].key);
  expect(cuts(changed)[0].skipped).toBe(35);
});

it("includes both trimmed edges without counting other full recordings or standalone audio", () => {
  const trimmed = updateClip(original, { ...first, offset: 12, frames: 300 });
  expect(cuts(trimmed)).toMatchObject([
    { kind: "Trimmed start", at: 0, skipped: 12, sourceStart: 0 },
    { kind: "Trimmed end", at: 300, skipped: 48, sourceStart: 312 },
  ]);
  expect(cuts(split(original, "c4", 25))).toEqual([]);
  const head = projectSchema.parse(restoreFootage(trimmed, cuts(trimmed)[0].key));
  expect(head.clips[0]).toMatchObject({ offset: 0, frames: 312 });
  const both = projectSchema.parse(restoreFootage(head, cuts(head)[0].key));
  expect(both.clips[0]).toEqual(original.clips[0]);
});

it("replays the exact source frames for an applied proposal and includes linked audio only once", () => {
  const p = projectSchema.parse({
    ...original,
    assets: [
      { ...original.assets[0], audio: true },
      { ...original.assets[4], extractedFrom: { asset: first.asset, stream: 0 } },
    ],
    clips: [
      { ...first, muted: true },
      { ...original.clips[4], track: "clipAudio", linkedTo: first.id, frames: first.frames },
    ],
  });
  const after = cutProject(p, [
    { clipId: first.id, start: 60, end: 90 },
    { clipId: first.id, start: 135, end: 150 },
  ]);
  expect(cuts(after)).toMatchObject([
    { at: 60, skipped: 30 },
    { at: 105, skipped: 15 },
  ]);
  const restored = projectSchema.parse(restoreFootage(after, cuts(after)[1].key));
  expect(restored.clips[1].frames).toBe(60);
  expect(restored.clips[4].frames).toBe(60);
  const sample = timelineExample(compile(after), cuts(after)[1], true);
  expect(sample.plan.clips).toMatchObject([
    { offset: 135, frames: 15, track: "video" },
    { offset: 135, frames: 15, track: "clipAudio" },
  ]);
});

it("resumes at the first pending cut and returns to the timeline when advancing from removed footage", () => {
  const clock = new SimulatedClock();
  const review = createActor(cutReview, {
    clock,
    input: {
      timeline: ["first", "second", "third", "fourth"].map((key) => ({ key, skipped: 30 })),
      reviewed: new Set(["first"]),
    },
  }).start();
  expect(review.getSnapshot().context.index).toBe(1);
  review.send({ type: "MODE", mode: "Removed only" });
  review.send({ type: "AUTO" });
  review.send({ type: "STOP", ended: true, playback: review.getSnapshot().context.playback });
  clock.increment(700);
  expect(review.getSnapshot().context).toMatchObject({ index: 2, mode: "Proposed" });
  review.send({ type: "MODE", mode: "Removed only" });
  review.send({ type: "GO", index: 1 });
  expect(review.getSnapshot().context.mode).toBe("Proposed");
  review.stop();
});

it("guards timeline playback and moves between unreviewed joins without changing the cut", () => {
  const saved: Array<Array<string>> = [];
  const review = createActor(
    cutReview.provide({
      actions: { saveProgress: ({ context }) => saved.push([...context.reviewed]) },
    }),
    {
      input: {
        timeline: [
          { key: "split", skipped: 0 },
          { key: "trim", skipped: 60 },
          { key: "last", skipped: 3 },
        ],
        reviewed: new Set(["gone", "trim"]),
      },
    },
  ).start();
  const state = () => review.getSnapshot();
  expect(state().context.reviewed).toEqual(new Set(["trim"]));
  for (const event of [
    { type: "SELECT", index: 0, included: false },
    { type: "SELECT_ALL", included: true },
    { type: "DECIDE", choice: "Keep" },
    { type: "MODE", mode: "Original" },
    { type: "MODE", mode: "Removed only" },
    { type: "REQUEST_CLOSE" },
  ] as const) {
    expect(state().can(event)).toBe(false);
  }
  review.send({ type: "NEXT_UNREVIEWED" });
  expect(state().context.index).toBe(2);
  review.send({ type: "MODE", mode: "Removed only" });
  review.send({ type: "MARK" });
  expect(saved).toEqual([["trim", "last"]]);
  review.send({ type: "NEXT_UNREVIEWED" });
  expect(state().context).toMatchObject({ index: 0, mode: "Proposed" });
  expect(state().can({ type: "NEXT_UNREVIEWED" })).toBe(false);
  review.send({ type: "MARK" });
  expect(state().context.reviewed.size).toBe(3);
  review.send({ type: "MARK" });
  expect(state().context.reviewed.size).toBe(2);
  review.stop();
});

it("restores through a timeline-only source while it is in use but cannot restore deleted clips", () => {
  const id = original.assets[0].id;
  const moved = projectSchema.parse(releaseUnusedSources(moveToGlobal(edited, id)));
  expect(projectAssets(moved).some((a) => a.id === id)).toBe(false);
  const key = cuts(edited)[0].key;
  expect(cuts(moved)[0].key).toEqual(key);
  const restored = projectSchema.parse(restoreFootage(moved, key));
  expect(compile(restored).duration).toBe(compile(original).duration);
  const deleted = projectSchema.parse(removeAssets(edited, new Set([id])));
  expect(deleted.clips.some((c) => c.asset === id)).toBe(false);
  expect(restoreFootage(deleted, key)).toBeUndefined();
});

it("auditions a restoration in context without editing and seeks inside the selected clip", () => {
  const cut = cuts(edited)[0];
  const plan = compile(edited);
  const sample = withFootage(edited, cut);
  expect(sample).toMatchObject({ start: 60, join: 120, end: 150, plan: { duration: 210 } });
  const next = restoreFootage(edited, cut.key);
  expect(next).toBeDefined();
  expect(sample?.plan.clips).toEqual(
    compile(next!).clips.filter((c) => c.start < 210 && c.start + c.frames > 60),
  );
  expect(compile(edited)).toEqual(plan);
  expect(frameInCut(plan, cut)).toBe(119);
  const atStart = updateClip(original, { ...first, offset: 30, frames: first.frames - 30 });
  expect(frameInCut(compile(atStart), cuts(atStart)[0])).toBe(0);
});

it("orders removals for review without changing keys, losing marks or acting on a moving target", () => {
  const restored: Array<string> = [];
  const actor = createActor(
    cutReview.provide({
      actions: {
        restoreFootage: ({ event }) => {
          if (event.type === "RESTORE_FOOTAGE") {
            restored.push(event.key);
          }
        },
      },
    }),
    {
      input: {
        timeline: [
          { key: "split", skipped: 0 },
          { key: "small", skipped: 10 },
          { key: "long", skipped: 90 },
          { key: "blocked", skipped: 50, blocked: true },
        ],
        reviewed: new Set<string>(),
        resume: "small",
      },
    },
  ).start();
  const state = () => actor.getSnapshot();
  expect(state().context.index).toBe(1);
  actor.send({ type: "ORDER" });
  expect(state().context.timeline?.map((c) => c.key)).toEqual([
    "long",
    "blocked",
    "small",
    "split",
  ]);
  expect(state().context.index).toBe(0);
  expect(state().can({ type: "MODE", mode: "Original" })).toBe(true);
  actor.send({ type: "ALL" });
  const restore = { type: "RESTORE_FOOTAGE", key: "long" } as const;
  for (const event of [restore, { type: "MARK" }, { type: "MARK_NEXT" }] as const) {
    expect(state().can(event)).toBe(false);
    actor.send(event);
  }
  actor.send({ type: "STOP", ended: true, playback: state().context.playback });
  expect(state().can(restore)).toBe(false);
  expect(state().context.reviewed.size).toBe(0);
  actor.send({ type: "TOGGLE" });
  actor.send(restore);
  actor.send({ type: "MARK_NEXT" });
  expect(state().context.reviewed).toEqual(new Set(["long"]));
  expect(state().context.index).toBe(1);
  expect(state().can({ type: "MODE", mode: "Original" })).toBe(false);
  expect(state().can({ type: "RESTORE_FOOTAGE", key: "blocked" })).toBe(false);
  actor.send({ type: "MARK_NEXT" });
  actor.send(restore);
  expect(restored).toEqual(["long"]);
  actor.send({ type: "ORDER" });
  expect(state().context.index).toBe(1);
  expect(state().context.reviewed).toEqual(new Set(["long", "blocked"]));
  actor.stop();
});
