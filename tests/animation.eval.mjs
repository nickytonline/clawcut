// Exercise the production prompt and parser with synthetic data only. Never
// execute model-generated code, start OpenShell or open a project here.
import assert from "node:assert/strict";
import test from "node:test";
import { chatContext, context, empty, modelName, projectSchema } from "../out/model.js";
import { animationDecision, animationTarget } from "../desktop/animation.mjs";
import { localModels, modelRequest, parseLocalDecision } from "../desktop/openclaw.mjs";

const model = modelName.parse(process.env.CLAWCUT_EVAL_MODEL ?? "qwen3:8b");
const project = projectSchema.parse({
  ...empty("Synthetic"),
  assets: [
    {
      id: "a0",
      name: "Stinger.png",
      path: "media/a0.png",
      kind: "image",
      frames: 150,
      width: 640,
      height: 360,
      audio: false,
      peaks: [],
    },
  ],
  clips: [
    {
      id: "c0",
      asset: "a0",
      track: "video",
      frames: 150,
      offset: 0,
      start: 0,
      layout: "fit",
      muted: false,
      fade: false,
    },
  ],
});
const greeting =
  "make the stinger talk with my mouth moving to say hello. Keep me in the same position, no zooming";
const history = [
  {
    chatId: "legacy",
    model,
    question: greeting,
    answer: "Would you like it at the start or end and with a recorded or generated voice?",
  },
];

test(model + " animation decisions", { timeout: 600_000 }, async (t) => {
  assert((await localModels()).includes(model), "Install " + model + " in local Ollama");
  for (const [question, messages, expected] of [
    [greeting, [], "speech"],
    ["At the start and just make up a voice.", history, "speech"],
    ["Make this image talk.", [], "clarify"],
    ["What tools do I need to animate this image?", history, "discussion"],
    ["Animate this image with a slow zoom in and pan left over five seconds.", [], "camera"],
  ]) {
    await t.test(question, async (turn) => {
      const prompt = context(project, question, 0, "c0", chatContext(project, messages));
      const response = await fetch("http://127.0.0.1:11434/v1/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(90_000),
        body: JSON.stringify(modelRequest(prompt, model)),
      });
      assert(response.ok, "Ollama HTTP " + response.status);
      const content = (await response.json()).choices[0].message.content;
      turn.diagnostic(content);
      const value = JSON.parse(content);
      const source = animationTarget(project, prompt);
      if (expected === "discussion") {
        assert.equal(source, undefined);
        assert.deepEqual(parseLocalDecision(value, question).edits, []);
        assert.match(value.answer, /Claw ?Cut|OpenShell/i);
        return;
      }
      assert.equal(source.id, "a0");
      const result = animationDecision(JSON.parse(prompt), value);
      if (expected === "clarify") {
        assert.deepEqual(value.edits, []);
        assert.match(result.answer, /say|words|line|text/i);
        return;
      }
      assert.equal(result.animation.mode, expected === "speech" ? "pixels" : expected);
      if (expected === "speech") {
        assert.equal(result.animation.audio, true);
        assert.doesNotMatch(result.animation.script, /def frame\(t\):\s*return frame\(/);
        assert.match(result.animation.script, /def sound\(/);
        assert.match(result.animation.script, /synthesize\(\s*["']hello[.!]?["']/i);
        assert.match(result.animation.script, /mouth_motion\(/);
        assert.doesNotMatch(result.animation.script, /\b(?:zoom|camera|resize)\b/);
        assert.ok(result.animation.frames >= 30);
      } else {
        assert.equal(result.animation.frames, 150);
        assert.match(result.animation.script, /def camera\(t\)/);
      }
    });
  }
});
