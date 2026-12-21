import { expect, it } from "vite-plus/test";
import { composition, compositionBrief, sequenceIntent } from "../out/composition.js";
import { chatContext, context, compile } from "../out/model.js";
import { sample } from "../src/sample";
import { assemble, compositionResponse } from "./composition.mjs";
import { modelRequest } from "./openclaw.mjs";

const turn = {
  question: "Create a video based on my website example.org",
  answer: "A launch concept. " + "More visual detail. ".repeat(65) + "Finish with a bell.",
};
const program = {
  scenes: [{ name: "Launch", frames: 90 }],
  audio: false,
  script: "def frame(t): return source.copy()",
};

it("takes creation and replacement authority only from the current request", () => {
  for (const q of [
    "Create a video that represents what I do based off of my website example.com",
    "Could you please make me a trailer about my company?",
    "Produce a short film with music",
    "Generate a video from https://example.com/start-over",
  ]) {
    expect(sequenceIntent(q)).toBe("append");
    expect(compositionBrief(q, [])).toEqual({});
  }
  for (const q of [
    "Delete everything and start from scratch. Create a video that shows my work",
    "Start over and make a video about the ocean",
    "Clear the timeline, then build a reel",
  ]) {
    expect(sequenceIntent(q)).toBe("replace");
  }
  expect(sequenceIntent("Preview a video about my work")).toBe("preview");
  for (const q of [
    "Create a video brief about my company",
    "Plan a video",
    "Don't create a video",
    "Make my video shorter",
    "Create a storyboard for my video",
    "How do I create a video?",
    "Make the selected clip into a video",
    "Make a video but do not render it",
    "Delete everything",
  ]) {
    expect(compositionBrief(q, [])).toBeUndefined();
  }
});

it("uses an entire creative proposal only on a fresh user instruction", () => {
  const project = sample();
  const failed = {
    question: "implement it",
    answer: "I can’t apply edits in this read-only turn.",
  };
  for (const history of [[turn], [turn, failed]]) {
    const question = "Please build that storyboard!";
    const prompt = context(project, question, 0, "c1", chatContext(project, history, question));
    expect(JSON.parse(prompt)).toEqual({
      question,
      fps: 30,
      portrait: false,
      composition: { request: turn.question, proposal: turn.answer },
    });
    for (const provider of [false, true, "chatgpt"]) {
      expect(modelRequest(prompt, "test", provider).messages[0].content).toContain("def frame(t)");
    }
  }
  for (const q of [
    "What if we make it?",
    "don't render it",
    "review the video",
    "implement it?",
    "What comes next?",
  ]) {
    expect(compositionBrief(q, [turn])).toBeUndefined();
    expect(context(project, q, 0, undefined, chatContext(project, [turn], q))).not.toContain(
      "Finish with a bell.",
    );
  }
  for (const last of [
    { ...turn, review: {} },
    { ...turn, skillDraft: {} },
    { question: "What's the duration?", answer: "Render it." },
  ]) {
    expect(compositionBrief("implement it", [turn, last])).toBeUndefined();
  }
  expect(compositionBrief("Compose: a title with drifting shapes", [])).toEqual({});
  expect(compositionBrief("Make a 4 second video of dancing letters", [])).toEqual({});
  expect(compositionBrief("implement it", [])).toBeUndefined();
});

it("limits scripts, program output and total scene duration before running anything", () => {
  expect(compositionResponse.parse(program)).toEqual(program);
  expect(compositionResponse.parse({ answer: "Which style?", edits: [] })).toBeTruthy();
  for (const patch of [
    { script: "x".repeat(11_501) },
    { scenes: [] },
    { scenes: [{ name: "one", frames: 301 }] },
    { scenes: Array.from({ length: 7 }, () => ({ name: "long", frames: 300 })) },
    { scenes: Array.from({ length: 11 }, () => ({ ...program.scenes[0] })) },
    { edits: [] },
    { url: "https://example.com" },
    { replace: true },
  ]) {
    expect(composition.safeParse({ ...program, ...patch }).success).toBe(false);
  }
});

it("builds one reversible project snapshot, with replacement chosen separately", () => {
  const p = sample(),
    assets = [{ ...p.assets[0], id: "new", path: "media/new.mp4", frames: 90 }];
  const added = assemble(p, assets, false),
    replaced = assemble(p, assets, true);
  expect(compile(added).duration).toBe(compile(p).duration + 90);
  expect(added.notes).toEqual(p.notes);
  expect(added.clips.slice(0, -1)).toEqual(p.clips);
  expect(replaced.clips).toHaveLength(1);
  expect(replaced.assets).toEqual([...p.assets, ...assets]);
  expect(replaced.notes).toEqual([]);
  expect(replaced.markers).toEqual([]);
  expect(p).toEqual(sample());
});

it("rolls back partial installs without overwriting an existing file", async () => {
  const { installComposition } = await import("./composition.mjs");
  const fs = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const path = await import("node:path");
  const folder = await fs.mkdtemp(path.join(tmpdir(), "clawcut-install-"));
  try {
    await fs.writeFile(path.join(folder, "busy"), "original");
    const pending = {
      assets: [],
      files: new Map([
        ["first", Buffer.from("first")],
        ["busy", Buffer.from("second")],
      ]),
    };
    await expect(
      installComposition(pending, sample(), true, (name) => path.join(folder, name)),
    ).rejects.toMatchObject({ code: "EEXIST" });
    expect(await fs.readdir(folder)).toEqual(["busy"]);
    expect(await fs.readFile(path.join(folder, "busy"), "utf8")).toBe("original");
  } finally {
    await fs.rm(folder, { recursive: true, force: true });
  }
});

it("keeps contiguous scene boundaries frame-accurate without inferring cuts from disconnected timestamps", async () => {
  const { sceneFrames, compositionDecision } = await import("./composition.mjs");
  const proposal = "**0:00–0:05**\nA\n**0:05–0:12**\nB";
  expect(sceneFrames(proposal)).toEqual([150, 210]);
  expect(sceneFrames("0:00–0:03 0:08–0:11")).toBeUndefined();
  expect(sceneFrames("0:00–0:20")).toBeUndefined();
  const result = compositionDecision(
    { composition: { proposal } },
    {
      ...program,
      scenes: [
        { name: "A", frames: 120 },
        { name: "B", frames: 240 },
      ],
    },
  );
  expect(result.composition.scenes.map((s) => s.frames)).toEqual([150, 210]);
  expect(compositionDecision({ composition: { proposal } }, program)).toEqual({
    composition: program,
  });
});
