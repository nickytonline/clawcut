// Optional OpenShell host for the Blood window. No renderer or Electron imports.
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { assign, createActor, createMachine, fromPromise } from "xstate";
import { z } from "zod";
import { context, modelName, projectSchema, reply } from "../out/model.js";
import { createProjectAgent, localModels } from "./openclaw.mjs";

const turn = z.strictObject({
  revision: z.int().positive(),
  question: z.string().trim().min(1).max(2000),
  frame: z.int().nonnegative(),
  selected: z.string().max(64).optional(),
  project: projectSchema,
});
const unavailable = "OpenClaw unavailable. Check OpenShell, Docker and the local Ollama model.";

async function blocked() {
  throw Error("Unavailable in the native panel");
}

export function studioAgent({ root, model, read, publish }) {
  modelName.parse(model);
  let agent;
  const machine = createMachine({
    initial: "idle",
    context: { id: 0 },
    states: {
      idle: {
        on: {
          ask: {
            target: "asking",
            guard: ({ context, event }) => Number.isSafeInteger(event.id) && event.id > context.id,
            actions: assign({ id: ({ event }) => event.id }),
          },
        },
      },
      asking: {
        invoke: {
          src: fromPromise(async ({ input, signal }) => {
            const { question, selected, project, frame } = turn.parse(read(input));
            if (selected && !project.clips.some((c) => c.id === selected)) {
              throw Error("Unknown selection");
            }
            if (!(await localModels(signal)).includes(model)) {
              throw Error("Local model unavailable");
            }
            signal.throwIfAborted();
            agent ??= createProjectAgent(root, undefined, []);
            // Only the existing broker can run OpenClaw. The prompt contains
            // the same bounded projection as the desktop, never the manifest.
            const prompt = context(project, question, frame, selected);
            const response = await agent.ask(prompt, false, model, {
              signal,
              question,
              selected,
              project,
              networkRequest: blocked,
              stageImage: blocked,
              analyze: blocked,
            });
            signal.throwIfAborted();
            return reply.parse(response);
          }),
          input: ({ context }) => context.id,
          onDone: {
            target: "idle",
            actions: ({ context, event }) => publish(context.id, event.output),
          },
          onError: {
            target: "idle",
            actions: ({ context }) => publish(context.id, { answer: unavailable, edits: [] }),
          },
        },
        on: {
          cancel: {
            guard: ({ context, event }) => event.id === context.id,
            target: "idle",
          },
        },
        after: {
          180_000: {
            target: "idle",
            actions: ({ context }) =>
              publish(context.id, { answer: "OpenClaw timed out.", edits: [] }),
          },
        },
      },
    },
  });
  const actor = createActor(machine).start();
  return {
    command(line) {
      const parts = /^(ask|cancel) ([1-9][0-9]{0,14})$/.exec(line);
      if (parts) {
        actor.send({ type: parts[1], id: Number(parts[2]) });
      }
    },
    async close() {
      actor.stop();
      await agent?.close();
    },
  };
}

async function main() {
  const { CLAWCUT_SESSION: dir, CLAWCUT_PROJECT: root, CLAWCUT_AGENT_MODEL: model } = process.env;
  if (!dir || !root || !fs.statSync(root).isDirectory() || !fs.statSync(dir).isDirectory()) {
    throw Error("A local Clawcut session is required.");
  }
  const bridge = studioAgent({
    root,
    model,
    read(id) {
      const file = path.join(dir, "ask-" + id);
      if (fs.lstatSync(file).size > 32 << 20) {
        throw Error("Project too large");
      }
      const raw = fs.readFileSync(file, "utf8");
      fs.unlinkSync(file);
      return JSON.parse(raw);
    },
    publish(id, result) {
      const file = path.join(dir, "reply-" + id);
      fs.writeFileSync(file + ".tmp", JSON.stringify(result), { flag: "wx", mode: 0o600 });
      fs.renameSync(file + ".tmp", file);
    },
  });
  const input = createInterface({ input: process.stdin });
  try {
    for await (const line of input) {
      bridge.command(line);
    }
  } finally {
    await bridge.close();
  }
}

if (import.meta.main) {
  await main();
}
