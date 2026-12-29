import { spawn } from "node:child_process";
import path from "node:path";
import { createInterface } from "node:readline";
import { assign, createActor, createMachine, toPromise } from "xstate";
import { z } from "zod";
import { chunkFrames, timedWords } from "./transcript-engine.mjs";

const binary = path.resolve(
  import.meta.dirname,
  "../out",
  process.platform === "win32" ? "clawcut-transcripts.exe" : "clawcut-transcripts",
);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const frame = z.int().nonnegative().multipleOf(chunkFrames);
const chunks = z.array(z.strictObject({ at: frame, words: timedWords }));
const saved = z.literal(true);
const unavailable = Error("Transcript storage unavailable.");

// One command at a time: a reply always belongs to the head of the queue.
// A failed query leaves the worker usable. A broken pipe or timeout retires
// it, since replaying a write with an unknown outcome would be unsafe.
export function studioTranscriptStore(home) {
  const child = spawn(binary, [home], { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
  const lines = createInterface({ input: child.stdout });
  const rejectPending = assign({
    queue: ({ context }) => {
      for (const job of context.queue) {
        job.reject(unavailable);
      }
      return [];
    },
  });
  const machine = createMachine({
    initial: "open",
    context: { queue: [] },
    on: { exit: ".closed" },
    states: {
      open: {
        initial: "idle",
        on: {
          request: {
            actions: assign({ queue: ({ context, event }) => [...context.queue, event] }),
          },
          close: "closing",
          error: "closing",
        },
        states: {
          idle: {
            always: { guard: ({ context }) => context.queue.length > 0, target: "waiting" },
          },
          waiting: {
            entry: ({ context }) => child.stdin.write(context.queue[0].line),
            on: {
              reply: {
                target: "idle",
                actions: [
                  ({ context, event }) => {
                    const job = context.queue[0];
                    try {
                      job.resolve(job.schema.parse(JSON.parse(event.line)));
                    } catch {
                      job.reject(unavailable);
                    }
                  },
                  assign({ queue: ({ context }) => context.queue.slice(1) }),
                ],
              },
            },
            after: { 30_000: "#closing" },
          },
        },
      },
      closing: {
        id: "closing",
        entry: [rejectPending, () => child.stdin.end()],
        after: { 4000: { actions: () => child.kill() } },
      },
      closed: { type: "final", entry: rejectPending },
    },
  });
  const actor = createActor(machine).start();
  const closed = toPromise(actor);
  const failed = () => actor.send({ type: "error" });
  child.on("error", failed);
  child.stdin.on("error", failed);
  lines.on("error", failed);
  child.once("close", () => actor.send({ type: "exit" }));
  lines.on("line", (line) => actor.send({ type: "reply", line }));

  function send(message, schema) {
    const snapshot = actor.getSnapshot();
    if (!snapshot.matches("open") || snapshot.context.queue.length >= 32) {
      return Promise.reject(unavailable);
    }
    const line = JSON.stringify(message) + "\n";
    if (Buffer.byteLength(line) > 32 << 20) {
      return Promise.reject(unavailable);
    }
    return new Promise((resolve, reject) => {
      actor.send({ type: "request", line, schema, resolve, reject });
    });
  }
  return {
    home,
    async load(key) {
      const rows = await send({ op: "load", key }, chunks);
      return rows.map(({ at, words }) => [at, words]);
    },
    async put(key, at, words) {
      await send({ op: "put", key, at, words: timedWords.parse(words) }, saved);
    },
    async recall(stamp) {
      return (await send({ op: "recall", stamp }, digest.nullable())) ?? undefined;
    },
    async remember(stamp, hash) {
      await send({ op: "remember", stamp, digest: hash }, saved);
    },
    close() {
      actor.send({ type: "close" });
      return closed;
    },
  };
}
