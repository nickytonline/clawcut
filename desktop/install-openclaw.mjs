import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { agentImage, mediaImage, findOpenShell, openShellEndpoint } from "./openshell-config.mjs";

const version = "v0.1.12";
// Match the installer verified by the OpenShell integration workflow.
const digest = "83d3bdc5ef140ccfa4cdbca02a0777b8754ebf560d44645b626022db975f97d8";
const appleSilicon = process.platform === "darwin" && process.arch === "arm64";
const notice = (message) => process.stdout.write(message + "\n");
const runtime = path.join(import.meta.dirname, "..", ".clawcut", "runtime");
const devMarker = path.join(runtime, "agent-setup-checked");
const dev = process.argv.includes("--dev");
const build = process.argv.includes("--build");

async function installOpenShell(dockerDesktop) {
  notice("Installing NVIDIA OpenShell " + version + " and its local gateway with Homebrew…");
  const script = execFileSync("curl", [
    "-fsSL",
    "--retry",
    "3",
    "https://raw.githubusercontent.com/ai-openshell/openshell/" + version + "/install.sh",
  ]);
  if (createHash("sha256").update(script).digest("hex") !== digest) {
    throw Error("OpenShell installer checksum mismatch. The installer was not run.");
  }
  // Only seed a new Homebrew gateway. Never change an existing gateway's networking.
  if (dockerDesktop) {
    const prefix = execFileSync("brew", ["--prefix"], { encoding: "utf8" }).trim();
    const config = path.join(prefix, "var", "openshell");
    if (!existsSync(config)) {
      const directory = path.join(config, "gateway.d");
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      const file = "openshell-docker-desktop.toml";
      copyFileSync(
        path.join(import.meta.dirname, file),
        path.join(directory, file),
        constants.COPYFILE_EXCL,
      );
    }
  }
  execFileSync("/bin/sh", ["-s"], {
    input: script,
    stdio: ["pipe", "inherit", "inherit"],
    env: { ...process.env, OPENSHELL_VERSION: version },
  });
  const cli = await findOpenShell();
  if (!cli) {
    throw Error("Add Homebrew to PATH or set CLAWCUT_OPENSHELL in Clawcut’s .env.local.");
  }
  return cli;
}

function usingDockerDesktop() {
  try {
    return (
      execFileSync("docker", ["info", "--format", "{{.OperatingSystem}}"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 5000,
      }).trim() === "Docker Desktop"
    );
  } catch {
    throw Error("Start Docker and check that docker info works.");
  }
}

function imagesReady() {
  try {
    execFileSync("docker", ["image", "inspect", mediaImage, agentImage], {
      stdio: "ignore",
      timeout: 3000,
    });
    return true;
  } catch {
    return false;
  }
}

async function confirmSetup(cli, dockerDesktop) {
  notice(cli ? "Clawcut sandbox images are missing." : "NVIDIA OpenShell is missing.");
  if (process.env.CI || !process.stdin.isTTY || !process.stdout.isTTY) {
    return false;
  }
  if (!cli) {
    notice(
      "Setup installs OpenShell " +
        version +
        " with Homebrew and starts a background gateway service.",
    );
    if (dockerDesktop) {
      notice("New gateways use bridge networking for the Docker Desktop supervisor.");
    }
  }
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await prompt.question(
      "Set up OpenShell and build the sandbox images now? [y/N] ",
    );
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    prompt.close();
  }
}

async function setupAgent() {
  const endpoint = openShellEndpoint();
  const dockerDesktop = usingDockerDesktop();
  let cli = await findOpenShell();
  if (!cli && !appleSilicon) {
    throw Error("Install NVIDIA OpenShell with its Docker driver and start its local gateway.");
  }
  const rebuild = (!dev && !build) || !cli || !imagesReady();
  if (rebuild && (dev || build) && !(await confirmSetup(cli, dockerDesktop))) {
    if (dev) {
      notice("Skipping agent setup. Run npm run setup:openclaw when ready.");
      return;
    }
    throw Error("The desktop build requires OpenShell and both sandbox images.");
  }
  cli ??= await installOpenShell(dockerDesktop);
  const args = ["--gateway-endpoint", endpoint, "sandbox"];
  const env = { HOME: process.env.HOME, PATH: process.env.PATH };
  try {
    execFileSync(cli, [...args, "list"], { env, stdio: "ignore", timeout: 5000 });
  } catch {
    throw Error("Cannot reach the OpenShell gateway at " + endpoint + ". Check openshell status.");
  }
  if (rebuild) {
    // Only send the sandbox image files to Docker, never the project.
    for (const [image, directory] of [
      [mediaImage, "media-sandbox"],
      [agentImage, "sandbox"],
    ]) {
      execFileSync("docker", ["build", "--tag", image, path.join(import.meta.dirname, directory)], {
        stdio: "inherit",
      });
    }
  }
  // A reachable gateway can still have a missing or disconnected Docker driver.
  try {
    execFileSync(
      cli,
      [
        ...args,
        "create",
        "--no-tty",
        "--no-keep",
        "--no-auto-providers",
        "--from",
        agentImage,
        "--policy",
        path.join(import.meta.dirname, "sandbox", "policy.yaml"),
        "--",
        "/usr/bin/true",
      ],
      { env, stdio: ["ignore", "ignore", "inherit"], timeout: 120_000 },
    );
  } catch {
    throw Error(
      "OpenShell could not start the test sandbox. Check the Docker driver and supervisor networking in README.md → OpenShell setup.",
    );
  }
  notice("OpenShell sandbox ready.");
}

if (
  !process.argv.includes("--chatgpt-only") &&
  !(dev && (process.env.CI || existsSync(devMarker)))
) {
  try {
    await setupAgent();
    mkdirSync(runtime, { recursive: true });
    writeFileSync(devMarker, "", { flag: "a" });
  } catch (error) {
    process.stderr.write("Clawcut agent setup failed: " + error.message + "\n");
    process.stderr.write("After fixing the issue, run npm run setup:openclaw.\n");
    if (!dev) {
      process.exit(1);
    }
    notice("Continuing with the editor.");
  }
}

if (process.argv.includes("--chatgpt-only") || process.argv.includes("--chatgpt")) {
  const { setupChatGPT } = await import("./setup-chatgpt.mjs");
  await setupChatGPT();
}
