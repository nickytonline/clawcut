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
  test: { exclude: [...configDefaults.exclude, "**/.clawcut/**"] },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [{ name: "react", test: /node_modules[\\/](?:react|react-dom|scheduler)[\\/]/ }],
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
