// Run from the repository root after creating the synthetic media fixture.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { writeFileSync, readFileSync } from "node:fs";
import { timedWords } from "../../desktop/transcript-engine.mjs";
import { exportSpeech, locateSpeech, readSpeech } from "../../desktop/transcript-view.mjs";
import { recognizeDesktop } from "./native.mjs";
import { python } from "../../desktop/python.mjs";

const reportLine = (line) => process.stdout.write(line + "\n");
const dir = ".clawcut/tmp/";
const mode = process.argv[2];
assert(
  ["desktop", "cuda", "vulkan", "cli", "cpu", "metal", "browser", "webgpu", "resident"].includes(
    mode,
  ),
);
const trial = process.argv.includes("--trial");
assert(!trial || ["desktop", "cuda", "vulkan", "cpu", "metal", "browser"].includes(mode));
const variant = trial ? "trial-" : "";
const take = execFileSync("ffmpeg", [
  "-v",
  "error",
  "-i",
  dir + "take.mp4",
  "-ac",
  "1",
  "-ar",
  "16000",
  "-f",
  "f32le",
  "pipe:1",
]);
const silence = (ms) => Buffer.alloc(ms * 64);
const repeated = Buffer.concat([take, silence(1500), take]);
// One sentence straddles 120 s. The next starts at 121 s.
// Each window gets 1 s of overlap, matching backend/media.py.
const source = Buffer.concat([silence(117_000), take, silence(4000 - take.length / 64), take]);
const cases = {
  cold: take,
  warm: take,
  repeat: repeated,
  silent: silence(5000),
  first: source.subarray(0, 121_000 * 64),
  last: source.subarray(119_000 * 64),
};
// Vary the pause between utterances while retaining a known word count.
const stress = process.argv.includes("--stress");
if (stress) {
  const dense = silence(120_000);
  for (let i = 0; i < 24; i++) {
    take.copy(dense, (5000 * i + 200 * (i % 4)) * 64);
  }
  Object.assign(cases, { dense, again: dense, third: dense });
}
const logFile = dir + variant + mode + (stress ? "-stress" : "") + ".json";
const report = {};
if (process.argv.includes("--replay")) {
  Object.assign(report, JSON.parse(readFileSync(logFile, "utf8")));
} else if (mode === "browser" || mode === "webgpu") {
  for (const [name, pcm] of Object.entries(cases)) {
    writeFileSync(dir + name + ".pcm", pcm);
  }
  const output = execFileSync(
    "node_modules/.bin/electron",
    [
      "experiments/whisper/browser.mjs",
      mode === "webgpu" ? "webgpu" : variant + "web",
      ...Object.keys(cases),
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], timeout: 360_000 },
  );
  Object.assign(report, JSON.parse(output.trim().split("\n").at(-1)));
} else if (mode !== "resident" && mode !== "cli") {
  const results = await recognizeDesktop(Object.values(cases), mode, trial);
  for (const [index, name] of Object.keys(cases).entries()) {
    report[name] = results[index];
  }
  reportLine("Native backends " + [...new Set(results.map((r) => r.backend))].join(", "));
} else {
  const worker =
    mode === "resident"
      ? spawn(process.env.WHISPER_PYTHON || "python3", ["-m", "experiments.whisper.resident"], {
          stdio: ["pipe", "pipe", "inherit"],
          timeout: 360_000,
        })
      : null;
  const lines = worker && createInterface({ input: worker.stdout })[Symbol.asyncIterator]();
  try {
    for (const [name, pcm] of Object.entries(cases)) {
      const header = Buffer.alloc(4);
      header.writeUInt32LE(pcm.length / 4);
      const start = performance.now();
      let raw;
      if (worker) {
        worker.stdin.write(header);
        worker.stdin.write(pcm);
        const response = await lines.next();
        assert(!response.done, "recognizer exited before replying");
        raw = JSON.parse(response.value);
      } else {
        raw = JSON.parse(
          execFileSync(python, ["-m", "experiments.whisper.baseline"], {
            input: pcm,
            timeout: 120_000,
          }),
        );
      }
      report[name] = { ms: Math.round(performance.now() - start), raw };
    }
  } finally {
    worker?.stdin.end();
  }
}
if (!process.argv.includes("--replay")) {
  writeFileSync(logFile, JSON.stringify(report, null, 2));
}

function words(name, origin = 0, first = 0, last = Infinity) {
  // A window may include a partial final millisecond. Preserve the raw
  // observations separately so clamping never hides a timing regression.
  const endMs = Math.ceil(cases[name].length / 64);
  return timedWords.parse(
    report[name].raw
      .map((w) => ({
        start: w.start + origin,
        end: Math.min(endMs, w.end) + origin,
        text: w.text,
      }))
      .filter(
        (w) =>
          w.text.trim() &&
          w.text.trim() !== "[BLANK_AUDIO]" &&
          w.start < w.end &&
          (w.start + w.end) / 2 >= first &&
          (w.start + w.end) / 2 < last,
      ),
  );
}
const asset = { id: "take", frames: 150 };
const clip = {
  asset: "take",
  id: "demo",
  track: "video",
  audio: true,
  offset: 15,
  start: 60,
  frames: 135,
};
const plan = { clips: [clip], duration: 195 };
const cache = new Map([["take", { chunks: new Map([[0, words("warm")]]) }]]);
const search = "deployment";
const hits = locateSpeech(plan, cache, search).frames;
const literal = readSpeech(plan, [asset], cache, { search }).phrases;
const speech = exportSpeech(plan, cache);
const boundary = [...words("first", 0, 0, 120_000), ...words("last", 119_000, 120_000)];
const mentions = (ws) => ws.filter((w) => /deployment/i.test(w.text));
const target = mentions(words("warm"))[0];
reportLine(
  JSON.stringify(
    {
      mode,
      times: Object.values(report).map((x) => x.ms),
      target,
      hits,
      repeat: mentions(words("repeat")),
      silent: words("silent"),
      boundary,
      rawLast: report.warm.raw.at(-1),
    },
    null,
    2,
  ),
);
assert(target);
assert.deepEqual(hits, [45 + Math.floor((target.start * 30) / 1000)]);
assert.equal(literal[0].matchStart, hits[0]);
assert.equal(
  speech[0].words.find((w) => /deployment/i.test(w.word)).start,
  (target.start + 1500) / 1000,
);
const repeatedPlan = {
  duration: 330,
  clips: [
    { ...clip, offset: 0, start: 0, frames: 150 },
    { ...clip, id: "repeat", offset: 0, start: 180, frames: 150 },
  ],
};
assert.deepEqual(locateSpeech(repeatedPlan, cache, search).frames, [hits[0] - 45, hits[0] + 135]);
assert.equal(exportSpeech(plan, new Map()), undefined);
assert.equal(
  exportSpeech({ ...plan, clips: [clip, { ...clip, track: "music" }] }, cache),
  undefined,
);
assert.equal(
  exportSpeech({ ...plan, clips: [clip, { ...clip, track: "voice" }] }, cache),
  undefined,
);
execFileSync(
  python,
  [
    "-c",
    String.raw`
from backend import captions
from pathlib import Path
import json,sys,tempfile
with tempfile.TemporaryDirectory() as tmp:
    path=Path(tmp)/"video.mp4"
    formats=["srt","vtt","txt"]
    captions.write_files(path,dict(speech=json.load(sys.stdin),plan=dict(duration=195,fps=30),
                         options=dict(source="audio",formats=formats)),None)
    for fmt in formats:
        assert "deployment" in path.with_suffix("."+fmt).read_text().lower()
`,
  ],
  { input: JSON.stringify(speech) },
);
reportLine("Edited seek and cached caption checks passed");
const defects = [];
if (stress) {
  for (const name of ["dense", "again", "third"]) {
    const longPlan = { duration: 3600, clips: [{ ...clip, offset: 0, start: 0, frames: 3600 }] };
    const windowCache = new Map([["take", { chunks: new Map([[0, words(name)]]) }]]);
    const found = locateSpeech(longPlan, windowCache, search).frames.length;
    const offsets = mentions(report[name].raw)
      .map((w, i) => Math.abs(w.start - (5000 * i + 200 * (i % 4) + 2620)))
      .sort((a, b) => a - b);
    // Compare to the CLI's measured 2620 ms on the standalone take.
    const medianDeltaMs = offsets.length === 24 ? (offsets[11] + offsets[12]) / 2 : undefined;
    const untimed = report[name].raw.filter((w) => w.text.trim() && w.start >= w.end).length;
    reportLine(
      JSON.stringify({ name, ms: report[name].ms, found, expected: 24, untimed, medianDeltaMs }),
    );
    if (found !== 24) {
      defects.push(name + " count mismatch");
    }
  }
}
const openings = words("repeat").filter((w) => w.text.trim().toLowerCase() === "this");
if (trial) {
  assert.equal(openings.length, 2, "segment start regression");
}
if (openings.length !== 2) {
  defects.push("missing repeated opening");
}
const muted = { ...clip, audio: false };
assert.deepEqual(locateSpeech({ ...plan, clips: [muted] }, cache, search).frames, []);
if (mentions(words("repeat")).length !== 2) {
  defects.push("missing repeated word");
}
if (mentions(boundary).length !== 2) {
  defects.push("missing boundary word");
}
if (words("silent").length) {
  defects.push("speech during digital silence");
}
for (const [name, { raw }] of Object.entries(report)) {
  const overshoot = Math.max(
    0,
    ...raw
      .filter((w) => w.text.trim() && w.text.trim() !== "[BLANK_AUDIO]")
      .map((w) => w.end - Math.ceil(cases[name].length / 64)),
  );
  if (overshoot) {
    defects.push(name + " ends " + overshoot + " ms past the audio");
  }
  const zero = raw.filter((w) => w.text.trim() && w.start >= w.end);
  if (zero.length) {
    defects.push(name + " has untimed words: " + zero.map((w) => w.text).join(""));
  }
}
reportLine("Quality gaps " + JSON.stringify(defects));
if (process.argv.includes("--strict")) {
  assert.deepEqual(defects, []);
}
