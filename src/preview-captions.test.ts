// @vitest-environment jsdom
import { afterEach, it, expect, vi } from "vite-plus/test";
import { attachCaptions, previewCaptions } from "./preview-captions";
import { compile } from "./model";
import { sample } from "./sample";

it("matches imported phrase timing across pauses and excludes beats and out-of-cut text", () => {
  expect(
    previewCaptions(
      [
        { id: "a", at: 220, kind: "phrase", text: "End" },
        { id: "b", at: 0, kind: "phrase", text: "First" },
        { id: "c", at: 0, kind: "phrase", text: "words" },
        { id: "d", at: 2, kind: "beat", text: "Private" },
        { id: "e", at: 30, kind: "phrase", text: "Second" },
        { id: "f", at: 60, kind: "phrase", text: "  " },
        { id: "g", at: 240, kind: "phrase", text: "After" },
      ],
      240,
    ),
  ).toEqual([
    { start: 0, end: 30, text: "First words" },
    { start: 30, end: 210, text: "Second" },
    { start: 220, end: 240, text: "End" },
  ]);
});

function captionTrack() {
  // Chromium throws when a cue is removed twice or was cleared by a track load.
  const cues: Array<unknown> = [];
  const track = {
    cues,
    mode: "disabled",
    addCue: vi.fn((cue: unknown) => cues.push(cue)),
    removeCue: vi.fn((cue: unknown) => {
      const at = cues.indexOf(cue);
      if (at < 0) {
        throw new DOMException("The specified cue is not listed in the TextTrack's list of cues.");
      }
      cues.splice(at, 1);
    }),
  };
  const node = document.createElement("track");
  let readyState = 0;
  Object.defineProperty(node, "track", { value: track });
  Object.defineProperty(node, "readyState", { get: () => readyState });
  const failLoad = () => {
    cues.length = 0;
    readyState = 3;
    node.dispatchEvent(new Event("error"));
  };
  return { node, track, failLoad };
}

function stubCues() {
  vi.stubGlobal(
    "VTTCue",
    class {
      constructor(
        public startTime: number,
        public endTime: number,
        public text: string,
      ) {}
    },
  );
}

afterEach(() => vi.unstubAllGlobals());

it("trims native cues to the clip and keeps them after the source-less track fails to load", () => {
  stubCues();
  const { node, track, failLoad } = captionTrack();
  const clip = { ...compile(sample()).clips[0], start: 30, frames: 60, offset: 15 };
  const captions = [
    { start: 0, end: 30, text: "Before" },
    { start: 30, end: 60, text: "A & <B>" },
    { start: 60, end: 120, text: "Across the cut" },
    { start: 120, end: 150, text: "After" },
  ];
  const expected = [
    { startTime: 0.5, endTime: 1.5, text: "A &amp; &lt;B>" },
    { startTime: 1.5, endTime: 2.5, text: "Across the cut" },
  ];
  const detach = attachCaptions(node, clip, captions);
  expect(track.mode).toBe("hidden");
  failLoad();
  expect(track.cues).toEqual(expected);
  detach?.();
  expect(track.cues).toEqual([]);

  // Edits rebind the same element, which never loads again.
  const again = attachCaptions(node, clip, captions);
  expect(track.cues).toEqual(expected);
  again?.();
  expect(track.cues).toEqual([]);
});

it("detaches before the track settles or after its cues were cleared", () => {
  stubCues();
  const clip = compile(sample()).clips[0];
  const captions = [{ start: 0, end: 30, text: "Words" }];
  const early = captionTrack();
  attachCaptions(early.node, clip, captions)?.();
  early.failLoad();
  expect(early.track.addCue).not.toHaveBeenCalled();

  const cleared = captionTrack();
  const detach = attachCaptions(cleared.node, clip, captions);
  cleared.failLoad();
  expect(cleared.track.cues).toHaveLength(1);
  cleared.track.cues.length = 0;
  expect(() => detach?.()).not.toThrow();
});
