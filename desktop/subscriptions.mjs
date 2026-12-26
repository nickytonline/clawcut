// Host-side provider adapter only. The agent and its tools stay in OpenShell.
// Dedicated state prevents API-key fallback or access to the user's other agents.
import { QueryClient } from "@tanstack/query-core";
import { addAbortListener } from "node:events";
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import fs from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import path from "node:path";
import { z } from "zod";

export const version = "2026.12.14";
export const runtime = path.resolve(import.meta.dirname, "../.clawcut/runtime/npm-" + version);
export const cli = path.join(runtime, "node_modules/openclaw/openclaw.mjs");

// Launch Services starts a fresh login shell. Give an isolated development
// instance a private launcher so Terminal can find the same provider home.
// Keep paths out of shell source, including spaces and metacharacters.
export async function profileLauncher(script, userHome = homedir()) {
  const dir = await fs.mkdtemp(path.join(userHome, ".clawcut-login-"));
  const launcher = path.join(dir, path.basename(script));
  try {
    await fs.writeFile(path.join(dir, "target"), script, { mode: 0o600 });
    await fs.copyFile(new URL("./connect-profile.command", import.meta.url), launcher);
    return launcher;
  } catch (error) {
    await fs.rm(dir, { recursive: true, force: true });
    throw error;
  }
}

export const subscriptions = {
  chatgpt: createSubscription({
    key: "chatgpt",
    name: "ChatGPT",
    tab: "OpenAI",
    provider: "openai",
    profile: "openai:clawcut",
    type: "oauth",
    model: z.string().regex(/^gpt-[a-z0-9.-]{1,80}$/),
  }),
  copilot: createSubscription({
    key: "copilot",
    name: "GitHub Copilot",
    tab: "GitHub Copilot",
    provider: "github-copilot",
    profile: "github-copilot:github",
    type: "token",
    model: z
      .string()
      .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/)
      .refine((id) => !/cloud|embedding/i.test(id)),
  }),
};

function createSubscription({ key, name, tab, provider, profile, type, model }) {
  const home = path.join(homedir(), ".clawcut", key);
  const prefix = provider + "/";
  const inventory = path.join(home, "clawcut-models.json");
  const setupResult = path.join(home, "clawcut-signin-result");

  function overlapsProject(root, resolvedHome) {
    return [home, resolvedHome].some(
      (dir) => dir === root || dir.startsWith(root + path.sep) || root.startsWith(dir + path.sep),
    );
  }

  // Only the Terminal helper can report completion. An inventory may be
  // stale or still being written, even if it already contains models.
  async function setupStatus(root, since) {
    try {
      const real = await fs.realpath(setupResult);
      // Resolve aliases above the account, but never follow a redirected
      // provider directory or result file.
      const resolvedHome = path.join(await fs.realpath(path.dirname(home)), key);
      if (
        real !== path.join(resolvedHome, path.basename(setupResult)) ||
        overlapsProject(root, resolvedHome)
      ) {
        return "waiting";
      }
      const stat = await fs.stat(real);
      if (!stat.isFile() || stat.size > 32 || stat.mtimeMs < since) {
        return "waiting";
      }
      return z.enum(["connected", "certificate", "failed"]).parse(await fs.readFile(real, "utf8"));
    } catch {
      return "waiting";
    }
  }
  const env = {
    HOME: home,
    PATH: process.env.PATH,
    ...(process.platform === "win32"
      ? { USERPROFILE: home, SystemRoot: process.env.SystemRoot }
      : null),
    OPENCLAW_HOME: home,
    OPENCLAW_STATE_DIR: path.join(home, "state"),
    OPENCLAW_CONFIG_PATH: path.join(home, "openclaw.json"),
    CODEX_HOME: path.join(home, "codex"),
  };

  function signedIn(data) {
    const profiles = z
      .object({
        profiles: z.array(z.object({ id: z.string(), provider: z.string(), type: z.string() })),
      })
      .parse(data).profiles;
    return (
      profiles.length === 1 &&
      profiles[0].provider === provider &&
      profiles[0].type === type &&
      profiles[0].id === profile
    );
  }
  async function verifyProfile(signal) {
    return signedIn(await command(["models", "auth", "list", "--provider", provider], "", signal));
  }

  // The pinned OpenClaw version stores profiles in its state database. Check metadata
  // only, including uncheckpointed writes. Unknown layouts always use the live CLI.
  const database = path.join(env.OPENCLAW_STATE_DIR, "state", "openclaw.sqlite");
  const required = [cli, inventory, env.OPENCLAW_CONFIG_PATH, database];
  const optional = [
    database + "-wal",
    path.join(env.OPENCLAW_STATE_DIR, "agents", "main", "agent", "openclaw-agent.sqlite"),
    path.join(env.OPENCLAW_STATE_DIR, "agents", "main", "agent", "openclaw-agent.sqlite-wal"),
    path.join(env.OPENCLAW_STATE_DIR, "client", "credentials.sqlite"),
    path.join(env.CODEX_HOME, "auth.json"),
    path.join(home, ".env"),
    path.join(env.OPENCLAW_STATE_DIR, ".env"),
  ];
  async function profileRevision() {
    try {
      const files = await Promise.all(
        [...required, ...optional].map(async (file) => {
          try {
            const stat = await fs.lstat(file, { bigint: true });
            if (!stat.isFile()) {
              throw Error("Unknown profile layout");
            }
            return [stat.dev, stat.ino, stat.size, stat.ctimeNs, stat.mtimeNs].join("/");
          } catch (error) {
            if (error.code === "ENOENT" && optional.includes(file)) {
              return null;
            }
            throw error;
          }
        }),
      );
      return JSON.stringify(files);
    } catch {
      return undefined;
    }
  }

  const profiles = new QueryClient();
  const lifetime = 5 * 60_000;
  let profileGeneration = 0;

  function forgetProfile() {
    profileGeneration++;
    profiles.clear();
  }

  async function hasProfile(signal) {
    signal?.throwIfAborted();
    const revision = await profileRevision();
    signal?.throwIfAborted();
    if (!revision) {
      return verifyProfile(signal);
    }
    // Share a background check with a concurrent send. Stopping a turn cancels
    // its wait without letting it send a prompt or cancelling other callers.
    const generation = profileGeneration;
    const check = profiles.fetchQuery({
      queryKey: [key + "-profile", revision],
      staleTime: (query) => (query.state.data === true ? lifetime : 0),
      gcTime: lifetime,
      networkMode: "always",
      retry: false,
      queryFn: ({ signal }) => verifyProfile(signal),
    });
    const stopped = Promise.withResolvers();
    const listener = signal && addAbortListener(signal, () => stopped.reject(signal.reason));
    try {
      const valid = await Promise.race([check, stopped.promise]);
      if (!valid) {
        return false;
      }
      const current = await profileRevision();
      signal?.throwIfAborted();
      // Reconnect or failed inference can clear a resolved query without changing any files.
      if (generation === profileGeneration && current !== revision) {
        forgetProfile();
      }
      if (generation !== profileGeneration) {
        const retryGeneration = profileGeneration;
        const fresh = await verifyProfile(signal);
        signal?.throwIfAborted();
        return fresh && retryGeneration === profileGeneration;
      }
      return true;
    } finally {
      listener?.[Symbol.dispose]();
    }
  }

  function warmProfile() {
    void hasProfile().catch(() => {
      // A failed prefetch cannot authorize a send. Report errors on demand.
    });
  }

  function catalog(data) {
    const result = z
      .object({
        models: z.array(z.object({ key: z.string(), available: z.boolean().optional() })),
        providerOutcomes: z
          .array(z.object({ provider: z.string(), status: z.string() }))
          .optional(),
      })
      .parse(data);
    if (
      result.providerOutcomes?.some((row) => row.provider === provider && row.status !== "ready")
    ) {
      return [];
    }
    return [
      ...new Set(
        result.models.flatMap((row) => {
          if (!row.key.startsWith(prefix) || row.available !== true) {
            return [];
          }
          const id = model.safeParse(row.key.slice(prefix.length));
          return id.success ? [id.data] : [];
        }),
      ),
    ];
  }

  // Never follow a link or use an open project as the provider home.
  async function profileDirectory(root) {
    const directory = await fs.lstat(home).catch((/** @type {unknown} */ error) => {
      if (error instanceof Error && error.code === "ENOENT") {
        return null;
      }
      throw error;
    });
    if (!directory) {
      return "missing";
    }
    if (!directory.isDirectory() || overlapsProject(root, await fs.realpath(home))) {
      return "unsafe";
    }
    return "safe";
  }

  // A cleared or missing inventory says nothing about the saved sign-in.
  async function profileStatus(root) {
    if ((await profileDirectory(root)) !== "safe") {
      return "none";
    }
    try {
      for (const entry of [cli, env.OPENCLAW_CONFIG_PATH, env.OPENCLAW_STATE_DIR]) {
        const target = await fs.realpath(entry);
        if (target === root || target.startsWith(root + path.sep)) {
          return "unknown";
        }
      }
      return (await hasProfile()) ? "saved" : "none";
    } catch {
      // A missing helper or unreadable profile must not prevent local sign-out.
      return "unknown";
    }
  }

  async function models(root) {
    try {
      if ((await profileDirectory(root)) !== "safe") {
        return [];
      }
      for (const entry of [cli, inventory]) {
        const real = await fs.realpath(entry);
        if (real === root || real.startsWith(root + path.sep)) {
          return [];
        }
      }
      return model.array().parse(JSON.parse(await fs.readFile(inventory, "utf8")));
    } catch {
      return [];
    }
  }
  function output(data, selected) {
    return z
      .object({
        ok: z.literal(true),
        capability: z.literal("model.run"),
        transport: z.literal("local"),
        provider: z.literal(provider),
        model: z.literal(selected),
        outputs: z.tuple([z.object({ text: z.string().min(1).max(1_048_576) })]),
      })
      .parse(data).outputs[0].text;
  }

  // A running CLI can write account files until it exits.
  const running = new Map();
  let signingOut;

  function signOut(root) {
    signingOut ??= removeProfile(root).finally(() => {
      signingOut = undefined;
    });
    return signingOut;
  }

  async function removeProfile(root) {
    forgetProfile();
    const commands = [...running];
    for (const [child] of commands) {
      child.kill();
    }
    const force = setTimeout(() => {
      for (const [child] of commands) {
        child.kill("SIGKILL");
      }
    }, 5000);
    try {
      await Promise.race([
        Promise.all(commands.map(([, closed]) => closed)),
        delay(10_000, undefined, { ref: false }).then(() => {
          throw Error(name + " is still running. Try signing out again.");
        }),
      ]);
    } finally {
      clearTimeout(force);
    }
    const directory = await profileDirectory(root);
    if (directory === "missing") {
      return;
    }
    if (directory !== "safe") {
      throw Error("Clawcut could not remove the " + name + " sign-in.");
    }
    await fs.rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    forgetProfile();
  }

  function command(args, input = "", signal) {
    return new Promise((resolve, reject) => {
      if (signingOut) {
        reject(Error(name + " is signed out."));
        return;
      }
      const fail = () =>
        reject(
          Error(
            "OpenClaw could not access " +
              name +
              ". Check your connection and sign in again in Agent Settings → Models → " +
              tab +
              ".",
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
      running.set(
        child,
        new Promise((closed) => {
          child.once("close", () => {
            running.delete(child);
            closed();
          });
        }),
      );
      child.stdin.on("error", fail);
      child.stdin.end(input);
    });
  }

  async function infer(selected, system, prompt, signal) {
    const id = model.parse(selected);
    try {
      const data = await command(
        ["infer", "model", "run", "--local", "--model", prefix + id, "--prompt-stdin"],
        system + "\n\n" + prompt,
        signal,
      );
      const text = output(data, id);
      // OpenClaw can update its state database during inference.
      if (profiles.getQueryCache().getAll().length) {
        warmProfile();
      }
      return text;
    } catch (error) {
      forgetProfile();
      throw error;
    }
  }

  return {
    key,
    name,
    tab,
    provider,
    profile,
    home,
    inventory,
    setupResult,
    env,
    command,
    signedIn,
    verifyProfile,
    hasProfile,
    forgetProfile,
    warmProfile,
    catalog,
    profileStatus,
    setupStatus,
    models,
    output,
    signOut,
    infer,
  };
}
