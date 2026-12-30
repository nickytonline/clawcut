import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import path from "node:path";
import electron from "electron";
import { createServer } from "vite-plus";

let child, timer, mcpTimer;
let rebuildModel = false;
function rebuild(script) {
  return (
    spawnSync(process.execPath, [process.env.npm_execpath, "run", script], {
      stdio: "inherit",
    }).status === 0
  );
}
function restart() {
  if (rebuildModel) {
    if (!rebuild("build:model")) {
      return;
    }
    rebuildModel = false;
  }
  if (child?.connected) {
    child.send("restart");
  }
}

const server = await createServer({
  server: { host: "127.0.0.1" },
  plugins: [
    {
      name: "clawcut-desktop",
      hotUpdate({ file }) {
        if (this.environment.name !== "client") {
          return;
        }
        const name = path.relative(process.cwd(), file).split(path.sep).join("/");
        if (
          name.startsWith("cmd/blood-mcp/") ||
          /^cmd\/clawcut-mcp\/(?:.*\.go|go\.(?:mod|sum))$/.test(name)
        ) {
          clearTimeout(mcpTimer);
          mcpTimer = setTimeout(() => {
            if (rebuild("build:mcp")) {
              server.config.logger.info(
                "MCP helper rebuilt. Reconnect external clients to use it.",
              );
            } else {
              server.config.logger.error("MCP helper build failed. Save again to retry.");
            }
          }, 150);
          return [];
        }
        if (
          name.startsWith("blood/src/") ||
          name.startsWith("blood/pkg/") ||
          name === "src/blood.ts" ||
          name === "src/model.ts" ||
          name === "src/audio.ts" ||
          name === "src/composition.ts" ||
          name === "src/sequence.ts" ||
          name === "src/editor-tools.ts" ||
          name === "src/device-settings.ts" ||
          name === "src/render-limits.ts" ||
          name === "src/domains.ts" ||
          name === "src/network-ranges.ts" ||
          name === "src/sites.ts" ||
          name === "src/skills.ts"
        ) {
          rebuildModel = true;
        } else if (
          !/^desktop\/(main\.mjs|extract-audio\.mjs|agent-loop\.mjs|agent-tools\.mjs|preview\.mjs|animation\.mjs|composition\.mjs|media-(render|sandbox)\.mjs|openclaw\.mjs|subscriptions\.mjs|openshell(-config)?\.mjs|project-log\.mjs|project-network\.mjs|site-access\.mjs|project-skills\.mjs|project-files\.mjs|asset-insert\.mjs|opening-hold\.mjs|skill-mcp\.mjs|visual-edit\.mjs|clip-inspection\.mjs|edit-intent\.mjs|python\.mjs|web\.mjs|sandbox\/web-request\.cjs|image-import\.mjs|editor-uploads\.mjs|log-files\.mjs|media-mcp\.mjs|editor-mcp\.mjs|mcp-adapter\.mjs|mcp-socket\.mjs|direct-trim\.mjs|review-cuts\.mjs|preload\.cjs)$/.test(
            name,
          )
        ) {
          return;
        }
        clearTimeout(timer);
        timer = setTimeout(restart, 150);
        // The new window will load the shared model after the main process rebuilds.
        return [];
      },
    },
  ],
});
try {
  await server.listen();
  server.printUrls();
  const { port } = server.httpServer.address();
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.once(signal, () => child?.kill(signal));
  }
  // Pass profile paths straight to Electron. npm scripts run through cmd.exe
  // on Windows, which can split or re-encode a path supplied after "npm run dev".
  const profile = process.env.CLAWCUT_DEV_PROFILE;
  const args = profile ? ["--user-data-dir=" + profile, "."] : ["."];
  while (true) {
    child = spawn(electron, args, {
      env: { ...process.env, CLAWCUT_DEV_PORT: String(port), CLAWCUT_DEVTOOLS: "1" },
      stdio: ["inherit", "inherit", "inherit", "ipc"],
    });
    server.config.logger.info("Electron PID " + child.pid);
    const [code, signal] = await once(child, "exit");
    if (code === 75) {
      server.config.logger.info("Restarting Electron…");
      continue;
    }
    if (signal) {
      server.config.logger.error(`Electron exited with ${signal}`);
    }
    process.exitCode = code ?? (signal === "SIGINT" ? 130 : 1);
    break;
  }
} finally {
  clearTimeout(timer);
  clearTimeout(mcpTimer);
  await server.close();
}
