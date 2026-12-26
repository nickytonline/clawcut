import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { assign, createActor, createMachine, fromPromise, toPromise } from "xstate";
import { z } from "zod";
import { mediaImage, openShellEndpoint } from "./openshell-config.mjs";

const execute = promisify(execFile);
const policy = path.join(import.meta.dirname, "media-sandbox/policy.yaml");
const pids = 64;
const configuration = z.object({
  CLAWCUT_RENDER_MEMORY_MIB: z.coerce.number().int().min(256).max(2048).default(2048),
  CLAWCUT_RENDER_TIMEOUT_SECONDS: z.coerce.number().int().min(5).max(120).default(120),
});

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
      read_write: z.array(z.enum(["/sandbox", "/dev/null", "/tmp", "/clip.z"])),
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
              onDone: "transferring",
              onError: fail(() =>
                Error(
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
              src: fromPromise(({ input, signal }) => input.render(signal)),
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

class RenderLimitError extends Error {}

// stdout, stderr and exit status are untrusted. Only translate a closed set
// of status codes to local strings. Never send diagnostics to the provider.
export function limitError(code) {
  const reason = {
    71: "memory",
    72: "process",
    73: "temporary storage or file size",
    74: "CPU time",
    137: "memory or CPU time",
    152: "CPU time",
  }[code];
  if (reason) {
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
  return id;
}

export async function removeSandbox(remove, remaining, verified) {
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

export async function withOfflineSandbox(cli, signal, log, transfer, render) {
  signal.throwIfAborted();
  const docker = await findDocker();
  signal.throwIfAborted();
  const { DOCKER_HOST, DOCKER_CONTEXT, DOCKER_CONFIG, XDG_RUNTIME_DIR } = process.env;
  const dockerEnv = { ...base.env, DOCKER_HOST, DOCKER_CONTEXT, DOCKER_CONFIG, XDG_RUNTIME_DIR };
  const settings = configuration.safeParse(process.env);
  if (!settings.success) {
    throw Error(
      "Set CLAWCUT_RENDER_MEMORY_MIB to 256–2048 and CLAWCUT_RENDER_TIMEOUT_SECONDS to 5–120.",
    );
  }
  const memory = settings.data.CLAWCUT_RENDER_MEMORY_MIB * 1024 ** 2;
  const seconds = settings.data.CLAWCUT_RENDER_TIMEOUT_SECONDS;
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
  async function prepare(signal) {
    log?.record("Broker", "render.starting", "Creating offline media sandbox", { sandbox: name });
    const options = { ...base, signal, killSignal: "SIGKILL" };
    const run = (...params) => execute(cli, [...args, ...params], options);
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
      String(memory),
      "--from",
      mediaImage,
      "--policy",
      policy,
      "--",
      "/usr/bin/sleep",
      "185",
    );
    const { stdout } = await run("policy", "get", name, "--full", "-o", "json");
    effective.parse(JSON.parse(stdout));
    const sandbox = await run("sandbox", "get", name, "-o", "json");
    workload = await constrainWorkload(name, JSON.parse(sandbox.stdout), memory, (...params) =>
      execute(docker, params, { ...options, env: dockerEnv }),
    );
    const probe = await execute(cli, [...command, "probe", String(memory), String(pids)], options);
    if (probe.stdout.trim() !== "isolated") {
      throw Error("Invalid probe");
    }
    log?.record("Broker", "render.ready", "Verified offline media sandbox", { sandbox: name });
  }
  const actor = createActor(renderJob, {
    input: {
      seconds,
      prepare,
      transfer: (signal) => transfer(command, { ...base, signal, killSignal: "SIGKILL" }),
      render: (signal) => render(command, { ...base, signal, killSignal: "SIGKILL" }),
      async cleanup() {
        try {
          const options = { ...base, timeout: 5000, killSignal: "SIGKILL" };
          const label = workload ? "sandbox-id=" + workload : "sandbox-name=" + name;
          await removeSandbox(
            () => execute(cli, [...args, "sandbox", "delete", name], options),
            () =>
              execute(
                docker,
                ["ps", "--all", "--quiet", "--filter", "label=openshell.ai/" + label],
                { ...options, env: dockerEnv },
              ),
            !!workload,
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
