import { expect, it, vi } from "vite-plus/test";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { python } from "./python.mjs";
import { canSuspend, suspension } from "./worker-group.mjs";

// Run the real worker. Only the recognizer is replaced. Its child writes
// ticks so suspending just the CLI instead of its group would fail the test.
const whisper = `#!/usr/bin/env python3
from pathlib import Path
import os, subprocess, sys
root = Path(os.environ["XDG_CACHE_HOME"])
subprocess.run([sys.executable, "-c", """
import time
from pathlib import Path
while not Path("finish").exists():
    with open("ticks", "a") as ticks:
        ticks.write(".")
    time.sleep(0.02)
"""], cwd=root, check=True)
out = Path(sys.argv[sys.argv.index("--output_dir") + 1])
(out / "video.json").write_text('{"segments":[]}')
`;

async function start(t, group) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), "speech-control-")));
  t.onTestFinished(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, "media"));
  await fs.mkdir(path.join(root, "whisper"));
  await fs.writeFile(path.join(root, "whisper/base.pt"), "");
  await fs.mkdir(path.join(root, "bin"));
  await fs.writeFile(path.join(root, "bin/whisper"), whisper, { mode: 0o755 });
  execFileSync("ffmpeg", [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "sine=d=0.2",
    path.join(root, "media/a.wav"),
  ]);
  const child = spawn(python, ["-B", "backend/media.py", root, "--controlled"], {
    detached: true,
    stdio: ["pipe", "pipe", "pipe", "pipe"],
    env: {
      ...process.env,
      XDG_CACHE_HOME: root,
      PATH: path.join(root, "bin") + ":" + process.env.PATH,
    },
  });
  const closed = once(child, "close");
  t.onTestFinished(async () => {
    group.delete(child);
    await closed;
  });
  group.add(child);
  child.stdin.end(JSON.stringify({ op: "transcribe", path: "media/a.wav", at: 0, frames: 6 }));
  const ticks = async () => (await fs.stat(path.join(root, "ticks"))).size;
  const started = () =>
    vi.waitFor(async () => expect(await ticks()).toBeGreaterThan(0), { timeout: 5000 });
  return { root, child, closed, ticks, started };
}

it.skipIf(!canSuspend)("holds a tool and its child, then resumes the same window", async (t) => {
  const group = suspension();
  const { root, closed, ticks, started } = await start(t, group);
  await started();
  group.suspend();
  await delay(100);
  const count = await ticks();
  await delay(200);
  expect(await ticks()).toBe(count);
  group.resume();
  await vi.waitFor(async () => expect(await ticks()).toBeGreaterThan(count));
  await fs.writeFile(path.join(root, "finish"), "");
  expect((await closed)[0]).toBe(0);
});

it.skipIf(!canSuspend)(
  "cleans up a stopped group when Electron's control pipe disappears",
  async (t) => {
    const group = suspension();
    const { root, child, closed, ticks, started } = await start(t, group);
    await started();
    group.suspend();
    await delay(100);
    child.stdio[3].destroy();
    expect((await closed)[0]).toBe(1);
    expect(await fs.readdir(path.join(root, ".clawcut/tmp"))).toEqual([]);
    const count = await ticks();
    await delay(150);
    expect(await ticks()).toBe(count);
  },
);

it.skipIf(!canSuspend)("defers startup during playback and cancels while held", async (t) => {
  const group = suspension();
  group.suspend();
  const { root, child, closed, started } = await start(t, group);
  await vi.waitFor(
    async () => expect(await fs.readdir(path.join(root, ".clawcut/tmp"))).toHaveLength(1),
    { timeout: 5000 },
  );
  await delay(150);
  await expect(fs.stat(path.join(root, "ticks"))).rejects.toMatchObject({ code: "ENOENT" });
  group.resume();
  await started();
  group.suspend();
  group.delete(child);
  expect((await closed)[0]).toBe(1);
  expect(await fs.readdir(path.join(root, ".clawcut/tmp"))).toEqual([]);
});
