// Opt-in evaluation of the production prompt. No website or project is accessed.
import assert from "node:assert/strict";
import test from "node:test";
import { localModels, modelRequest } from "../desktop/openclaw.mjs";
import { webIntent } from "../out/domains.js";

const model = process.env.CLAWCUT_EVAL_MODEL ?? "qwen3:8b";
const discover = "media__discover_web_assets";
await test("Web tool selection with " + model, async (t) => {
  assert((await localModels()).includes(model), "Choose an installed local Ollama model");
  for (const [question, tool] of [
    ["grab all the images from the main page of nickyt.co", discover],
    ["Pull the pictures off example.com", discover],
    ["What media does example.com have?", discover],
    ["What's example.com about?", "media__fetch_webpage"],
    ["Add this photo https://example.com/a.png to Media", "media__import_web_asset"],
    ["Add a title card that says example.com", "none"],
  ]) {
    await t.test(question, async () => {
      const { prompt } = webIntent(question);
      const response = await fetch("http://127.0.0.1:11434/v1/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(90_000),
        body: JSON.stringify(modelRequest(prompt, model)),
      });
      assert(response.ok, "Ollama HTTP " + response.status);
      const data = await response.json();
      assert.deepEqual(JSON.parse(data.choices[0].message.content), { tool, arguments: {} });
    });
  }
});
