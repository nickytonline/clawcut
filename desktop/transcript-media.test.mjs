import { expect, it } from "vite-plus/test";
import { createHash } from "node:crypto";
import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { compile } from "../out/model.js";
import { python } from "./python.mjs";
import { whisperEngine } from "./transcript-engine.mjs";
import { exportSpeech, readSpeech } from "./transcript-view.mjs";

const run = promisify(execFile);
const signal = (value) => Math.abs(value) > 500;

async function fixture(t, live) {
  const root = await fs.mkdtemp(path.join(tmpdir(), "cut-"));
  t.onTestFinished(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, "media"));
  const asset = {
    id: "take",
    path: "media/take.mp4",
    frames: 150,
    kind: "video",
    audio: true,
    width: 320,
    height: 180,
  };
  const audio = path.join(root, "speech.flac");
  if (live) {
    // Use the same spoken sample as Whisper's own tests on every host.
    // GitHub's file server sometimes returns a temporary 503. The delay doubles
    // from one second, so seven retries wait about two minutes.
    await run(
      "curl",
      [
        "-fsSL",
        "--retry",
        "7",
        "--max-time",
        "30",
        "-o",
        audio,
        "https://raw.githubusercontent.com/openai/whisper/31243bad24cc746f07d4c8bfdd2d974872cb1803/tests/jfk.flac",
      ],
      { signal: t.signal },
    );
    const sample = await fs.readFile(audio);
    expect(createHash("sha256").update(sample).digest("hex")).toBe(
      "63a4b1e4c1dc655ac70961ffbf518acd249df237e5a0152faae9a4a836949715",
    );
  }
  execFileSync("ffmpeg", [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "color=blue:s=320x180:r=30:d=5",
    ...(live
      ? ["-i", audio, "-af", "adelay=500:all=1"]
      : ["-f", "lavfi", "-i", "sine=frequency=880:duration=0.5", "-af", "adelay=1000:all=1,apad"]),
    "-t",
    "5",
    "-c:v",
    "libx264",
    "-c:a",
    "aac",
    path.join(root, asset.path),
  ]);
  const take = {
    id: "take1",
    track: "video",
    asset: asset.id,
    offset: 0,
    frames: 150,
    layout: "fit",
    fade: false,
  };
  const title = {
    id: "intro",
    track: "video",
    card: "Demo",
    offset: 0,
    frames: 60,
    layout: "fit",
    fade: false,
  };
  const worker = (_, job) =>
    JSON.parse(
      execFileSync(python, ["-B", "backend/media.py", root], {
        input: JSON.stringify(job),
        encoding: "utf8",
        timeout: 90_000,
      }),
    );
  const words = live
    ? await whisperEngine({}, worker).transcribe(asset, 0)
    : [{ text: " Deployment", start: 1000, end: 1500 }];
  expect(words, "Install Whisper and cache base.pt for the live test").not.toBeNull();
  const cache = new Map([[asset.id, { chunks: new Map([[0, words]]) }]]);
  const project = {
    assets: [asset],
    markers: [],
    clips: [title, { ...take, offset: 15, frames: 135 }, { ...take, id: "muted", muted: true }],
  };
  const plan = { ...compile(project), width: 320, height: 180 };
  const term = live ? "americans" : "deployment";
  const search = (query) =>
    readSpeech(plan, project.assets, cache, { search: term, ...query }).phrases;
  const speech = exportSpeech(plan, cache);
  expect(speech).toHaveLength(1);
  const options = { fps: 30, formats: ["srt", "vtt", "txt"], source: "audio" };
  const { version } = worker({}, { op: "export", project, plan, speech, options });
  const file = (format) => path.join(root, "exports", version, "video." + format);
  for (const format of options.formats) {
    expect((await fs.readFile(file(format), "utf8")).toLowerCase()).toContain(term);
  }
  return { file, search, speech, words };
}

it("locates a cue in the actual mix after a trim, a move and a muted repeat", async (t) => {
  // A signal at 1s moves to 2.5s after a half-second trim and two-second intro.
  const { search, file } = await fixture(t, false);
  expect(search({ assetId: "take" })).toMatchObject([{ start: 30, end: 45 }]);
  expect(search()).toMatchObject([{ clipId: "take1", start: 75, end: 90 }]);
  expect(search({ end: 75 })).toEqual([]);
  const pcm = execFileSync("ffmpeg", [
    "-v",
    "error",
    "-i",
    file("mp4"),
    "-ac",
    "1",
    "-ar",
    "16000",
    "-f",
    "s16le",
    "pipe:1",
  ]);
  const samples = new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length / 2);

  expect(Math.round((samples.findIndex(signal) * 30) / 16_000)).toBe(75);
  expect(Math.round((samples.findLastIndex(signal) * 30) / 16_000)).toBe(90);
  expect(await fs.readFile(file("srt"), "utf8")).toContain("00:00:02,500 --> 00:00:03,000");
  expect(await fs.readFile(file("vtt"), "utf8")).toContain("00:00:02.500 --> 00:00:03.000");
}, 20_000);

it.runIf(process.env.CLAWCUT_TEST_WHISPER === "1")(
  "finds real local Whisper speech in an edited video",
  async (t) => {
    const { search, words, speech } = await fixture(t, true);
    const source = words.find((w) => /americans/i.test(w.text));
    expect(source.start).toBeGreaterThan(1800);
    expect(source.start).toBeLessThan(3600);
    const edited = speech[0].words.find((w) => /americans/i.test(w.word));
    expect(edited.start).toBeCloseTo(source.start / 1000 + 1.5, 3);
    expect(
      search({ start: Math.floor(edited.start * 30), end: Math.ceil(edited.end * 30) }),
    ).toMatchObject([
      {
        clipId: "take1",
        matchStart: Math.floor(edited.start * 30),
        matchEnd: Math.ceil(edited.end * 30),
      },
    ]);
    expect(search({ start: 195 })).toEqual([]);
  },
  300_000,
);
