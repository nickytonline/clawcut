import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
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

const scripted = z.strictObject({
  mode: z.enum(["camera", "pixels"]),
  script: z.string().trim().min(1).max(12_000),
  frames: z.int().min(1).max(300),
  audio: z.boolean(),
});

// Speech uses a packaged renderer. A model cannot mix a script into that job.
export const speech = z.strictObject({
  mode: z.literal("speech"),
  text: z
    .string()
    .trim()
    .min(1)
    .max(180)
    .regex(/^[^<>\p{Cc}]+$/u),
  frames: z.int().min(1).max(300),
  audio: z.literal(true).default(true),
  voice: z.enum(["neutral", "high", "low"]).default("neutral"),
  speed: z.int().min(100).max(240).default(165),
});
export const recipe = z.discriminatedUnion("mode", [scripted, speech]);

const noFace = Error("Choose a clear, front-facing photo with one large, visible face.");
const tooLong = Error(
  "The line is too long. Shorten the text or request a longer animation (up to 10 seconds).",
);

export async function* exactBytes(input, size, header = false) {
  for await (const data of input) {
    let chunk = data;
    if (header && data.length) {
      // Packaged speech reports a one-byte status before pixels and PCM.
      const status = data.toString("latin1", 0, 1);
      if (status === "F") {
        throw noFace;
      }
      if (status === "L") {
        throw tooLong;
      }
      if (status !== "V") {
        throw Error("Invalid speech result");
      }
      header = false;
      chunk = data.subarray(1);
    }
    size -= chunk.length;
    if (size < 0) {
      throw Error("Excess render data");
    }
    yield chunk;
  }
  if (size || header) {
    throw Error("Incomplete render");
  }
}

// Never mount project paths, share the gateway agent's credentials or allow
// project domains here. A disposable sandbox receives only raw RGB and code.
export async function renderOffline(cli, directory, pixels, job, signal, log) {
  const { width, height, ...spec } = job;
  job = { ...recipe.parse(spec), width, height };
  if (
    ![720, 1280].includes(width) ||
    width * height !== 720 * 1280 ||
    pixels.length !== width * height * 3
  ) {
    throw Error("Invalid render canvas");
  }
  const endpoint = process.env.CLAWCUT_OPENSHELL_GATEWAY ?? "https://localhost:17670";
  if (!/^https?:\/\/(?:127\.0\.0\.1|localhost):\d{1,5}$/.test(endpoint)) {
    throw Error("Use a local OpenShell gateway.");
  }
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
      "clawcut-media:2",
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
    ready = true;
    log?.record("Broker", "render.ready", "Verified offline media sandbox");
    const child = spawn(cli, [...args, ...command], {
      ...options,
      stdio: ["pipe", "pipe", "ignore"],
    });
    const closed = new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code) => (code === 0 ? resolve() : reject(Error("Render failed"))));
    });
    const expected =
      ((job.mode === "camera" ? 32 : pixels.length) + (job.audio ? 3200 : 0)) * job.frames;
    try {
      await Promise.all([
        closed,
        pipeline([Buffer.from(JSON.stringify(job) + "\n"), pixels], child.stdin),
        pipeline(
          child.stdout,
          (input) => exactBytes(input, expected, job.mode === "speech"),
          createWriteStream(path.join(directory, "frames.raw"), { flags: "wx", mode: 0o600 }),
        ),
      ]);
    } finally {
      if (child.exitCode === null) {
        child.kill();
      }
    }
  } catch (error) {
    signal.throwIfAborted();
    if (error === noFace || error === tooLong) {
      throw error;
    }
    // Discard untrusted process diagnostics, including any source data.
    // oxlint-disable-next-line preserve-caught-error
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
