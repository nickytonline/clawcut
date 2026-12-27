import { fileThresholdBytes } from "../out/render-limits.js";
import { limitError, withOfflineSandbox } from "./media-sandbox.mjs";
import { execFile, spawn } from "node:child_process";
import { createReadStream, createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import { createDeflate } from "node:zlib";
import { pipeline } from "node:stream/promises";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";

const execute = promisify(execFile);
export const recipe = z.strictObject({
  mode: z.enum(["camera", "pixels"]),
  script: z.string().trim().min(1).max(12_000),
  frames: z.int().min(1).max(300),
  audio: z.boolean(),
});

export function checkRenderExit(exit, complete, events, verified) {
  const counter = events?.trim();
  const limit = limitError(Number(counter), verified);
  if (limit) {
    throw limit;
  }
  if (exit !== 0 || !complete) {
    throw limitError(exit, verified) ?? Error("Render failed");
  }
  if (counter !== "0") {
    throw Error("Could not verify render events");
  }
}

export async function* exactBytes(input, size) {
  for await (const chunk of input) {
    size -= chunk.length;
    if (size < 0) {
      throw Error("Excess render data");
    }
    yield chunk;
  }
  if (size) {
    throw Error("Incomplete render");
  }
}

// The guest receives only the selected RGB range, never the container or its
// audio. Expose the first frame during setup and advance once per frame(t).
function withVideoSource(script) {
  return `import zlib
_clip = open("/clip.z", "rb")
_decoder = zlib.decompressobj()
def _picture():
    remaining = width * height * 3
    data = bytearray()
    while remaining:
        chunk = _decoder.unconsumed_tail or _clip.read(65536)
        if not chunk:
            raise ValueError("Missing picture")
        raw = _decoder.decompress(chunk, remaining)
        remaining -= len(raw)
        data.extend(raw)
    return Image.frombytes("RGB", (width,height), bytes(data))
source = _picture()
${script}
_draw = frame
def frame(t):
    global source
    if t > 0:
        source = _picture()
    return _draw(t)
`;
}

// Never mount project paths, share the gateway agent's credentials or allow
// project domains here. A disposable sandbox receives only raw RGB and code.
export async function renderOffline(cli, directory, pixels, job, signal, log, limits) {
  const { width, height, ...spec } = job;
  recipe.parse(spec);
  const frameBytes = width * height * 3;
  const streaming = pixels === null;
  if (
    ![720, 1280].includes(width) ||
    width * height !== 720 * 1280 ||
    (streaming ? spec.mode !== "pixels" : pixels.length !== frameBytes)
  ) {
    throw Error("Invalid render canvas");
  }
  async function transfer(signal, stage) {
    if (!streaming) {
      return;
    }
    // Only the broker copies data into the verified workload. OpenShell never
    // grants the render identity write access to the input, even during setup.
    const file = path.join(directory, "clip.z");
    await pipeline(
      createReadStream(path.join(directory, "source.rgb")),
      (input) => exactBytes(input, frameBytes * job.frames),
      createDeflate({ level: 1 }),
      createWriteStream(file, { flags: "wx", mode: 0o600 }),
      { signal },
    );
    // The host scratch directory is private. Docker copies the regular file
    // as root and the renderer only needs read permission.
    await fs.chmod(file, 0o444);
    await stage(file, (await fs.stat(file)).size);
    // Release the host copy before allocating any output frames.
    await fs.rm(file, { force: true });
  }
  async function render(command, options, verified) {
    const payload = streaming ? { ...job, script: withVideoSource(spec.script) } : job;
    const child = spawn(cli, [...command, "render", String(verified.fileBytes)], {
      ...options,
      stdio: ["pipe", "pipe", "ignore"],
    });
    const closed = new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    const expected =
      ((job.mode === "camera" ? 32 : frameBytes) + (job.audio ? 3200 : 0)) * job.frames;
    const output = createWriteStream(path.join(directory, "frames.raw"), {
      flags: "wx",
      mode: 0o600,
    });
    // A short stream often precedes the process exit status. Wait for both
    // before deciding which failure to report, but stop excess output now.
    const writes = pipeline(
      [
        Buffer.from(JSON.stringify({ ...payload, fileThresholdBytes }) + "\n"),
        pixels ?? Buffer.alloc(frameBytes),
      ],
      child.stdin,
    );
    async function receive() {
      try {
        await pipeline(child.stdout, (input) => exactBytes(input, expected), output);
      } catch (error) {
        if (!(error instanceof Error) || error.message !== "Incomplete render") {
          child.kill("SIGKILL");
        }
        throw error;
      }
    }
    const [exit, sent, received] = await Promise.allSettled([closed, writes, receive()]);
    if (exit.status === "rejected") {
      throw exit.reason;
    }
    // Even a complete stream can come from a worker that lost a child to a
    // cgroup limit. Check independently, while this exact sandbox still exists.
    const events = await execute(cli, [...command, "events"], {
      ...options,
      timeout: 5000,
    }).catch(() => undefined);
    checkRenderExit(
      exit.value,
      sent.status === "fulfilled" && received.status === "fulfilled",
      events?.stdout,
      verified,
    );
  }
  return withOfflineSandbox(cli, signal, log, transfer, render, limits);
}
