import { it, expect } from "vite-plus/test";
import { sample } from "./sample";
import {
  apply,
  compile,
  projectSchema,
  removeAssets,
  removeClips,
  split,
  unlink,
  updateClip,
} from "./model";
import { placeAudio, planAudio, localExtraction, audioRows } from "./audio";
import { createProjectStore } from "./project-store";

function setup() {
  const project = sample();
  Object.assign(project.assets[1], { audio: true, audioStreams: 2 });
  Object.assign(project.clips[1], { offset: 17, frames: 100 });
  const wav = {
    ...project.assets[4],
    id: "wav",
    path: "media/wav.wav",
    frames: 240,
    extractedFrom: { asset: "a1", stream: 0 },
  };
  const plan = planAudio(project, { clipIds: ["c1", "c1", "c2"] });
  return { project, wav, plan, extracted: placeAudio(project, plan, [wav]) };
}

it("reuses the first matching extraction for the requested stream", () => {
  const { project, wav } = setup();
  const other = {
    ...wav,
    id: "other",
    path: "media/other.wav",
    extractedFrom: { asset: "a1", stream: 1 },
  };
  project.assets.push(other, wav, { ...wav, id: "duplicate", path: "media/duplicate.wav" });
  expect(planAudio(project, { clipIds: ["c1"] }).existing.get("a1")).toBe(wav);
  expect(planAudio(project, { clipIds: ["c1"], stream: 1 }).existing.get("a1")).toBe(other);
});

it("extracts a full source once, aligns multiple trimmed uses, and undoes and redoes the batch", () => {
  const { project, wav } = setup();
  const cut = split(project, "c1", 400);
  const input = { clipIds: cut.clips.map((c) => c.id) };
  const plan = planAudio(cut, input);
  expect(plan.sources.size).toBe(1);
  expect(plan.silent).toHaveLength(5);
  const next = placeAudio(cut, plan, [wav]);
  const pairs = compile(next).clips.filter((c) => c.track === "clipAudio");
  expect(pairs).toMatchObject([
    { start: 360, offset: 17, frames: 40, audio: true },
    { start: 400, offset: 57, frames: 60, audio: true },
  ]);
  expect(next.assets.at(-1)).toEqual(wav);
  expect(planAudio(next, input).duplicates).toHaveLength(2);
  expect(planAudio(next, input).eligible).toEqual([]);
  expect(projectSchema.parse(structuredClone(next))).toEqual(next);
  const store = createProjectStore(cut);
  store.getState().edit(next);
  expect(store.getState().undo()).toBe(cut);
  expect(store.getState().redo()).toBe(next);
});

it("keeps trim, extension, reorder, ripple, split, mute and delete consistent from either side", () => {
  const { extracted } = setup();
  const audio = extracted.clips.at(-1)!;
  const next = apply(extracted, [
    { op: "trim", id: audio.id, offset: 25, frames: 80 },
    { op: "move", id: "c1", index: 0 },
    { op: "card", position: "start", text: "Intro", frames: 35 },
  ]);
  const pair = compile(next).clips.filter((c) => c.id === "c1" || c.id === audio.id);
  expect(pair).toMatchObject([
    { start: 35, offset: 25, frames: 80, audio: false },
    { start: 35, offset: 25, frames: 80, audio: true },
  ]);
  const restored = updateClip(next, {
    ...next.clips.find((c) => c.id === "c1")!,
    offset: 0,
    frames: 240,
  });
  const cut = split(restored, audio.id, 80);
  expect(compile(cut).clips.filter((c) => c.linkedTo)).toMatchObject([
    { start: 35, frames: 45, offset: 0 },
    { start: 80, frames: 195, offset: 45 },
  ]);
  expect(removeClips(cut, new Set([audio.id])).clips).toHaveLength(next.clips.length);
  expect(removeAssets(cut, new Set(["wav"])).clips.filter((c) => c.track === "video")).toHaveLength(
    6,
  );
  expect(() => apply(next, [{ op: "mute", id: "c1", muted: false }])).toThrow(/unlink/i);
  expect(() =>
    projectSchema.parse({ ...next, clips: next.clips.filter((c) => c.id !== "c1") }),
  ).toThrow();
});

it("freezes the absolute time on unlink and handles overlapping audio after reordering", () => {
  const { extracted } = setup();
  const detached = unlink(extracted, "c1");
  const next = apply(detached, [{ op: "move", id: "c1", index: 0 }]);
  expect(next.clips.at(-1)).toMatchObject({ start: 360, linkedTo: undefined });
  const plan = planAudio(next, { clipIds: ["c1"] });
  expect(plan.existing.size).toBe(1);
  const reused = placeAudio(next, plan, []);
  expect(reused.assets).toEqual(next.assets);
  const moved = apply(reused, [{ op: "move", id: "c1", index: 1 }]);
  expect(audioRows(compile(moved).clips)).toHaveLength(2);
  expect(removeClips(moved, new Set(["c1"])).clips.at(-1)).toMatchObject({
    start: 360,
    track: "clipAudio",
  });
});

it("resolves local requests only against current targets, with stream and ID validation", () => {
  const { project, extracted } = setup();
  expect(
    localExtraction(project, "Extract audio from this clip.", "c1")?.extraction?.clipIds,
  ).toEqual(["c1"]);
  expect(
    localExtraction(project, "Extract audio from all video clips")?.extraction?.clipIds,
  ).toHaveLength(4);
  expect(localExtraction(project, "Don't extract audio from this clip", "c1")).toBeUndefined();
  expect(localExtraction(extracted, "Extract audio", "c1")?.extraction).toBeUndefined();
  expect(planAudio(project, { clipIds: ["c1"], stream: 2 }).silent).toEqual(["c1"]);
  expect(() => planAudio(project, { clipIds: ["missing"] })).toThrow();
  expect(() => planAudio(project, { clipIds: ["c1"], stream: -1 })).toThrow();
});
