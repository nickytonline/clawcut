import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { makeAnimation } from "../desktop/animation.mjs";
import { renderComposition } from "../desktop/composition.mjs";
import { empty } from "../out/model.js";
import { python } from "../desktop/python.mjs";

test("offline camera and custom frames yield validated movies with the requested duration", async (t) => {
  const tmp = await fs.mkdtemp(path.join(tmpdir(), "clawcut-live-"));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const file = path.join(tmp, "test.png");
  execFileSync("ffmpeg", [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "testsrc2=size=640x360",
    "-frames:v",
    "1",
    file,
  ]);
  for (const job of [
    {
      mode: "camera",
      frames: 150,
      audio: true,
      script:
        "def camera(t): return (0.15+0.6*t,-t,0,0)\ndef sound(seconds): return 0.1*np.sin(440*seconds)",
    },
    {
      mode: "pixels",
      frames: 3,
      audio: false,
      script:
        "import tempfile, cv2, os\nassert tempfile.gettempdir() == os.getcwd() == '/sandbox/work'\ndef frame(t): return Image.blend(source, Image.new('RGB',source.size,'black'), t)",
    },
  ]) {
    const { preview, bytes } = await makeAnimation(
      process.env.CLAWCUT_OPENSHELL ?? "openshell",
      file,
      job.mode === "pixels",
      job,
      new AbortController().signal,
    );
    t.diagnostic(JSON.stringify(preview));
    const movie = path.join(tmp, job.mode + ".mp4");
    await fs.writeFile(movie, bytes);
    const hashes = execFileSync(
      "ffmpeg",
      ["-v", "error", "-i", movie, "-an", "-f", "framehash", "-"],
      { encoding: "utf8" },
    )
      .split("\n")
      .filter((line) => line.startsWith("0,"))
      .map((line) => line.split(",").at(-1));
    assert.equal(hashes.length, job.frames);
    assert.notEqual(hashes[0], hashes.at(-1));
  }
});

test("offline speech moves the mouth, holds the camera and leaves source bytes intact", async (t) => {
  const tmp = await fs.mkdtemp(path.join(tmpdir(), "clawcut-speech-"));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const file = path.join(tmp, "face.png");
  execFileSync(process.execPath, ["desktop/python.mjs", "tests/synthetic_face.py", file]);
  const source = await fs.readFile(file);
  const render = (frames) =>
    makeAnimation(
      process.env.CLAWCUT_OPENSHELL ?? "openshell",
      file,
      false,
      {
        mode: "pixels",
        frames,
        audio: true,
        script: [
          'samples, poses = synthesize("Hello")',
          "draw = mouth_motion(source, poses)",
          "def frame(t): return draw(t)",
          "def sound(seconds): return samples",
        ].join("\n"),
      },
      new AbortController().signal,
    );
  const { preview, bytes } = await render(60);
  t.diagnostic(JSON.stringify(preview));
  assert.deepEqual(await fs.readFile(file), source);
  const movie = path.join(tmp, "hello.mp4");
  await fs.writeFile(movie, bytes);
  const decode = (...args) =>
    execFileSync("ffmpeg", ["-v", "error", "-i", movie, ...args, "-"], { maxBuffer: 5_000_000 });
  const sound = decode("-vn", "-ac", "1", "-ar", "48000", "-f", "s16le");
  const video = decode("-an", "-vf", "scale=320:180", "-pix_fmt", "gray", "-f", "rawvideo");
  const size = 320 * 180;
  assert.equal(video.length, size * 60);
  assert.ok(sound.length >= 60 * 3200);
  // Compare the decoded mouth and upper face to frame zero, allowing codec noise.
  const change = (frame, y) => {
    let total = 0;
    for (let row = y; row < y + 32; row++) {
      for (let x = 132; x < 188; x++) {
        const i = row * 320 + x;
        total += Math.abs(video[frame * size + i] - video[i]);
      }
    }
    return total / (32 * 56);
  };
  let moving = 0;
  for (let f = 0; f < 60; f++) {
    assert.ok(change(f, 48) < 2, "upper face moved");
    if (change(f, 106) > 3) {
      moving++;
      const audio = sound.subarray(Math.max(0, f - 1) * 3200, (f + 2) * 3200);
      assert.ok(
        new Int16Array(audio.buffer, audio.byteOffset, audio.length / 2).some(
          (v) => Math.abs(v) > 300,
        ),
        "motion without speech",
      );
    }
  }
  assert.ok(moving >= 3 && moving < 30, "expected a short spoken line");
  assert.ok(change(59, 106) < 2, "mouth did not return to rest");
  await assert.rejects(render(1), /complete animation/);
  execFileSync("ffmpeg", [
    "-v",
    "error",
    "-y",
    "-f",
    "lavfi",
    "-i",
    "color=black:s=640x360",
    "-frames:v",
    "1",
    file,
  ]);
  await assert.rejects(render(60), /complete animation/);
});

test("custom clip edit streams successive pictures through offline OpenShell and keeps audio", async (t) => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), "clawcut-clip-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "in.mp4");
  const ff = (...args) =>
    execFileSync("ffmpeg", ["-v", "error", ...args], { maxBuffer: 4 * 1024 * 1024 });
  ff(
    "-f",
    "lavfi",
    "-i",
    "testsrc2=size=320x180:rate=30:duration=1",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=500:sample_rate=48000:duration=1",
    "-c:a",
    "aac",
    file,
  );
  const clip = { kind: "video", frames: 8, offset: 2, fade: false, layout: "fit", audio: true };
  const { bytes } = await makeAnimation(
    process.env.CLAWCUT_OPENSHELL ?? "openshell",
    file,
    false,
    { script: "def edit(image,i):\n    image.paste((255,0,0),(0,0,120,100))\n    return image" },
    new AbortController().signal,
    undefined,
    clip,
  );
  const out = path.join(dir, "out.mp4");
  await fs.writeFile(out, bytes);
  const audio = (f, filter) => ff("-i", f, "-vn", "-af", filter, "-ac", "2", "-f", "s16le", "-");
  assert.deepEqual(audio(out, "anull"), audio(file, "atrim=start_sample=3200:end_sample=16000"));
  const data = ff(
    "-i",
    out,
    "-vf",
    "scale=320:180",
    "-an",
    "-f",
    "rawvideo",
    "-pix_fmt",
    "rgb24",
    "-",
  );
  const size = 320 * 180 * 3;
  assert.equal(data.length, size * 8);
  assert.notDeepEqual(data.subarray(0, size), data.subarray(size, size * 2));
  for (let i = 0; i < 8; i++) assert.ok(data[i * size + 12] > 230 && data[i * size + 13] < 20);
});

function worker({ root }, job) {
  return JSON.parse(
    execFileSync(python, ["-B", "backend/media.py", root], { input: JSON.stringify(job) }),
  );
}

test("a disposable multi-scene program renders a continuous review without existing media", async (t) => {
  const program = {
    scenes: [
      { name: "First", frames: 15 },
      { name: "Next", frames: 30, caption: "It's on", narration: "Let's go!" },
    ],
    audio: true,
    script: `assert start_frame == scene * 15
assert caption == ["First","It's on"][scene]
def frame(t):
    return Image.new("RGB", source.size, (int(255*t), scene*255, 0))
def sound(seconds):
    return .05*np.sin(440*2*np.pi*(seconds+start_frame/fps))`,
  };
  const draft = await renderComposition(
    process.env.CLAWCUT_OPENSHELL ?? "openshell",
    empty("Test"),
    "test",
    program,
    t.signal,
    undefined,
    worker,
  );
  assert.deepEqual(
    draft.assets.map((a) => a.frames),
    [15, 30],
  );
  const tmp = await fs.mkdtemp(path.join(tmpdir(), "clawcut-test-"));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const file = path.join(tmp, "preview.mp4");
  await fs.writeFile(file, draft.bytes);
  const info = JSON.parse(
    execFileSync("ffprobe", ["-v", "error", "-show_streams", "-of", "json", file]),
  );
  assert.equal(info.streams.find((s) => s.codec_type === "video").nb_frames, "45");
  assert.equal(info.streams.find((s) => s.codec_type === "audio").sample_rate, "48000");
});

test("OpenShell composition uses existing media and only the requested silent video range", async (t) => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "clawcut-sources-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const media = path.join(root, "media");
  await fs.mkdir(media);
  const still = path.join(media, "still.png");
  const video = path.join(media, "tone.mp4");
  const ff = (...args) => execFileSync("ffmpeg", ["-v", "error", ...args]);
  ff("-f", "lavfi", "-i", "color=red:s=320x180", "-frames:v", "1", still);
  // Black handles on either side expose an off-by-one start or end.
  ff(
    "-f",
    "lavfi",
    "-i",
    "color=black:s=320x180:r=30:d=1,drawbox=c=lime:t=fill:enable='between(n,2,3)',drawbox=c=blue:t=fill:enable='between(n,4,5)'",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=500:sample_rate=48000:duration=1",
    "-c:a",
    "aac",
    video,
  );
  const originals = () => Promise.all([fs.readFile(still), fs.readFile(video)]);
  const before = await originals();
  const project = empty("Sources");
  project.assets = ["still.png", "tone.mp4"].map((name) => {
    const relative = "media/" + name;
    const meta = worker({ root }, { op: "prepare", path: relative });
    return { ...meta, id: path.parse(name).name, path: relative, name };
  });
  assert.equal(project.assets[1].audio, true);
  const draft = await renderComposition(
    process.env.CLAWCUT_OPENSHELL ?? "openshell",
    project,
    "existing-media",
    {
      scenes: [
        { name: "Still", assetId: "still", frames: 3 },
        { name: "Excerpt", assetId: "tone", offset: 2, frames: 4 },
      ],
      audio: false,
      script: "def frame(t): return source.copy()",
    },
    t.signal,
    undefined,
    worker,
    { resolveAsset: (asset) => path.join(root, asset.path) },
  );
  assert.deepEqual(
    draft.assets.map(({ frames, audio }) => [frames, audio]),
    [
      [3, false],
      [4, false],
    ],
  );
  const preview = path.join(root, "preview.mp4");
  await fs.writeFile(preview, draft.bytes);
  const rgb = ff(
    "-i",
    preview,
    "-an",
    "-vf",
    "scale=1:1",
    "-pix_fmt",
    "rgb24",
    "-f",
    "rawvideo",
    "-",
  );
  assert.equal(rgb.length, 7 * 3);
  for (const [frame, channel] of [0, 0, 0, 1, 1, 2, 2].entries()) {
    const pixel = rgb.subarray(frame * 3, frame * 3 + 3);
    assert.ok(
      pixel.every((value, i) => (i === channel ? value > 200 : value < 50)),
      `Frame ${frame}: ${pixel}`,
    );
  }
  // The review MP4 always has a stereo bed, even for silent scenes.
  const sound = ff("-i", preview, "-vn", "-f", "s16le", "-");
  assert.ok(sound.length && sound.every((byte) => byte === 0));
  assert.deepEqual(await originals(), before);
});
