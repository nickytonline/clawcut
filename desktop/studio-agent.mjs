// Optional OpenShell host for the Blood window. No renderer or Electron imports.
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { assign, createActor, createMachine, fromPromise } from "xstate";
import { z } from "zod";
import {
  compile,
  context,
  findPausesIntent,
  modelName,
  pauseTargets,
  projectSchema,
  reply,
} from "../out/model.js";
import { runEditorAgent } from "./agent-loop.mjs";
import { createProjectAgent, localModels } from "./openclaw.mjs";

const turn = z.strictObject({
  revision: z.int().positive(),
  question: z.string().trim().min(1).max(2000),
  frame: z.int().nonnegative(),
  selected: z.string().max(64).optional(),
  batch: z.array(z.string().max(64)).max(500).default([]),
  project: projectSchema,
});
const unavailable = "OpenClaw unavailable. Check OpenShell, Docker and the local Ollama model.";

async function blocked() {
  throw Error("Unavailable in the native panel");
}

function pauseReply(clipIds, includeEdges = false) {
  return clipIds.length
    ? { answer: "Finding pauses locally.", edits: [], pauseScan: { clipIds, includeEdges } }
    : { answer: "Which video clips should I review?", edits: [] };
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
            const { question, selected, batch, project, frame } = turn.parse(read(input));
            const ids = new Set(project.clips.map((clip) => clip.id));
            if ((selected && !ids.has(selected)) || batch.some((id) => !ids.has(id))) {
              throw Error("Unknown selection");
            }
            const pauses = findPausesIntent(question);
            if (pauses) {
              const targets = pauseTargets(
                compile(project).clips,
                selected,
                batch,
                pauses.scope,
                frame,
              );
              return pauseReply(targets);
            }
            if (!(await localModels(signal)).includes(model)) {
              throw Error("Local model unavailable");
            }
            signal.throwIfAborted();
            agent ??= createProjectAgent(root, undefined, []);
            // Only the existing broker can run OpenClaw. The prompt contains
            // the same bounded projection as the desktop, never the manifest.
            const prompt = context(
              project,
              question,
              frame,
              selected,
              undefined,
              undefined,
              undefined,
              batch,
            );
            const options = {
              signal,
              question,
              selected,
              batch,
              project,
              planner: true,
              networkRequest: blocked,
              stageImage: blocked,
              analyze: blocked,
            };
            const response = await runEditorAgent(prompt, options, {
              async ask(step) {
                const decision = await agent.ask(step, false, model, options);
                // Only the host can resolve a scan. The model can request review,
                // but cannot send clip IDs, precomputed ranges or an approval.
                return decision.agentCall || decision.invalidDecision
                  ? decision
                  : reply.parse(decision);
              },
              inspect: blocked,
              listGlobals: blocked,
              render: blocked,
              verify: blocked,
              status() {},
            });
            signal.throwIfAborted();
            if (response.pauseScan) {
              return pauseReply(response.pauseScan.clipIds, response.pauseScan.includeEdges);
            }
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
