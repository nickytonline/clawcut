import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmdirSync } from "node:fs";
import path from "node:path";
import { adapterTarget } from "./mcp-adapter.mjs";

// Agent sandboxes often block Go's shared build cache. Use one in this checkout instead.
function goCache() {
  if (process.env.GOCACHE) {
    return process.env.GOCACHE;
  }
  const shared = spawnSync("go", ["env", "GOCACHE"], { encoding: "utf8" }).stdout?.trim();
  if (!shared || !path.isAbsolute(shared)) {
    return shared;
  }
  try {
    mkdirSync(shared, { recursive: true });
    rmdirSync(mkdtempSync(path.join(shared, "clawcut-")));
    return shared;
  } catch {
    return path.resolve(import.meta.dirname, "../.clawcut/tmp/go-cache");
  }
}

const { adapter } = adapterTarget({ development: !process.argv.includes("--production") });
if (!adapter || !["x64", "arm64"].includes(process.arch)) {
  throw Error("Use x64 or arm64 Node on Windows, Linux or macOS.");
}
mkdirSync(path.dirname(adapter), { recursive: true });
if (process.platform !== "win32") {
  const result = spawnSync("blood", ["build", "relay.main", "-o", adapter], {
    cwd: new URL("../cmd/blood-mcp/", import.meta.url),
    stdio: "inherit",
  });
  if (result.error) {
    throw result.error;
  }
  process.exitCode = result.status ?? 1;
} else {
  const cache = goCache();
  const result = spawnSync(
    "go",
    ["build", "-trimpath", "-buildvcs=false", "-ldflags=-s -w", "-o", adapter, "."],
    {
      cwd: new URL("../cmd/clawcut-mcp/", import.meta.url),
      env: {
        ...process.env,
        ...(cache && { GOCACHE: cache }),
        CGO_ENABLED: "0",
        GOOS: process.platform === "win32" ? "windows" : process.platform,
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
}
if (process.exitCode === 0) {
  process.stdout.write("Built " + adapter + "\n");
}
