import { defineConfig } from "vite-plus";
import { configDefaults } from "vite-plus/test/config";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const exclude = [...configDefaults.exclude, "**/.clawcut/**"];
// Every test file that calls listenEditor, directly or through a fixture.
const pipeTests = [
  "desktop/editor-mcp.test.jsx",
  "desktop/mcp-socket.test.mjs",
  "desktop/skill-mcp.test.mjs",
  "desktop/transcript-updates.test.mjs",
];

export default defineConfig({
  base: "./",
  staged: {
    "{src,desktop}/**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}": "vp lint -c vite.lint.config.ts",
    "{src,desktop}/**/*": "vp fmt --check --no-error-on-unmatched-pattern",
  },
  test: {
    exclude,
    // Windows MCP fixtures share the current account's exclusive named pipe.
    // Run those files one at a time, then run everything else in parallel.
    ...(process.platform === "win32" && {
      projects: [
        {
          extends: true as const,
          test: {
            name: "pipe",
            include: pipeTests,
            maxWorkers: 1,
            sequence: { groupOrder: 0 },
          },
        },
        {
          extends: true as const,
          test: {
            name: "parallel",
            exclude: [...exclude, ...pipeTests],
            sequence: { groupOrder: 1 },
          },
        },
      ],
    }),
  },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: "react",
              test: /node_modules[\\/](?:react|react-dom|scheduler|use-sync-external-store)[\\/]/,
            },
            { name: "domains", test: /node_modules[\\/]tldts(?:-core)?[\\/]/ },
            { name: "ui", test: /node_modules[\\/](?:@base-ui|@floating-ui)[\\/]/ },
            { name: "tanstack", test: /node_modules[\\/]@tanstack[\\/]/ },
            { name: "zod", test: /node_modules[\\/]zod[\\/]/ },
          ],
        },
      },
      onwarn(warning, warn) {
        // The Electron renderer is entirely client-side. Rolldown drops these directives.
        if (warning.code === "MODULE_LEVEL_DIRECTIVE" && warning.message.includes('"use client"')) {
          return;
        }
        warn(warning);
      },
    },
  },
  plugins: [react(), tailwindcss()] as unknown as import("vite-plus").PluginOption[],
});
