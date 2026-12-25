// Exercise the actual scheduler with a disposable worker and no project writes.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { createActor, SimulatedClock, waitFor } from "xstate";
import { transcriptionMachine } from "../../desktop/transcription.mjs";
import { binary } from "./native.mjs";
import { timedWords } from "../../desktop/transcript-engine.mjs";

const dir = ".clawcut/tmp/";
const file = dir + "take.mp4";
const pcm = execFileSync("ffmpeg", [
  "-v",
  "error",
  "-i",
  file,
  "-ac",
  "1",
  "-ar",
  "16000",
  "-f",
  "f32le",
  "pipe:1",
]);
const header = Buffer.alloc(4);
header.writeUInt32LE(pcm.length / 4);
const clock = new SimulatedClock();
const writes = [];
const store = { load: async () => [], put: async (...args) => writes.push(args) };
const started = Promise.withResolvers();
const engine = {
  version: "poc-cpu-1.9.2-base",
  async transcribe(asset, at, signal) {
    assert.equal(at, 0);
    assert.equal(asset.id, "take");
    const child = spawn(binary("cpu"), [dir + "ggml-model.bin", "cpu"], {
      timeout: 15_000,
    });
    const close = once(child, "close");
    const stop = () => child.kill();
    signal.addEventListener("abort", stop, { once: true });
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    // The language detection message is emitted after the first encoder pass.
    const logs = createInterface({ input: child.stderr });
    logs.on("line", (line) => {
      if (line.includes("auto-detected language")) {
        started.resolve({ closed: close });
      }
    });
    child.stdin.end(Buffer.concat([header, pcm]));
    assert.equal((await lines.next()).value, "cpu");
    const result = await lines.next();
    await close;
    signal.throwIfAborted();
    signal.removeEventListener("abort", stop);
    return timedWords.parse(
      JSON.parse(result.value).filter((w) => w.text.trim() && w.start < w.end),
    );
  },
};
const actor = createActor(transcriptionMachine, {
  clock,
  input: { engine, store, resolve: async () => file },
}).start();
const sync = {
  type: "SYNC",
  revision: "a",
  busy: false,
  project: {
    assets: [
      {
        id: "take",
        kind: "video",
        frames: 150,
        path: "media/take.mp4",
        audio: true,
        width: 320,
        height: 180,
      },
    ],
    clips: [
      {
        id: "clip",
        asset: "take",
        track: "video",
        offset: 0,
        frames: 150,
        layout: "fit",
        fade: false,
      },
    ],
  },
};
const wait = (state) => waitFor(actor, (s) => s.matches(state), { timeout: 16_000 });
try {
  actor.send(sync);
  clock.increment(1201);
  await wait("queued");
  clock.increment(1201);
  const { closed } = await started.promise;
  actor.send({ ...sync, busy: true });
  await wait("paused");
  const [code, signal] = await closed;
  assert(signal === "SIGTERM" || (process.platform === "win32" && code !== 0));
  assert.equal(writes.length, 0);
  actor.send(sync);
  clock.increment(1201);
  await wait("complete");
  assert.equal(writes.length, 1);
  assert(writes[0][2].some((w) => /deployment/i.test(w.text)));
  process.stdout.write("Playback cancelled native recognition. Resume published one window.\n");
} finally {
  actor.stop();
}
