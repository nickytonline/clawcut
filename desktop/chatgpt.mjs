// Host-side provider adapter only. The agent and its tools stay in OpenShell.
// Dedicated state prevents API-key fallback or access to the user's other agents.
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

export const version = "2026.12.14";
export const runtime = path.resolve(import.meta.dirname, "../.clawcut/runtime/npm-" + version);
export const cli = path.join(runtime, "node_modules/openclaw/openclaw.mjs");
export const home = path.join(homedir(), ".clawcut", "chatgpt");
export const profile = "openai:clawcut";
export const inventory = path.join(home, "clawcut-models.json");
export const setupFailure = path.join(home, "clawcut-signin-error");
async function chatgptSetupError(root, since) {
  try {
    const real = await fs.realpath(setupFailure);
    if (real !== setupFailure || real === root || real.startsWith(root + path.sep)) {
      return null;
    }
    const stat = await fs.stat(real);
    if (!stat.isFile() || stat.size > 32 || stat.mtimeMs < since) {
      return null;
    }
    return z.enum(["certificate", "failed"]).parse(await fs.readFile(real, "utf8"));
  } catch {
    return null;
  }
}
export const env = {
  HOME: home,
  PATH: process.env.PATH,
  OPENCLAW_HOME: home,
  OPENCLAW_STATE_DIR: path.join(home, "state"),
  OPENCLAW_CONFIG_PATH: path.join(home, "openclaw.json"),
  CODEX_HOME: path.join(home, "codex"),
};
const model = z.string().regex(/^gpt-[a-z0-9.-]{1,80}$/);
export function signedIn(data) {
  const profiles = z
    .object({
      profiles: z.array(z.object({ id: z.string(), provider: z.string(), type: z.string() })),
    })
    .parse(data).profiles;
  return (
    profiles.length === 1 &&
    profiles[0].provider === "openai" &&
    profiles[0].type === "oauth" &&
    profiles[0].id === profile
  );
}
export async function hasChatGPTProfile(signal) {
  return signedIn(await command(["models", "auth", "list", "--provider", "openai"], "", signal));
}

export function catalog(data) {
  const result = z
    .object({
      models: z.array(z.object({ key: z.string(), available: z.boolean().optional() })),
      providerOutcomes: z.array(z.object({ provider: z.string(), status: z.string() })).optional(),
    })
    .parse(data);
  if (result.providerOutcomes?.some((row) => row.provider === "openai" && row.status !== "ready")) {
    return [];
  }
  return [
    ...new Set(
      result.models.flatMap((row) => {
        if (!row.key.startsWith("openai/") || row.available !== true) {
          return [];
        }
        const id = model.safeParse(row.key.slice(7));
        return id.success ? [id.data] : [];
      }),
    ),
  ];
}
export async function chatgptSetupStatus(root, since) {
  const error = await chatgptSetupError(root, since);
  if (error) {
    return error;
  }
  // A connection check can rediscover exactly the same models. Only a
  // nonempty inventory written after this launch confirms completion.
  return (await chatgptModels(root, since)).length ? "connected" : "waiting";
}

export async function chatgptModels(root, since) {
  try {
    for (const entry of [cli, home, inventory]) {
      const real = await fs.realpath(entry);
      if (real === root || real.startsWith(root + path.sep)) {
        return [];
      }
    }
    if (since !== undefined && (await fs.stat(inventory)).mtimeMs < since) {
      return [];
    }
    return model.array().parse(JSON.parse(await fs.readFile(inventory, "utf8")));
  } catch {
    return [];
  }
}
export function output(data, selected) {
  return z
    .object({
      ok: z.literal(true),
      capability: z.literal("model.run"),
      transport: z.literal("local"),
      provider: z.literal("openai"),
      model: z.literal(selected),
      outputs: z.tuple([z.object({ text: z.string().min(1).max(1_048_576) })]),
    })
    .parse(data).outputs[0].text;
}

export function command(args, input = "", signal) {
  return new Promise((resolve, reject) => {
    const fail = () =>
      reject(
        Error(
          "OpenClaw could not access ChatGPT. Check your connection and sign in again in Agent Settings → Models → OpenAI.",
        ),
      );
    const child = execFile(
      "node",
      [cli, ...args, "--json"],
      { cwd: home, env, signal, timeout: 90_000, maxBuffer: 4_000_000 },
      (error, stdout) => {
        if (error) {
          fail();
          return;
        }
        try {
          resolve(JSON.parse(stdout));
        } catch {
          fail();
        }
      },
    );
    child.stdin.on("error", fail);
    child.stdin.end(input);
  });
}

export async function chatgpt(selected, system, prompt, signal) {
  const id = model.parse(selected);
  const data = await command(
    ["infer", "model", "run", "--local", "--model", "openai/" + id, "--prompt-stdin"],
    system + "\n\n" + prompt,
    signal,
  );
  return output(data, id);
}
