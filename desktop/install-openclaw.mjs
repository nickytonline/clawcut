// The build context contains only the sandbox image files, never the project.
import { execFileSync } from "node:child_process";
import path from "node:path";

execFileSync(
  "docker",
  ["build", "--tag", "clawcut-agent:2026.12.14-gateway", path.join(import.meta.dirname, "sandbox")],
  { stdio: "inherit" },
);
