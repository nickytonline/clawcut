import { defineConfig } from "vite-plus";
import path from "node:path";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
export default defineConfig({
  base: "./",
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
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
});
