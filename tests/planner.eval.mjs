// Opt-in. Only synthetic context goes to the local model. Never execute model-proposed edits.
import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import {
  chatContext,
  compile,
  context,
  empty,
  modelName,
  projectSchema,
  reply,
} from "../out/model.js";
import { localModels, modelRequest } from "../desktop/openclaw.mjs";
import { planningDecision } from "../desktop/media-mcp.mjs";
import { findTimelineSpeech } from "../desktop/transcript-access.mjs";
import { runEditorAgent } from "../desktop/agent-loop.mjs";
import { locateSpeech, readSpeech } from "../desktop/transcript-view.mjs";

const model = modelName.parse(process.env.CLAWCUT_EVAL_MODEL ?? "qwen3:14b");
const repeats = z.coerce
  .number()
  .int()
  .min(1)
  .max(20)
  .parse(process.env.CLAWCUT_EVAL_RUNS ?? 1);
const mode = z
  .enum(["default", "none", "compare"])
  .parse(process.env.CLAWCUT_EVAL_REASONING ?? "compare");
const project = projectSchema.parse({
  ...empty("Synthetic"),
  assets: [
    {
      id: "a0",
      name: "Demo.mp4",
      path: "media/a0.mp4",
      kind: "video",
      audio: true,
      peaks: [],
      frames: 600,
      width: 1920,
      height: 1080,
    },
  ],
  clips: [
    {
      id: "c0",
      asset: "a0",
      track: "video",
      start: 0,
      offset: 30,
      frames: 540,
      muted: false,
      fade: false,
      layout: "fit",
    },
  ],
});
const plan = compile(project);
const words = [
  [2000, "daisies"],
  [4000, "release"],
  [4400, "checklist"],
  [9000, "daisies"],
].map(([start, text]) => ({ text: " " + text, start, end: start + 300 }));
const cache = new Map([["a0", { chunks: new Map([[0, words]]) }]]);
const speech = {
  status: () => ({ revision: "demo" }),
  allowed: (recipient) => recipient === "local",
  locate: (search) => locateSpeech(plan, cache, search),
};
const seek = "media__seek_to_speech";
const read = "media__get_transcript";
const cases = [
  {
    question: "Find the first occurence of daisies",
    tool: seek,
    search: "daisies",
    occurrence: "first",
    frame: 30,
  },
  {
    question: "Take me to the final time I said daisies",
    tool: seek,
    search: "daisies",
    occurrence: "last",
    frame: 240,
  },
  {
    question: "Jump to where I mention release checkilst",
    tool: seek,
    search: "release checkilst",
    occurrence: "first",
    frame: 90,
    approximate: true,
  },
  { question: "How many times did I say daisies?", tool: read, search: "daisies" },
  {
    question: "Remove the part where I stumble over my explanation. Check what I said first.",
    tool: read,
  },
  {
    question: "Build a short showcase from the available footage. Check the Media library first.",
    tool: "media__list_media",
  },
  { question: "What if I removed the first two seconds? Just explain the effect.", tool: "answer" },
];
const workflows = [
  {
    question:
      "Check Media first. Build an editable sequence with a one-second title card called Launch, then two seconds from the start of Demo.mp4 and three seconds from the same source starting at ten seconds. Mute only the second shot of footage.",
    tool: "media__list_media",
    proposal: "media__propose_sequence",
    check({ shots, musicId }) {
      assert.equal(musicId, undefined);
      assert.deepEqual(
        shots.map((shot) => (shot.card ? shot : { offset: 0, muted: false, fade: false, ...shot })),
        [
          { card: "Launch", frames: 30 },
          { assetId: "a0", offset: 0, frames: 60, muted: false, fade: false },
          { assetId: "a0", offset: 300, frames: 90, muted: true, fade: false },
        ],
      );
    },
  },
  {
    question:
      "Read the timeline transcript first. Trim this clip to start at the first word of release checklist, preserve its original end, and mute it. Propose both edits together.",
    tool: read,
    proposal: "media__propose_edits",
    check({ edits }) {
      assert.equal(edits.length, 2);
      assert.deepEqual(
        edits.find((edit) => edit.op === "trim"),
        { op: "trim", id: "c0", offset: 120, frames: 450 },
      );
      assert.deepEqual(
        edits.find((edit) => edit.op === "mute"),
        { op: "mute", id: "c0", muted: true },
      );
    },
  },
];
// Repeated uses of one source. The playhead is inside the 12-second first
// clip even when the primary selection is elsewhere.
const reviewProject = projectSchema.parse({
  ...project,
  clips: [360, 240, 180].map((frames, i) => ({
    ...project.clips[0],
    id: "v" + (i + 1),
    frames,
  })),
});
const reviewQuestion =
  "Review the pacing. List only the video clip IDs in the current review scope. No edits.";
const reviews = [
  { name: "long selection", selected: "v1", expected: ["v1"] },
  { name: "multiple selections", selected: "v3", batch: ["v2", "v3"], expected: ["v2", "v3"] },
  {
    name: "cleared selection after an earlier review",
    history: [{ question: reviewQuestion, answer: "v1" }],
    expected: ["v1", "v2", "v3"],
  },
];

const decision = z.union([planningDecision, reply]);
const transcriptStatus = () => ({
  available: true,
  status: "complete",
  version: 1,
  done: 540,
  total: 540,
});

async function choose(prompt, effort) {
  const body = modelRequest(prompt, model, false, true);
  // Exercise the same planner with and without an explicit Ollama override.
  if (effort === "none") {
    body.reasoning_effort = "none";
  } else {
    delete body.reasoning_effort;
  }
  const response = await fetch("http://127.0.0.1:11434/v1/chat/completions", {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(270_000),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  assert(response.ok, "Ollama HTTP " + response.status);
  const data = await response.json();
  const text = data.choices[0].message.content;
  const value = JSON.parse(text.replaceAll(/^```(?:json)?\s*|\s*```$/g, ""));
  const parsed = decision.safeParse(value);
  assert(parsed.success, "Invalid planner decision: " + JSON.stringify(value).slice(0, 300));
  return parsed.data;
}

function verify(expected, choice) {
  assert.equal(choice.tool ?? "answer", expected.tool);
  if (!choice.tool) {
    assert.deepEqual(choice.edits, []);
    return;
  }
  const args = choice.arguments;
  if (expected.tool === read && expected.proposal) {
    assert([undefined, "release checklist"].includes(args.search?.toLowerCase()));
  } else {
    assert.equal(args.search?.toLowerCase(), expected.search);
  }
  if (choice.tool === seek) {
    assert.equal(args.occurrence ?? "first", expected.occurrence);
    const match = findTimelineSpeech(speech, "demo", "local", args);
    assert.equal(match.frame, expected.frame);
    assert.equal(match.approximate, expected.approximate ?? false);
  } else if (choice.tool === read) {
    assert.equal(args.assetId, undefined);
    assert.equal(args.offset ?? 0, 0);
    assert.equal(args.start ?? 0, 0);
    assert((args.end ?? 540) >= 540);
  } else {
    assert.equal(args.offset ?? 0, 0);
  }
}

// Grade the model's answer, not just the scope sent to it. Allow a state
// read, but never dispatch a model-generated edit in a live evaluation.
async function evaluateReview(example, effort, sample, turn) {
  const { selected, batch, history, expected } = example;
  const question = reviewQuestion;
  const memory = chatContext(reviewProject, history ?? [], question);
  const prompt = context(
    reviewProject,
    question,
    100,
    selected,
    memory,
    undefined,
    undefined,
    batch,
  );
  let readState = false;
  const result = await runEditorAgent(
    prompt,
    {
      project: reviewProject,
      selected,
      batch,
      question,
      memory,
      signal: new AbortController().signal,
    },
    {
      status() {},
      async ask(input) {
        const choice = await choose(input, effort);
        if (choice.tool) {
          assert.equal(choice.tool, "media__get_editor_state");
          assert.equal(readState, false, "Repeated state read");
          readState = true;
          return { agentCall: choice };
        }
        assert.deepEqual(choice.edits, []);
        sample.tool = true;
        return choice;
      },
    },
  );
  turn.diagnostic(result.answer);
  const ids = result.answer.match(/\bv\d+\b/g) ?? [];
  assert.deepEqual(ids.toSorted(), expected);
}

// Let the real broker build the next prompt from the validated read. Stop before
// dispatching any proposal, including unexpected tools and generated programs.
async function evaluate(example, effort, sample, turn) {
  const { question } = example;
  const prompt = context(project, question, 0, "c0");
  let steps = 0;
  await runEditorAgent(
    prompt,
    { project, selected: "c0", question, signal: new AbortController().signal },
    {
      status() {},
      labelsAllowed: true,
      transcriptStatus,
      transcript: (args) => readSpeech(plan, project.assets, cache, args),
      async ask(input) {
        const choice = await choose(input, effort);
        steps++;
        turn.diagnostic(choice.tool ? JSON.stringify(choice) : "answer");
        if (steps === 1) {
          sample.tool = !example.proposal && (choice.tool ?? "answer") === example.tool;
          verify(example, choice);
          if (example.proposal) {
            return { agentCall: choice };
          }
        } else {
          sample.tool = choice.tool === example.proposal;
          assert.equal(choice.tool, example.proposal);
          example.check(choice.arguments);
        }
        return { answer: "Evaluation complete", edits: [] };
      },
    },
  );
  assert.equal(steps, example.proposal ? 2 : 1);
}

for (const [suite, examples, score] of [
  ["decisions", cases, evaluate],
  ["workflows", workflows, evaluate],
  ["review scope", reviews, evaluateReview],
]) {
  await test("Local planner " + suite + " with " + model, async (t) => {
    assert((await localModels()).includes(model), "Choose an installed local Ollama model");
    const modes = mode === "compare" ? ["none", "default"] : [mode];
    const samples = Object.fromEntries(modes.map((m) => [m, []]));
    for (let run = 0; run < repeats; run++) {
      for (const [i, example] of examples.entries()) {
        for (const effort of (i + run) % 2 ? modes.toReversed() : modes) {
          await t.test(
            [effort, run + 1, example.name ?? example.question].join(" · "),
            async (turn) => {
              const sample = { tool: false, pass: false };
              samples[effort].push(sample);
              const start = performance.now();
              try {
                await score(example, effort, sample, turn);
                sample.pass = true;
              } finally {
                sample.ms = Math.round(performance.now() - start);
                turn.diagnostic(sample.ms + " ms");
              }
            },
          );
        }
      }
    }
    for (const [effort, rows] of Object.entries(samples)) {
      const times = rows.map((r) => r.ms).sort((a, b) => a - b);
      const n = times.length;
      const median = (times[Math.floor((n - 1) / 2)] + times[Math.floor(n / 2)]) / 2;
      const tools = rows.filter((r) => r.tool).length;
      const passed = rows.filter((r) => r.pass).length;
      const p95 = times[Math.ceil(n * 0.95) - 1];
      t.diagnostic(
        `${effort} · tool ${tools}/${n} · all checks ${passed}/${n} · median ${median} ms · p95 ${p95} ms`,
      );
    }
  });
}
