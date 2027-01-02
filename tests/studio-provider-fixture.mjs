// Stateless OpenClaw CLI contract. This process has no account or network.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
const args = process.argv.slice(2);
const home = process.cwd();
const chat = path.basename(home) === "chatgpt";
const provider = chat ? "openai" : "github-copilot";
const profile = chat ? "openai:clawcut" : "github-copilot:github";
assert.equal(process.env.HOME, home);
assert.equal(process.env.OPENCLAW_HOME, home);
assert.equal(process.env.OPENCLAW_CONFIG_PATH, path.join(home, "openclaw.json"));
assert.equal(process.env.OPENCLAW_STATE_DIR, path.join(home, "state"));
for (const key of [
  "CLAWCUT_PROJECT",
  "CLAWCUT_SESSION",
  "OPENAI_API_KEY",
  "GITHUB_TOKEN",
  "NODE_OPTIONS",
])
  assert.equal(process.env[key], undefined);

const type = chat ? "oauth" : "token";
if (args[0] === "models") {
  assert.deepEqual(args, ["models", "auth", "list", "--provider", provider, "--json"]);
  const saved = fs.existsSync("wrong") ? "api-key" : type;
  console.log(JSON.stringify({ profiles: [{ id: profile, provider, type: saved }] }));
} else {
  const model = "gpt-5.6";
  assert.deepEqual(args, [
    "infer",
    "model",
    "run",
    "--local",
    "--model",
    provider + "/" + model,
    "--prompt-stdin",
    "--json",
  ]);
  const input = fs.readFileSync(0, "utf8");
  assert.doesNotMatch(input, /untrusted guest text|Private name|CLAWCUT_PROJECT|project\.json/);
  const context = JSON.parse(input.split("\n\n").at(-1));
  assert.doesNotMatch(input, /private\.mp4|media\/|remembered|skillStamp/);
  let result;
  if (context.question === "What is in Media?") {
    assert.equal(context.duration, 0);
    assert.equal(context.names, undefined);
    assert.equal(context.mediaCount, 1);
    if (context.observations.length === 0) {
      assert.doesNotMatch(input, /Overview/);
      result = { tool: "media__list_media", arguments: { offset: 0 } };
    } else {
      const [page] = context.observations;
      assert.equal(page.tool, "list_media");
      const [asset] = page.assets;
      assert.equal(asset.id, "a");
      assert.equal(asset.path, undefined);
      result = { answer: asset.name ?? "No labels", edits: [] };
    }
  } else {
    assert.equal(context.question, "Switch this cut to portrait");
    assert.equal(context.duration, 60);
    assert.doesNotMatch(input, /Private label|private\.png/);
    assert.deepEqual(context.reference, {
      id: "traffic",
      kind: "image",
      frames: 120,
      width: 1280,
      height: 720,
      audio: false,
      clipIds: ["referral"],
    });
    assert.deepEqual(context.previousActions, [
      { turn: 1, outcome: "undone", changes: [{ description: "Switch to portrait" }] },
    ]);
    assert.deepEqual(context.conversation, [
      { turn: 2, user: "Which layout?", assistant: "Landscape." },
    ]);
    assert.equal(context.memory, undefined);
    assert.equal(context.priorTrim, undefined);
    fs.appendFileSync("requests", provider + "\n");
    result = { answer: "Review portrait", edits: [{ op: "portrait", portrait: true }] };
  }
  const text = JSON.stringify(result);
  console.log(
    JSON.stringify({
      ok: true,
      capability: "model.run",
      transport: "local",
      provider,
      model,
      outputs: [{ text }],
    }),
  );
}
