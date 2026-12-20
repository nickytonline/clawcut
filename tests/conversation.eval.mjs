// Opt-in raw model eval. Only synthetic JSON goes to local Ollama. Never
// execute a tool or pass a decision through the editor's replay protection.
import assert from "node:assert/strict";
import test from "node:test";
import { apply, chatContext, context, empty, prepareReply, projectSchema } from "../out/model.js";
import { toolName } from "../desktop/media-mcp.mjs";
import { localModels, modelRequest, parseLocalDecision } from "../desktop/openclaw.mjs";

const model = "qwen3:14b";
const project = projectSchema.parse({
  ...empty("Synthetic"),
  assets: [
    {
      id: "a0",
      name: "Demo.mp4",
      path: "media/a0.mp4",
      kind: "video",
      frames: 600,
      width: 1920,
      height: 1080,
      audio: true,
      peaks: [],
    },
  ],
  clips: [
    {
      id: "c0",
      asset: "a0",
      track: "video",
      frames: 600,
      offset: 0,
      start: 0,
      layout: "fit",
      muted: false,
      fade: false,
    },
  ],
});
const trim = { op: "trim", id: "c0", offset: 150, frames: 450 };
const { changes } = prepareReply(project, { answer: "Review this trim.", edits: [trim] });
const trimmed = apply(project, [trim]);

await test("Qwen conversation decisions", { timeout: 600_000 }, async (t) => {
  for (const [question, outcome, expected] of [
    ["How long is the selected clip now?", "applied", /\b15(?:\.0+)?\s*(?:seconds?|s)\b/i],
    ["How does the pacing feel?", "applied"],
    ["What if I removed another five seconds?", "applied"],
    ["How long is it after undo?", "undone", /\b20(?:\.0+)?\s*(?:seconds?|s)\b/i],
    ["What did I dismiss?", "dismissed"],
    ["Mute it.", "applied", "mute"],
  ]) {
    await t.test(question, async (turn) => {
      const live = outcome === "applied" ? trimmed : project;
      const history = [
        {
          chatId: "legacy",
          model,
          question: "Cut five seconds from the beginning.",
          answer: "Review this trim.",
          review: { request: "one", outcome, changes },
        },
      ];
      const decision = await decide(turn, live, question, "c0", history);
      assert.deepEqual(
        decision.edits,
        expected === "mute" ? [{ op: "mute", id: "c0", muted: true }] : [],
      );
      if (expected && expected !== "mute") {
        assert.match(decision.answer, expected);
      }
    });
  }
});

async function decide(turn, live, question, selected, history) {
  assert((await localModels()).includes(model), "Start Ollama and run ollama pull " + model);
  const prompt = context(live, question, 0, selected, chatContext(live, history));
  const response = await fetch("http://127.0.0.1:11434/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(90_000),
    body: JSON.stringify(modelRequest(prompt, model)),
  });
  assert(response.ok, "Ollama HTTP " + response.status);
  const data = await response.json();
  const content = data.choices[0].message.content;
  turn.diagnostic(content);
  return parseLocalDecision(JSON.parse(content), question);
}

await test("Qwen targets the new voice selection instead of the previous video", async (turn) => {
  const live = projectSchema.parse({
    ...trimmed,
    assets: [
      ...trimmed.assets,
      {
        ...project.assets[0],
        id: "a1",
        name: "Speech.wav",
        path: "media/a1.wav",
        kind: "audio",
        width: 0,
        height: 0,
      },
    ],
    clips: [...trimmed.clips, { ...project.clips[0], id: "c1", asset: "a1", track: "voice" }],
  });
  const history = [
    {
      chatId: "legacy",
      model,
      question: "Cut five seconds from the beginning.",
      answer: "Review this trim.",
      review: { request: "one", outcome: "applied", changes },
    },
  ];
  const decision = await decide(turn, live, "Trim the dead air for this.", "c1", history);
  assert.deepEqual(decision, { tool: toolName, arguments: { clipId: "c1", mode: "edge_silence" } });
});
