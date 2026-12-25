// Desktop-only POC. Build and probe a separate binary per backend so a missing
// GPU runtime cannot prevent the CPU executable from starting.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import path from "node:path";
import { assign, createActor, fromCallback, sendTo, setup, toPromise } from "xstate";
import { z } from "zod";

export function backends(platform) {
  switch (platform) {
    case "darwin":
      return ["metal", "cpu"];
    case "win32":
    case "linux":
      return ["cuda", "vulkan", "cpu"];
    default:
      throw Error("Unsupported desktop platform");
  }
}

export function binary(backend, trial = false, platform = process.platform, arch = process.arch) {
  if (!backends(platform).includes(backend)) {
    throw Error("Unsupported transcription backend");
  }
  return path.resolve(
    ".clawcut/tmp",
    trial ? "trial-desktop" : "desktop",
    platform + "-" + arch,
    backend,
    platform === "win32" ? "recognize.exe" : "recognize",
  );
}

// Raw observations retain invalid durations for the alignment comparison.
const observations = z
  .array(
    z.strictObject({
      start: z.int(),
      end: z.int(),
      text: z.string().max(2000),
    }),
  )
  .max(10_000);

const processActor = fromCallback(({ input, sendBack, receive }) => {
  const { backend, trial } = input;
  const child = spawn(binary(backend, trial), ["ggml-model.bin", backend], {
    cwd: path.resolve(".clawcut/tmp"),
    windowsHide: true,
    stdio: ["pipe", "pipe", "inherit"],
  });
  const failed = (error) => sendBack({ type: "FAILED", reason: error.message });
  child.on("error", failed);
  child.stdin.on("error", failed);
  child.on("close", (code, signal) => failed(Error("worker exited " + (code ?? signal))));
  const lines = createInterface({ input: child.stdout });
  lines.on("line", (line) => sendBack({ type: "LINE", line }));
  receive(({ pcm }) => {
    const header = Buffer.alloc(4);
    header.writeUInt32LE(pcm.length / 4);
    child.stdin.write(header);
    child.stdin.write(pcm);
  });
  return () => {
    lines.close();
    child.stdin.destroy();
    child.kill();
  };
});

function parse(line) {
  try {
    return observations.parse(JSON.parse(line));
  } catch {
    return null;
  }
}

// Start one candidate, require a matching backend handshake, then process
// one window at a time. On failure retry only the outstanding window.
const retry = {
  target: "#desktop.choose",
  actions: assign(({ context: c, event }) => ({
    failures: [
      ...c.failures,
      { backend: c.order[0], reason: event.reason ?? "timeout or invalid response" },
    ],
    order: c.order.slice(1),
  })),
};
export const desktopMachine = setup({ actors: { worker: processActor } }).createMachine({
  id: "desktop",
  initial: "choose",
  context: ({ input }) => ({ ...input, completed: [], failures: [], start: performance.now() }),
  on: { CANCEL: ".cancelled" },
  states: {
    choose: {
      always: [
        { guard: ({ context: c }) => c.completed.length === c.windows.length, target: "complete" },
        { guard: ({ context: c }) => c.order.length === 0, target: "failed" },
        { target: "active" },
      ],
    },
    active: {
      invoke: {
        id: "worker",
        src: "worker",
        input: ({ context: c }) => ({ backend: c.order[0], trial: c.trial }),
      },
      on: { FAILED: retry },
      initial: "starting",
      states: {
        starting: {
          after: { 30_000: retry },
          on: {
            LINE: [
              {
                guard: ({ context: c, event }) => event.line === c.order[0],
                target: "recognizing",
              },
              retry,
            ],
          },
        },
        recognizing: {
          entry: sendTo("worker", ({ context: c }) => ({
            type: "RUN",
            pcm: c.windows[c.completed.length],
          })),
          after: { 120_000: retry },
          on: {
            LINE: {
              target: "validate",
              actions: assign({ raw: ({ event }) => parse(event.line) }),
            },
          },
        },
        validate: {
          always: [
            { guard: ({ context: c }) => c.raw === null, ...retry },
            {
              target: "next",
              actions: assign(({ context: c }) => {
                const now = performance.now();
                return {
                  start: now,
                  completed: [
                    ...c.completed,
                    { backend: c.order[0], ms: Math.round(now - c.start), raw: c.raw },
                  ],
                };
              }),
            },
          ],
        },
        next: {
          always: [
            {
              guard: ({ context: c }) => c.completed.length === c.windows.length,
              target: "#desktop.complete",
            },
            { target: "recognizing" },
          ],
        },
      },
    },
    complete: { type: "final" },
    failed: { type: "final" },
    cancelled: { type: "final" },
  },
  output: ({ context: { completed, failures } }) => ({ completed, failures }),
});

export async function recognizeDesktop(windows, mode = "desktop", trial = false, signal) {
  signal?.throwIfAborted();
  const order = mode === "desktop" ? backends(process.platform) : [mode];
  for (const backend of order) {
    binary(backend, trial);
  }
  const actor = createActor(desktopMachine, { input: { windows, order, trial } });
  const cancel = () => actor.send({ type: "CANCEL" });
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    const result = toPromise(actor);
    actor.start();
    const { completed, failures } = await result;
    signal?.throwIfAborted();
    for (const failure of failures) {
      process.stderr.write(failure.backend + ": " + failure.reason + "\n");
    }
    if (completed.length !== windows.length) {
      throw Error("No working transcription backend");
    }
    return completed;
  } finally {
    signal?.removeEventListener("abort", cancel);
    actor.stop();
  }
}
