import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { makeAnimation } from "../desktop/animation.mjs";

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
        "def camera(t): return (1+0.12*t,0.06*t,0,0)\ndef sound(seconds): return 0.1*np.sin(440*seconds)",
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
