// @vitest-environment jsdom
import { it, expect, vi } from "vite-plus/test";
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

it("trims native cues to the clip, applies source offset and releases them on detach", () => {
  const track = { addCue: vi.fn(), removeCue: vi.fn(), mode: "disabled" };
  const node = document.createElement("track");
  Object.defineProperty(node, "track", { value: track });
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
  try {
    const clip = { ...compile(sample()).clips[0], start: 30, frames: 60, offset: 15 };
    const detach = attachCaptions(node, clip, [
      { start: 0, end: 30, text: "Before" },
      { start: 30, end: 60, text: "A & <B>" },
      { start: 60, end: 120, text: "Across the cut" },
      { start: 120, end: 150, text: "After" },
    ]);
    expect(track.mode).toBe("hidden");
    expect(track.addCue.mock.calls).toEqual([
      [{ startTime: 0.5, endTime: 1.5, text: "A &amp; &lt;B>" }],
      [{ startTime: 1.5, endTime: 2.5, text: "Across the cut" }],
    ]);
    detach?.();
    expect(track.removeCue.mock.calls).toEqual(track.addCue.mock.calls);
  } finally {
    vi.unstubAllGlobals();
  }
});
