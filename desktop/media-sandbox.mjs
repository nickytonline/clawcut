import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { assign, createActor, createMachine, fromPromise, toPromise } from "xstate";
import { z } from "zod";
import { mediaImage, openShellEndpoint } from "./openshell-config.mjs";
import {
  fileMaxMiB,
  fileThresholdBytes,
  nextFileLimit,
  renderDefaults,
  renderLimits,
  memoryMaxMiB,
} from "../out/render-limits.js";

const execute = promisify(execFile);
const policy = path.join(import.meta.dirname, "media-sandbox/policy.yaml");
const pids = 64;
const configuration = z.object({
  CLAWCUT_RENDER_MEMORY_MIB: z.coerce
    .number()
    .int()
    .min(256)
    .max(renderDefaults.memoryMiB)
    .optional(),
  CLAWCUT_RENDER_TIMEOUT_SECONDS: z.coerce.number().int().min(5).max(120).default(120),
});

function launchSettings(env) {
  const settings = configuration.safeParse(env);
  if (!settings.success) {
    throw Error(
      "Set CLAWCUT_RENDER_MEMORY_MIB to 256–2048 and CLAWCUT_RENDER_TIMEOUT_SECONDS to 5–120.",
    );
  }
  return settings.data;
}

// A launch-time restriction can only lower a project's ceiling.
export function projectLimits(overrides = {}, env = process.env) {
  return resolveLimits(overrides, launchSettings(env));
}

function resolveLimits(overrides, settings) {
  const maxMemoryMiB = settings.CLAWCUT_RENDER_MEMORY_MIB ?? memoryMaxMiB;
  const requested = renderLimits.parse({ ...renderDefaults, ...overrides });
  const memoryMiB = Math.min(requested.memoryMiB, maxMemoryMiB);
  return { limits: { memoryMiB, fileMiB: Math.min(requested.fileMiB, memoryMiB) }, maxMemoryMiB };
}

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
      read_only: z.array(
        z.enum([
          "/usr",
          "/clip.z",
          "/etc",
          "/dev/urandom",
          "/lib",
          "/var/log",
          ...[
            "cpu.max",
            "memory.max",
            "memory.swap.max",
            "memory.events",
            "memory.stat",
            "pids.max",
            "pids.events",
          ].map((name) => "/sys/fs/cgroup/" + name),
        ]),
      ),
      read_write: z.array(z.enum(["/sandbox", "/dev/null", "/tmp"])),
    }),
  }),
});

const fail = (makeError) => ({
  target: "#cleaning",
  actions: assign({ error: makeError }),
});

// Keep the original three-minute upper bound for large video transfers.
// Only execution consumes the script budget. Cleanup runs after cancellation.
export const renderJob = createMachine(
  {
    context: ({ input }) => input,
    output: ({ context }) => context.error,
    initial: "active",
    states: {
      active: {
        on: { CANCEL: fail(({ event }) => event.reason) },
        after: {
          180_000: fail(() =>
            Error(
              "The render timed out after 180 seconds including setup and transfer. Try a shorter clip.",
            ),
          ),
        },
        initial: "preparing",
        states: {
          preparing: {
            invoke: {
              src: fromPromise(({ input, signal }) => input.prepare(signal)),
              input: ({ context }) => context,
              onDone: {
                target: "transferring",
                actions: assign({ verified: ({ event }) => event.output }),
              },
              onError: fail(({ event }) =>
                event.error instanceof RenderLimitError
                  ? event.error
                  : Error(
                      "Could not verify the offline media sandbox. Check that the Docker CLI and OpenShell use the same local engine with cgroup v2 and swap accounting, then run npm run setup:openclaw.",
                    ),
              ),
            },
          },
          transferring: {
            invoke: {
              src: fromPromise(({ input, signal }) => input.transfer?.(signal)),
              input: ({ context }) => context,
              onDone: "rendering",
              onError: fail(() =>
                Error(
                  "Could not prepare the clip. Check available storage and try a shorter clip.",
                ),
              ),
            },
          },
          rendering: {
            after: {
              deadline: fail(({ context }) =>
                Error(
                  "The render timed out after " +
                    context.seconds +
                    " seconds. Try a shorter scene.",
                ),
              ),
            },
            invoke: {
              src: fromPromise(({ input, signal }) => input.render(signal, input.verified)),
              input: ({ context }) => context,
              onDone: "#cleaning",
              onError: fail(({ event }) =>
                event.error instanceof RenderLimitError
                  ? event.error
                  : Error(
                      "The sandbox did not produce a complete animation. Try simplifying the request.",
                    ),
              ),
            },
          },
        },
      },
      cleaning: {
        id: "cleaning",
        invoke: {
          src: fromPromise(({ input }) => input.cleanup()),
          input: ({ context }) => context,
          onDone: "closed",
          onError: {
            target: "closed",
            actions: assign({
              error: ({ context }) =>
                Error(
                  (context.error ? context.error.message + " " : "") +
                    "Could not confirm that temporary files were removed. Check the project log.",
                ),
            }),
          },
        },
      },
      closed: { type: "final" },
    },
  },
  { delays: { deadline: ({ context }) => context.seconds * 1000 } },
);

export class RenderLimitError extends Error {
  constructor(message, resource = "fixed", limitMiB, nextFileMiB) {
    super(message);
    this.resource = resource;
    this.limitMiB = limitMiB;
    this.nextFileMiB = nextFileMiB;
  }
}

// Electron strips custom error fields. Return only the broker's known limit
// failures as data so the editor never infers an action from error text.
export function renderLimitReply(error) {
  if (!(error instanceof RenderLimitError)) {
    throw error;
  }
  return {
    renderLimit: error.resource,
    message: error.message,
    limitMiB: error.limitMiB,
    nextFileMiB: error.nextFileMiB,
  };
}

function memoryFailure(ambiguous, { memoryMiB, maxMemoryMiB }, storage = false) {
  const reason = ambiguous ? "memory or CPU time" : "memory";
  const lead = storage
    ? "Temporary files and the renderer together hit the memory limit. "
    : "The render hit its " + reason + " limit. ";
  if (memoryMiB >= maxMemoryMiB) {
    const source = maxMemoryMiB < memoryMaxMiB ? "launch" : "project";
    return new RenderLimitError(
      lead +
        "Memory is at the " +
        source +
        " maximum of " +
        maxMemoryMiB +
        " MiB. Try a simpler scene.",
    );
  }
  return new RenderLimitError(
    lead +
      "The sandbox has " +
      memoryMiB +
      " MiB of memory. " +
      (ambiguous
        ? "More memory may help. The CPU time limit is fixed."
        : "Try more memory or a simpler scene."),
    ambiguous ? "memoryOrCpu" : "memory",
    memoryMiB,
  );
}

function fileFailure({ fileBytes, reduced, storageBytes, memoryMiB, maxMemoryMiB }, band) {
  const fileMiB = fileBytes / 1024 ** 2;
  const lead = "The render hit its temporary file size limit. ";
  if (reduced || storageBytes <= fileBytes) {
    return new RenderLimitError(
      lead +
        "Docker or your system limited files to " +
        fileMiB +
        " MiB each. Try a simpler scene or check Docker’s shared memory.",
    );
  }
  if (fileMiB >= Math.min(fileMaxMiB, maxMemoryMiB)) {
    const source = maxMemoryMiB < fileMaxMiB ? "launch" : "project";
    return new RenderLimitError(
      lead +
        "Files are at the " +
        source +
        " maximum of " +
        fileMiB +
        " MiB each. Try a simpler scene.",
    );
  }
  return new RenderLimitError(
    lead +
      "This sandbox allows up to " +
      fileMiB +
      " MiB per file. " +
      (fileMiB >= memoryMiB ? "Increase render memory first. " : "") +
      "Docker’s shared memory may also limit file size.",
    "file",
    fileMiB,
    nextFileLimit(fileMiB, Math.min(memoryMiB, storageBytes / 1024 ** 2), band),
  );
}

// stdout, stderr and exit status are untrusted. Only translate a closed set
// of status codes to local strings. Never send diagnostics to the provider.
export function limitError(code, verified) {
  const limits = {
    storageBytes: fileMaxMiB * 1024 ** 2,
    fileBytes: renderDefaults.fileMiB * 1024 ** 2,
    memoryMiB: renderDefaults.memoryMiB,
    maxMemoryMiB: memoryMaxMiB,
    ...verified,
  };
  if (code === 75) {
    return new RenderLimitError(
      "The sandbox ran out of shared temporary storage. Try a simpler scene or check Docker’s shared memory.",
    );
  }
  if (code === 76) {
    return memoryFailure(false, limits, true);
  }
  // Exit codes 80–85 identify the first preset with 20% headroom. 86
  // means none fits. Never use a size from stderr, a source asset or the
  // number of bytes written before the kernel stopped a stream.
  if (Number.isInteger(code) && code >= 80 && code <= 80 + fileThresholdBytes.length) {
    return fileFailure(limits, code - 80);
  }
  if (code === 73 || code === 153) {
    return fileFailure(limits);
  }
  if (code === 71 || code === 137) {
    return memoryFailure(code === 137, limits);
  }
  if (code === 72 || code === 74 || code === 152) {
    const reason = code === 72 ? "process" : "CPU time";
    return new RenderLimitError("The render hit its " + reason + " limit. Try a simpler scene.");
  }
}

const base = {
  cwd: import.meta.dirname,
  env: { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, PATH: process.env.PATH },
};

// GUI launches may lack a login shell PATH. Never search a relative folder.
export async function findDocker(env = process.env, platform = process.platform) {
  const windows = platform === "win32";
  const directories = [
    ...(env.PATH ?? "").split(path.delimiter),
    ...(windows
      ? [
          path.join(
            env.ProgramFiles ?? String.raw`C:\Program Files`,
            "Docker",
            "Docker",
            "resources",
            "bin",
          ),
        ]
      : [
          "/usr/local/bin",
          "/usr/bin",
          "/opt/homebrew/bin",
          "/Applications/Docker.app/Contents/Resources/bin",
          path.join(env.HOME ?? "", ".docker", "bin"),
        ]),
  ];
  for (const dir of directories.filter(path.isAbsolute)) {
    const file = path.join(dir, windows ? "docker.exe" : "docker");
    try {
      await fs.access(file, fs.constants.X_OK);
      if ((await fs.stat(file)).isFile()) {
        return file;
      }
    } catch {
      // Continue to the next configured or standard location.
    }
  }
  throw Error(
    "Docker CLI not found. Install Docker and put its CLI on PATH for OpenShell renders.",
  );
}

// The pinned OpenShell Docker driver accepts CPU and memory, but has no
// per-job PID or swap flags. Bind to the gateway-issued UUID and exact role
// before tightening the workload. Never update the supervisor or Gateway.
export async function constrainWorkload(name, sandbox, memory, docker) {
  const { id } = z.object({ name: z.literal(name), id: z.uuid() }).parse(sandbox);
  const { stdout } = await docker(
    "ps",
    "--no-trunc",
    "--quiet",
    "--filter",
    "label=openshell.ai/managed-by=openshell",
    "--filter",
    "label=openshell.ai/sandbox-name=" + name,
    "--filter",
    "label=openshell.ai/sandbox-id=" + id,
    "--filter",
    "label=openshell.ai/isolation-role=sandbox",
  );
  const container = z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .parse(stdout.trim());
  const current = await docker("inspect", "--format", "{{json .HostConfig.PidsLimit}}", container);
  const existing = z.int().nullable().parse(JSON.parse(current.stdout));
  const cap = existing > 0 ? Math.min(existing, pids) : pids;
  await docker("update", "--memory-swap", String(memory), "--pids-limit", String(cap), container);
  return { id, container };
}

export async function removeSandbox(remove, remaining, verified, creation) {
  // Deleting while OpenShell is staging the workload can orphan a container
  // after the gateway forgets its name. Let an in-flight create settle first.
  if (!verified && creation) {
    const timer = setTimeout(() => creation.child.kill("SIGKILL"), 5000);
    try {
      await creation;
    } catch {
      // A failed CLI can still have submitted the request. Verify it below.
    } finally {
      clearTimeout(timer);
    }
  }
  // Deletion can be acknowledged before Docker removes the containers, or
  // complete after a lost reply. If creation was interrupted, reissue the
  // deletion after a grace period even when the first lookup found nothing.
  let acknowledged = false;
  for (let attempt = 0; attempt < 2; attempt++) {
    const removed = await remove().then(
      () => true,
      () => false,
    );
    // A second delete can report "not found" after the first succeeded.
    // Always retry interrupted creation and check Docker after the retry.
    acknowledged ||= removed;
    const deadline = performance.now() + (attempt === 0 ? 2000 : 5000);
    do {
      const absent = await remaining().then(
        ({ stdout }) => !stdout.trim(),
        () => false,
      );
      if (absent && (verified || (acknowledged && attempt === 1))) {
        return;
      }
      await delay(150);
    } while (performance.now() < deadline);
  }
  throw Error("Sandbox deletion failed");
}

export async function withOfflineSandbox(
  cli,
  signal,
  log,
  transfer,
  render,
  { overrides, onVerified } = {},
) {
  signal.throwIfAborted();
  const docker = await findDocker();
  signal.throwIfAborted();
  const { DOCKER_HOST, DOCKER_CONTEXT, DOCKER_CONFIG, XDG_RUNTIME_DIR } = process.env;
  const dockerEnv = { ...base.env, DOCKER_HOST, DOCKER_CONTEXT, DOCKER_CONFIG, XDG_RUNTIME_DIR };
  const settings = launchSettings(process.env);
  const {
    limits: { memoryMiB, fileMiB },
    maxMemoryMiB,
  } = resolveLimits(overrides, settings);
  const memory = memoryMiB * 1024 ** 2;
  const fileBytes = fileMiB * 1024 ** 2;
  const seconds = settings.CLAWCUT_RENDER_TIMEOUT_SECONDS;
  const name = "cc-" + randomUUID().replaceAll("-", "").slice(0, 16);
  const args = ["--gateway-endpoint", openShellEndpoint()];
  const command = [
    ...args,
    "sandbox",
    "exec",
    "-n",
    name,
    "--no-tty",
    "--no-login-shell",
    "--timeout",
    "185",
    "--",
    "/usr/bin/python3",
    "-IB",
    "/usr/local/lib/render.py",
  ];
  let workload;
  let creation;
  async function prepare(signal) {
    log?.record("Broker", "render.starting", "Creating offline media sandbox", { sandbox: name });
    const options = { ...base, signal, killSignal: "SIGKILL" };
    const run = (...params) => execute(cli, [...args, ...params], options);
    if (memoryMiB > renderDefaults.memoryMiB) {
      const info = await execute(docker, ["info", "--format", "{{.MemTotal}}"], {
        ...options,
        env: dockerEnv,
      });
      if (z.coerce.number().int().positive().parse(info.stdout.trim()) < memory) {
        throw new RenderLimitError(
          "Docker has less memory than this project requests. Lower the render memory and try again.",
          "dockerMemory",
          memoryMiB,
        );
      }
    }
    // Only creation may outlive preparation. The cleaning state owns its
    // cancellation deadline; every subsequent command uses the actor signal.
    signal.throwIfAborted();
    creation = execute(
      cli,
      [
        ...args,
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
        String(memory),
        "--from",
        mediaImage,
        "--policy",
        policy,
        "--",
        "/usr/bin/sleep",
        "185",
      ],
      base,
    );
    await creation;
    signal.throwIfAborted();
    const { stdout } = await run("policy", "get", name, "--full", "-o", "json");
    effective.parse(JSON.parse(stdout));
    const sandbox = await run("sandbox", "get", name, "-o", "json");
    workload = await constrainWorkload(name, JSON.parse(sandbox.stdout), memory, (...params) =>
      execute(docker, params, { ...options, env: dockerEnv }),
    );
    const probe = await execute(
      cli,
      [...command, "probe", String(fileBytes), String(memory), String(pids)],
      options,
    );
    const [effectiveBytes, storageBytes] = z
      .tuple([z.coerce.number().int().min(1).max(fileBytes), z.coerce.number().int().positive()])
      .parse(probe.stdout.trim().split(/\s+/));
    const reduced = effectiveBytes < fileBytes;
    log?.record(
      "Broker",
      "render.ready",
      "Verified offline media sandbox. " +
        memoryMiB +
        " MiB memory, " +
        effectiveBytes / 1024 ** 2 +
        " MiB per file" +
        (reduced ? " (project requested " + fileMiB + " MiB)" : ""),
      { sandbox: name },
      reduced ? "warn" : "info",
    );
    const verified = { fileBytes: effectiveBytes, storageBytes, reduced, memoryMiB, maxMemoryMiB };
    onVerified?.(verified);
    return verified;
  }
  const actor = createActor(renderJob, {
    input: {
      seconds,
      prepare,
      transfer: (signal) =>
        transfer(signal, async (file, bytes) => {
          // No container command or host mount. Only copy the broker's bounded
          // compressed RGB file into the workload verified during preparation.
          z.int()
            .positive()
            .max(1024 ** 3)
            .parse(bytes);
          await execute(docker, ["cp", file, workload.container + ":/clip.z"], {
            ...base,
            env: dockerEnv,
            signal,
            killSignal: "SIGKILL",
          });
        }),
      render: (signal, verified) =>
        render(command, { ...base, signal, killSignal: "SIGKILL" }, verified),
      async cleanup() {
        if (!creation) {
          return;
        }
        try {
          const options = { ...base, timeout: 5000, killSignal: "SIGKILL" };
          const label = workload ? "sandbox-id=" + workload.id : "sandbox-name=" + name;
          await removeSandbox(
            () => execute(cli, [...args, "sandbox", "delete", name], options),
            () =>
              execute(
                docker,
                ["ps", "--all", "--quiet", "--filter", "label=openshell.ai/" + label],
                { ...options, env: dockerEnv },
              ),
            !!workload,
            creation,
          );
        } catch (error) {
          log?.record(
            "OpenShell",
            "cleanup.failed",
            "Check media sandbox cleanup",
            { sandbox: name },
            "warn",
          );
          throw error;
        }
      },
    },
  });
  const cancel = () => actor.send({ type: "CANCEL", reason: signal.reason });
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const error = await toPromise(actor.start());
    signal.throwIfAborted();
    if (error) {
      throw error;
    }
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}
