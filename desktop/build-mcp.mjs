import { spawnSync } from "node:child_process";
import { adapterTarget } from "./mcp-adapter.mjs";

const { adapter } = adapterTarget({ development: !process.argv.includes("--production") });
if (adapter) {
  const result = spawnSync(
    "go",
    ["build", "-trimpath", "-buildvcs=false", "-ldflags=-s -w", "-o", adapter, "."],
    {
      cwd: new URL("../cmd/clawcut-mcp/", import.meta.url),
      env: {
        ...process.env,
        CGO_ENABLED: "0",
        GOOS: "darwin",
        GOARCH: process.arch === "x64" ? "amd64" : process.arch,
      },
      stdio: "inherit",
    },
  );
  if (result.error) {
    throw Error("Cannot start Go. Run mise install go and retry with mise exec.", {
      cause: result.error,
    });
  }
  process.exitCode = result.status ?? 1;
  if (result.status === 0) {
    process.stdout.write("Built " + adapter + "\n");
  }
}
