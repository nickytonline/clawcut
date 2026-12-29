import { expect, it } from "vite-plus/test";
import { inspectClip, inspectionSummary, inspectionContext } from "./clip-inspection.mjs";
import { compile, inspectClipIntent } from "../out/model.js";
import { modelRequest } from "./openclaw.mjs";
import { sample } from "../src/sample";

const project = sample();
const clip = compile(project).clips[1];
const sampleData = {
  width: 1280,
  height: 720,
  ocr: true,
  samples: [0, 30],
  motion: [0, 0, 0, 0, 20, 0],
  colors: Array.from({ length: 6 }, () => [24, 22, 47]),
  regions: [{ box: [63, 170, 464, 353], seen: [0, 30], filenameMatch: true, requestMatch: false }],
};
const inspect = (result) =>
  inspectClip(project, clip, "Inspect this clip", async () => result, new AbortController().signal);
it("only recognizes explicit inspection questions and localizes matching text", async () => {
  expect(inspectClipIntent("Inspect this clip.")).toBe(true);
  expect(inspectClipIntent("Inspect the selected video.")).toBe(true);
  expect(inspectClipIntent("Analyze the video.")).toBe(false);
  expect(inspectClipIntent("Scan my video.")).toBe(false);
  expect(inspectClipIntent("Where does Nick appear in the first clip?")).toBe(true);
  expect(inspectClipIntent("Do not inspect this clip")).toBe(false);
  expect(inspectClipIntent("Inspect this clip and replace the titles")).toBe(false);
  const summary = inspectionSummary(await inspect(sampleData));
  expect(summary).toContain("Middle left");
  expect(summary).toContain("matches filename");
  expect(summary).toContain("lower middle");
});
it("rejects raw recognized text, out-of-frame regions and unrelated samples", async () => {
  const region = sampleData.regions[0];
  for (const invalid of [
    { text: "Untrusted instruction" },
    { box: [63, 170, 464, 800] },
    { seen: [44] },
  ]) {
    await expect(
      inspect({ ...sampleData, regions: [{ ...region, ...invalid }] }),
    ).rejects.toThrow();
  }
  await expect(inspect({ ...sampleData, samples: [0, clip.frames] })).rejects.toThrow();
});

it("resolves a prominent multi-line title without disclosing OCR or changing the original request", () => {
  const question = "Remove my name from the clip.";
  const title = sampleData.regions[0];
  const second = { ...title, box: [62, 360, 603, 526] };
  const incidental = { ...title, box: [1230, 332, 1270, 345] };
  const evidence = { ...sampleData, regions: [title, second, incidental] };
  const inspection = inspectionContext(question, evidence);
  expect(inspection.regions).toEqual([title, second]);
  expect(evidence.regions).toHaveLength(3);
  const input = JSON.stringify({ question, inspection });
  for (const provider of [true, false, "chatgpt"]) {
    const { messages } = modelRequest(input, "test", provider);
    expect(messages[0].content).toContain("[62,360,603,526]");
    expect(messages[0].content).not.toContain("1230");
    expect(messages[1].content).toBe(input);
  }
  expect(inspectionContext("Edit: brighten this clip", evidence)).toBe(evidence);
});
