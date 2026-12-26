import fs from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { cli, runtime, version } from "./subscriptions.mjs";

const notice = (message) => process.stdout.write(message + "\n");
async function login(plan) {
  const { name, home, env, profile, verifyProfile } = plan;
  if (!process.stdin.isTTY) {
    throw Error("Use an interactive terminal for " + name + " sign-in.");
  }
  if (plan.key === "copilot") {
    notice(
      "Follow the GitHub device sign-in instructions in this terminal. Keep the one-time code private.",
    );
    execFileSync(process.execPath, [cli, "models", "auth", "login-github-copilot", "--yes"], {
      cwd: home,
      env,
      stdio: "inherit",
    });
  } else {
    notice("Sign in with ChatGPT and approve plan sharing for OpenClaw in your browser.");
    const level = process.env.CLAWCUT_LOG_LEVEL?.trim().toLowerCase();
    execFileSync(
      process.execPath,
      [
        "--import",
        new URL("./chatgpt-auth-diagnostics.mjs", import.meta.url).href,
        cli,
        "models",
        "auth",
        "login",
        "--provider",
        "openai",
        "--method",
        "siwc",
        "--profile-id",
        profile,
      ],
      {
        cwd: home,
        env: {
          ...env,
          CLAWCUT_LOG_LEVEL: level === "debug" || level === "trace" ? level : "info",
        },
        stdio: "inherit",
      },
    );
  }
  if (!(await verifyProfile())) {
    throw Error(name + " sign-in did not complete.");
  }
}

export async function setupSubscription(plan) {
  const { home, setupResult } = plan;
  await fs.mkdir(home, { recursive: true, mode: 0o700 });
  await fs.rm(setupResult, { force: true });
  try {
    await connect(plan);
    await fs.rm(setupResult, { force: true });
    await fs.writeFile(setupResult, "connected", { flag: "wx", mode: 0o600 });
    notice(plan.name + " is connected. Choose a model in the Clawcut Agent panel.");
  } catch (error) {
    // Preserve a more specific failure reported by the login process.
    await fs.writeFile(setupResult, "failed", { flag: "wx", mode: 0o600 }).catch(() => {});
    const failure = await fs.readFile(setupResult, "utf8").catch(() => "");
    if (failure !== "certificate") {
      throw error;
    }
    process.exitCode = 1;
    notice("Sign-in stopped because OpenClaw couldn’t verify the certificate for auth.openai.com.");
  }
}
async function connect(plan) {
  const { name, provider, env, profile, inventory, catalog, command, verifyProfile } = plan;
  const discover = () => command(["models", "list", "--all", "--refresh", "--provider", provider]);
  if (!(await fs.stat(cli).catch(() => null))) {
    notice("Installing the OpenClaw provider CLI for " + name + "…");
    execFileSync(
      process.env.npm_execpath ? process.execPath : "npm",
      [
        ...(process.env.npm_execpath ? [process.env.npm_execpath] : []),
        "install",
        "--prefix",
        runtime,
        "--install-strategy=nested",
        "--no-audit",
        "--no-fund",
        "--save-exact",
        "openclaw@" + version,
      ],
      { stdio: "inherit" },
    );
  }
  const config = {
    plugins: { allow: [provider] },
    auth: { order: { [provider]: [profile] } },
    models: { catalogRefresh: { enabled: false } },
    update: { checkOnStart: false },
  };
  await fs
    .writeFile(env.OPENCLAW_CONFIG_PATH, JSON.stringify(config), { flag: "wx", mode: 0o600 })
    .catch(
      /** @param {unknown} error */ (error) => {
        if (!(error instanceof Error) || error.code !== "EEXIST") {
          throw error;
        }
      },
    );
  // The renderer only advertises models verified by the latest successful setup.
  await fs.writeFile(inventory, "[]", { mode: 0o600 });
  const known = await verifyProfile();
  if (!known) {
    await login(plan);
  }
  const result = await discover();
  let models = catalog(result);
  if (
    known &&
    result.providerOutcomes?.some(
      (row) => row.provider === provider && row.status === "auth-rejected",
    )
  ) {
    notice(name + " rejected the saved sign-in. Sign in again.");
    await login(plan);
    models = catalog(await discover());
  }
  if (!models.length) {
    throw Error(
      "No eligible " + name + " models found. Check your plan and organization settings.",
    );
  }
  await fs.writeFile(inventory, JSON.stringify(models), { mode: 0o600 });
}
