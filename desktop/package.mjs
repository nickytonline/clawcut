import { packager } from "@electron/packager";
import { copyFile, mkdir, stat } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { adapterTarget } from "./mcp-adapter.mjs";
import { product, executable, helper } from "./product.mjs";

await packager({
  dir: process.cwd(),
  name: "Clawcut",
  appBundleId: "com.clawcut.editor",
  icon: path.resolve(
    import.meta.dirname,
    "icons/icon" + { darwin: ".icns", win32: ".ico", linux: ".png" }[process.platform],
  ),
  out: path.dirname(product),
  overwrite: true,
  asar: false,
  prune: true,
  // Only ship the worker, renderer, compiled shared model and desktop runtime.
  // Exclude checkout state (including .env.local, .venv and the agent runtime).
  ignore: [
    /^\/(?!(?:node_modules|desktop|dist|backend|out)(?:\/|$)|package\.json$|LICENSE$)/,
    /^\/out\/(?![^/]+\.js$|clawcut-camera$|clawcut\.(?:dylib|so|dll)$)/,
    /^\/desktop\/(?:blood-macos(?:\/|$)|package-blood(?:-files)?\.mjs$)/,
    /^\/desktop\/(?:.*\.(?:test|fixture)\.|(?:dev|package|build-mcp|start|prerequisites)\.mjs$)/,
    /\/__pycache__(?:\/|$)/,
  ],
});
await mkdir(path.dirname(helper), { recursive: true });
await copyFile(adapterTarget().adapter, helper);
if (process.platform === "darwin") {
  execFileSync(
    "codesign",
    ["--force", "--deep", "--sign", "-", path.join(product, "Clawcut.app")],
    { stdio: "inherit" },
  );
}
const app = path.join(
  path.dirname(helper),
  process.platform === "darwin" ? "../Resources/app" : "app",
);
const required = [
  executable,
  helper,
  ...[
    "package.json",
    "desktop/main.mjs",
    "desktop/preload.cjs",
    "dist/index.html",
    "backend/media.py",
    "out/model.js",
    "out/blood-bytes.js",
    "out/clawcut." + { darwin: "dylib", win32: "dll", linux: "so" }[process.platform],
  ].map((name) => path.join(app, name)),
];
await Promise.all(
  required.map(async (file) => {
    const info = await stat(file);
    if (!info.isFile() || !info.size) {
      throw Error("Missing or empty build output: " + file);
    }
  }),
);
process.stdout.write(
  "Built " + executable + "\nLaunch with npm start. No development server is needed.\n",
);
