import { defineConfig } from "vite-plus";
import { configDefaults } from "vite-plus/test/config";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
export default defineConfig({
  base: "./",
  staged: {
    "{src,desktop}/**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}": "vp lint -c vite.lint.config.ts",
    "{src,desktop}/**/*": "vp fmt --check --no-error-on-unmatched-pattern",
  },
  test: {
    exclude: [...configDefaults.exclude, "**/.clawcut/**"],
    // Windows MCP fixtures share the current account's exclusive named pipe.
    fileParallelism: process.platform !== "win32",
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
