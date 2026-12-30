import { expect, it } from "vite-plus/test";
import { compile, empty } from "./model";
import { sample } from "./sample";
import { assembleSequence, previewSequenceInput, sequenceInput } from "./sequence";

it.each([false, true])("assembles the same 102-second cut every time (portrait %s)", (portrait) => {
  const seconds = [0, 5, 10, 15, 23, 32, 38, 43, 48, 54, 59, 64, 75, 92, 97, 102];
  const shots = seconds.slice(0, -1).map((start, i) => ({
    assetId: "shot" + i,
    frames: (seconds[i + 1] - start) * 30,
    beat: "Chapter " + i,
    muted: true,
  }));
  const { assets } = sample();
  const project = {
    ...empty("Demo"),
    portrait,
    assets: [
      ...shots.map(({ assetId, frames }) => ({
        ...assets[0],
        id: assetId,
        path: "media/" + assetId + ".mp4",
        frames,
        audio: true,
      })),
      { ...assets[4], frames: 3060 },
    ],
  };
  const input = { shots, voiceId: "a4" };
  const cut = assembleSequence(project, input, false);
  expect(assembleSequence(project, input, false)).toEqual(cut);
  expect(project.clips).toEqual([]);
  expect(cut.assets).toEqual(project.assets);
  expect(cut.portrait).toBe(portrait);
  const plan = compile(cut);
  expect(plan.duration).toBe(3060);
  expect(plan.clips).toHaveLength(16);
  expect(plan.clips.slice(0, 15)).toMatchObject(
    shots.map((shot, i) => ({
      asset: shot.assetId,
      start: seconds[i] * 30,
      frames: shot.frames,
      audio: false,
    })),
  );
  expect(cut.markers).toMatchObject(
    shots.map((shot, i) => ({
      kind: "beat",
      text: shot.beat,
      at: seconds[i] * 30,
    })),
  );
  expect(plan.clips.at(-1)).toMatchObject({ track: "voice", start: 0, frames: 3060, audio: true });
  expect(previewSequenceInput.safeParse(input).success).toBe(false);
});

it("keeps appends distinct, preserves annotations and checks the whole proposal before applying", () => {
  const project = sample();
  project.notes[0].id = "sequence-1";
  const input = { shots: [{ card: "Intro", frames: 30, beat: "Welcome" }], musicId: "a5" };
  const first = assembleSequence(project, input, false);
  const second = assembleSequence(first, input, false);
  expect(second.notes).toEqual(project.notes);
  expect(second.clips.slice(0, first.clips.length)).toEqual(first.clips);
  expect(second.markers.slice(-2)).toMatchObject([{ at: 1080 }, { at: 1110 }]);
  expect(second.clips.at(-1)).toMatchObject({ track: "music", start: 1110 });
  expect(() => assembleSequence(project, { ...input, voiceId: "a0" }, false)).toThrow();
  expect(() =>
    assembleSequence(project, { ...input, shots: [{ card: "Long", frames: 1081 }] }, false),
  ).toThrow();
  project.clips[0].frames -= 1;
  expect(() => assembleSequence(project, input, false)).toThrow(/overlap/);
});

it("only accepts bounded, declarative assembly inputs", () => {
  const shot = { assetId: "a1", frames: 30 };
  for (const input of [
    { shots: [] },
    { shots: Array.from({ length: 25 }, () => ({ ...shot })) },
    { shots: [shot], script: "assemble()" },
    { shots: [shot], replace: true },
    { shots: [{ ...shot, path: "media/input.mp4" }] },
    { shots: [{ ...shot, frames: 0.5 }] },
  ]) {
    expect(sequenceInput.safeParse(input).success).toBe(false);
  }
});
