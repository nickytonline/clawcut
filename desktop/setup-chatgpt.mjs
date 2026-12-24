import fs from "node:fs/promises";
import { execFileSync } from "node:child_process";
import {
  catalog,
  cli,
  command,
  env,
  home,
  inventory,
  profile,
  runtime,
  setupFailure,
  verifyChatGPTProfile,
  version,
} from "./chatgpt.mjs";

const notice = (message) => process.stdout.write(message + "\n");
const login = async () => {
  if (!process.stdin.isTTY) {
    throw Error("Use an interactive terminal for ChatGPT sign-in.");
  }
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
  if (!(await verifyChatGPTProfile())) {
    throw Error("ChatGPT sign-in did not complete.");
  }
};
const discover = async () =>
  catalog(await command(["models", "list", "--all", "--refresh", "--provider", "openai"]));
export async function setupChatGPT() {
  await fs.mkdir(home, { recursive: true, mode: 0o700 });
  await fs.rm(setupFailure, { force: true });
  try {
    await connect();
    await fs.rm(setupFailure, { force: true });
  } catch (error) {
    // Preserve a more specific failure reported by the login process.
    await fs.writeFile(setupFailure, "failed", { flag: "wx", mode: 0o600 }).catch(() => {});
    const failure = await fs.readFile(setupFailure, "utf8").catch(() => "");
    if (failure !== "certificate") {
      throw error;
    }
    process.exitCode = 1;
    notice("Sign-in stopped because OpenClaw couldn’t verify the certificate for auth.openai.com.");
  }
}
async function connect() {
  if (!(await fs.stat(cli).catch(() => null))) {
    notice("Installing the OpenClaw provider CLI for ChatGPT…");
    execFileSync(
      "npm",
      [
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
    plugins: { allow: ["openai"] },
    auth: { order: { openai: [profile] } },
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
  const known = await verifyChatGPTProfile();
  // The renderer only advertises models verified by the latest successful setup.
  await fs.writeFile(inventory, "[]", { mode: 0o600 });
  if (!known) {
    await login();
  }
  let models = await discover();
  if (!models.length && known) {
    notice("Could not verify ChatGPT model access. Check plan sharing.");
    await login();
    models = await discover();
  }
  if (!models.length) {
    throw Error("No eligible GPT models found. Check ChatGPT plan sharing and workspace settings.");
  }
  await fs.writeFile(inventory, JSON.stringify(models), { mode: 0o600 });
  notice("ChatGPT is connected. Choose a ChatGPT model in the Clawcut Agent panel.");
}
