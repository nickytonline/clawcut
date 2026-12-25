import { expect, it } from "vite-plus/test";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { compile } from "../out/model.js";
import { python } from "./python.mjs";
import { whisperEngine } from "./transcript-engine.mjs";
import { exportSpeech, readSpeech } from "./transcript-view.mjs";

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
  const audio = path.join(root, "voice.aiff");
  if (live) {
    execFileSync("/usr/bin/say", [
      "-r",
      "175",
      "-o",
      audio,
      "This is the first take. We have just finished the deployment.",
    ]);
  }
  execFileSync("ffmpeg", [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "color=blue:s=320x180:r=30:d=5",
    ...(live
      ? ["-i", audio]
      : ["-f", "lavfi", "-i", "sine=frequency=880:duration=0.5", "-af", "adelay=1000:all=1,apad"]),
    "-t",
    "5",
    "-c:v",
    "libx264",
    "-c:a",
    "aac",
    path.join(root, asset.path),
  ]);
  if (live && process.env.CLAWCUT_WHISPER_POC === "1") {
    await fs.mkdir(".clawcut/tmp", { recursive: true });
    await fs.copyFile(path.join(root, asset.path), ".clawcut/tmp/take.mp4");
  }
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
  const search = (query) =>
    readSpeech(plan, project.assets, cache, { search: "deployment", ...query }).phrases;
  const speech = exportSpeech(plan, cache);
  expect(speech).toHaveLength(1);
  const options = { fps: 30, formats: ["srt", "vtt", "txt"], source: "audio" };
  const { version } = worker({}, { op: "export", project, plan, speech, options });
  const file = (format) => path.join(root, "exports", version, "video." + format);
  for (const format of options.formats) {
    expect(await fs.readFile(file(format), "utf8")).toMatch(/deployment/i);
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
    const source = words.find((w) => /deployment/i.test(w.text));
    expect(source.start).toBeGreaterThan(1800);
    expect(source.start).toBeLessThan(3600);
    const edited = speech[0].words.find((w) => /deployment/i.test(w.word));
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
  120_000,
);
