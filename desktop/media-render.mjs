import { openShellEndpoint, mediaImage } from "./openshell-config.mjs";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { createDeflate } from "node:zlib";
import { pipeline } from "node:stream/promises";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";

const execute = promisify(execFile);
const policy = path.join(import.meta.dirname, "media-sandbox/policy.yaml");
export const effective = z.object({
  status: z.literal("effective"),
  policy_source: z.literal("sandbox"),
  scope: z.literal("sandbox"),
  policy: z.object({
    network_policies: z.strictObject({}).optional(),
    landlock: z.object({ compatibility: z.literal("hard_requirement") }),
    process: z.object({ run_as_user: z.literal("1000"), run_as_group: z.literal("1000") }),
    filesystem_policy: z.object({
      include_workdir: z.literal(false),
      read_only: z.array(z.enum(["/usr", "/etc", "/dev/urandom", "/lib", "/var/log"])),
      read_write: z.array(z.enum(["/sandbox", "/dev/null", "/tmp"])),
    }),
  }),
});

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
_clip = open("/sandbox/work/clip.z", "rb")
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
export async function renderOffline(cli, directory, pixels, job, signal, log) {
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
  const endpoint = openShellEndpoint();
  const name = "cc-" + randomUUID().replaceAll("-", "").slice(0, 16);
  const args = ["--gateway-endpoint", endpoint];
  const base = {
    cwd: import.meta.dirname,
    env: { HOME: process.env.HOME, PATH: process.env.PATH },
  };
  const options = { ...base, signal: AbortSignal.any([signal, AbortSignal.timeout(180_000)]) };
  const run = (...params) => execute(cli, [...args, ...params], options);
  const command = [
    "sandbox",
    "exec",
    "-n",
    name,
    "--no-tty",
    "--no-login-shell",
    "--timeout",
    "120",
    "--",
    "/usr/bin/python3",
    "-IB",
    "/usr/local/lib/render.py",
  ];
  let ready = false;
  try {
    await run(
      "sandbox",
      "create",
      "--name",
      name,
      "--detach",
      "--no-keep",
      "--no-auto-providers",
      "--cpu",
      "2",
      "--memory",
      "2Gi",
      "--from",
      mediaImage,
      "--policy",
      policy,
      "--",
      "/usr/bin/sleep",
      "210",
    );
    const { stdout } = await run("policy", "get", name, "--full", "-o", "json");
    effective.parse(JSON.parse(stdout));
    if ((await run(...command, "probe")).stdout.trim() !== "isolated") {
      throw Error("Invalid probe");
    }
    if (streaming) {
      // OpenShell limits piped stdin to 4 MiB. Send lossless RGB chunks only
      // after verification. No host path or generated code in the writer.
      const compressed = createReadStream(path.join(directory, "source.rgb"))
        .compose((input) => exactBytes(input, frameBytes * job.frames))
        .compose(createDeflate({ level: 1 }));
      const writer = [
        ...command.slice(0, -1),
        "-c",
        "import sys; open('/sandbox/work/clip.z', 'ab').write(sys.stdin.buffer.read(4000000))",
      ];
      const limit = 3 * 1024 * 1024;
      let chunks = [],
        length = 0;
      async function flush() {
        const child = spawn(cli, [...args, ...writer], {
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
    ready = true;
    log?.record("Broker", "render.ready", "Verified offline media sandbox");
    const payload = streaming ? { ...job, script: withVideoSource(spec.script) } : job;
    const child = spawn(cli, [...args, ...command], {
      ...options,
      stdio: ["pipe", "pipe", "ignore"],
    });
    const closed = new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code) => (code === 0 ? resolve() : reject(Error("Render failed"))));
    });
    const expected =
      ((job.mode === "camera" ? 32 : frameBytes) + (job.audio ? 3200 : 0)) * job.frames;
    try {
      await Promise.all([
        closed,
        pipeline(
          [Buffer.from(JSON.stringify(payload) + "\n"), pixels ?? Buffer.alloc(frameBytes)],
          child.stdin,
        ),
        pipeline(
          child.stdout,
          (input) => exactBytes(input, expected),
          createWriteStream(path.join(directory, "frames.raw"), { flags: "wx", mode: 0o600 }),
        ),
      ]);
    } finally {
      if (child.exitCode === null) {
        child.kill();
      }
    }
  } catch {
    signal.throwIfAborted();
    throw Error(
      ready
        ? "The sandbox did not produce a complete animation. Try simplifying the request."
        : "Could not verify the offline media sandbox. Check OpenShell and run npm run setup:openclaw.",
    );
  } finally {
    await execute(cli, [...args, "sandbox", "delete", name], { ...base, timeout: 15_000 }).catch(
      () =>
        log?.record(
          "OpenShell",
          "cleanup.failed",
          "Check media sandbox cleanup",
          { sandbox: name },
          "warn",
        ),
    );
  }
}
