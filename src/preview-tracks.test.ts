import { expect, it } from "vite-plus/test";
import { compile } from "./model";
import { previewTracks } from "./preview-tracks";
import { sample } from "./sample";

it("keeps split audio on one player when an overlapping recording ends first", () => {
  const project = sample();
  const voice = { ...project.clips[4], track: "clipAudio" as const };
  project.clips = [
    { ...project.clips[5], track: "clipAudio", frames: 8 },
    { ...voice, start: 3, frames: 10 },
    { ...voice, id: "tail", start: 13, offset: 10, frames: 7 },
  ];
  const plan = compile(project);
  const clips = previewTracks(plan).flat();
  expect(clips).toHaveLength(2);
  expect(clips.find((c) => c.asset === voice.asset)).toMatchObject({ start: 3, frames: 17 });
  expect(plan.clips.map((c) => c.frames)).toEqual([8, 10, 7]);
});

it("preserves gaps, muted sections, source changes and jumps in the recording", () => {
  const project = sample();
  const music = { ...project.clips[5], frames: 10 };
  project.clips = [
    project.clips[0],
    music,
    { ...music, id: "muted", start: 10, offset: 10, muted: true },
    { ...music, id: "afterMute", start: 20, offset: 20 },
    { ...music, id: "afterGap", start: 32, offset: 30 },
    { ...music, id: "other", start: 42, offset: 40, asset: project.clips[4].asset },
    { ...music, id: "jump", start: 52, offset: 0, asset: project.clips[4].asset },
  ];
  const clips = previewTracks(compile(project))
    .flat()
    .filter((c) => c.track === "music");
  expect(clips.map((c) => [c.start, c.frames])).toEqual([
    [0, 10],
    [20, 10],
    [32, 10],
    [42, 10],
    [52, 10],
  ]);
});
