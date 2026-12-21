// The build context contains only the sandbox image files, never the project.
import { execFileSync } from "node:child_process";
import path from "node:path";

if (!process.argv.includes("--chatgpt-only")) {
  execFileSync(
    "docker",
    ["build", "--tag", "clawcut-media:3", path.join(import.meta.dirname, "media-sandbox")],
    { stdio: "inherit" },
  );
  execFileSync(
    "docker",
    [
      "build",
      "--tag",
      "clawcut-agent:2026.12.14-node26.15.1",
      path.join(import.meta.dirname, "sandbox"),
    ],
    { stdio: "inherit" },
  );
}

if (process.argv.includes("--chatgpt-only") || process.argv.includes("--chatgpt")) {
  const { setupChatGPT } = await import("./setup-chatgpt.mjs");
  await setupChatGPT();
}
