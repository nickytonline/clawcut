import { limitError, withOfflineSandbox } from "./media-sandbox.mjs";
import { execFile, spawn } from "node:child_process";
import { createReadStream, createWriteStream } from "node:fs";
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
  async function transfer(command, options) {
    if (streaming) {
      // OpenShell limits piped stdin to 4 MiB. Send lossless RGB chunks only
      // after verification. No host path or generated code in the writer.
      const compressed = createReadStream(path.join(directory, "source.rgb"), {
        signal: options.signal,
      })
        .compose((input) => exactBytes(input, frameBytes * job.frames))
        .compose(createDeflate({ level: 1 }));
      const writer = [
        ...command.slice(0, -1),
        "-c",
        "import resource,sys; resource.setrlimit(resource.RLIMIT_FSIZE, (2**30,)*2); open('/clip.z', 'ab').write(sys.stdin.buffer.read(4000000))",
      ];
      const limit = 3 * 1024 * 1024;
      let chunks = [],
        length = 0;
      async function flush() {
        const child = spawn(cli, writer, {
          ...options,
          stdio: ["pipe", "ignore", "ignore"],
        });
        const done = new Promise((resolve, reject) => {
          child.once("error", reject);
          child.once("close", (code) =>
            code === 0 ? resolve() : reject(Error("Transfer failed")),
          );
        });
        await Promise.all([done, pipeline(chunks, child.stdin)]);
        chunks = [];
        length = 0;
      }
      for await (const chunk of compressed) {
        if (length + chunk.length > limit) {
          await flush();
        }
        chunks.push(chunk);
        length += chunk.length;
      }
      if (length) {
        await flush();
      }
    }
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
      [Buffer.from(JSON.stringify(payload) + "\n"), pixels ?? Buffer.alloc(frameBytes)],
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
    if (exit.value !== 0 || sent.status !== "fulfilled" || received.status !== "fulfilled") {
      const limit = limitError(exit.value, verified);
      if (limit && exit.value !== 137) {
        throw limit;
      }
      // A cgroup OOM can kill the worker before it reports its own status.
      const events = await execute(cli, [...command, "events"], {
        ...options,
        timeout: 2000,
      }).catch(() => undefined);
      const code = Number(events?.stdout);
      if (code === 0 && exit.value === 137) {
        throw limitError(74);
      }
      throw limitError(code, verified) ?? limit ?? Error("Render failed");
    }
  }
  return withOfflineSandbox(cli, signal, log, transfer, render, limits);
}
