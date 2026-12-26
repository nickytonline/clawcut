import { expect, it, vi } from "vite-plus/test";
import { sample } from "../src/sample";
import { split } from "../out/model.js";
import { directTrim } from "./direct-trim.mjs";
import { runTrim } from "./media-mcp.mjs";

it.each([
  ["Keep the first five seconds of Dashboard.mov.", "c0", 5],
  ["Keep only the first 5 seconds of the selected clip.", "c4", 5],
  ["Keep only the first half of the video clip at the playhead.", "c1"],
  ["Trim Projects to 1 second", "c1", 1],
  ["Cut the selected clip in half", "c4"],
  ["Cut this clip in half", "c4"],
  ["Trim this to five seconds", "c4", 5],
  ["Please trim to 0.75s", "c4", 0.75],
])("resolves the whole command %s", (question, clipId, seconds) => {
  expect(directTrim(sample(), question, 360, "c4")).toEqual(
    seconds ? { clipId, mode: "first_seconds", seconds } : { clipId, mode: "first_half" },
  );
});

it("respects repeated clips and computes a reviewable trim from the current in point", async () => {
  const project = split(sample(), "c0", 131);
  const clip = project.clips[1];
  const question = "Cut Dashboard.mov in half";
  expect(directTrim(project, question, 0)).toBeUndefined();
  expect(directTrim(project, question, 0, "c4")).toBeUndefined();
  const args = directTrim(project, question, 0, clip.id);
  const analyze = vi.fn();
  const result = await runTrim({ project, analyze, publish: vi.fn() }, args);
  expect(result.edits).toEqual([{ op: "trim", id: clip.id, offset: 131, frames: 114 }]);
  expect(analyze).not.toHaveBeenCalled();
});

it.each([
  "Don't trim Dashboard.mov to 5 seconds",
  "Cut 5 seconds from the beginning or the end of Dashboard.mov",
  "Trim Dashboard.mov and Projects.mov to 5 seconds",
  "Keep the first 5 seconds of Dashboard.mov and mute it",
  "Trim Dashboard.mov to 5 seconds from the end",
  "Trim missing.mov to 3s",
  "Trim 2 seconds from the beginning of Dashboard.mov, keeping its original end and mute it.",
  "Trim the first 2 seconds off Dashboard.mov and add a title.",
  "Remove dead air from Dashboard.mov",
  "Should I cut Dashboard.mov in half?",
  "Keep the last half of the selected clip",
  "Keep the first 0 seconds",
  "Actually, make it seven seconds instead.",
])("leaves other requests to OpenClaw even with a selection: %s", (question) => {
  expect(directTrim(sample(), question, 0, "c1")).toBeUndefined();
});

it.each([
  "Trim 2 seconds from the beginning of the video clip at the playhead, keeping its original end.",
  "Trim the first 2 seconds off the video clip at the playhead.",
])("preserves the source end even for a previously trimmed clip: %s", async (question) => {
  const project = split(sample(), "c0", 90);
  const args = directTrim(project, question, 90);
  const result = await runTrim({ project, question, publish: vi.fn() }, args);
  expect(result.edits).toEqual([{ op: "trim", id: project.clips[1].id, offset: 150, frames: 210 }]);
});

it("only resolves a correction against a matching duration review", () => {
  const project = sample();
  const prior = { clipId: "c0", duration: { asset: "a0", offset: 0, frames: 150, maxFrames: 360 } };
  const correction = (outcome) =>
    directTrim(project, "Actually, make it seven seconds instead.", 0, undefined, {
      outcome,
      changes: [prior],
    });
  expect(correction("unapplied")).toEqual({ mode: "first_seconds", seconds: 7, clipId: "c0" });
  expect(correction("applied")).toBeUndefined();
  expect(correction("undone")).toBeUndefined();
  expect(correction("dismissed")).toBeUndefined();
});
