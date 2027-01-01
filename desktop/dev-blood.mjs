import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { createActor } from "xstate";
import { changeKind, watchMachine } from "./blood-watch.mjs";

const root = path.resolve(import.meta.dirname, "..");
const source = path.join(root, "blood");
const out = path.join(root, "out");
const windows = process.platform === "win32";
const exe = windows ? ".exe" : "";
const dir = fs.mkdtempSync(path.join(out, "blood-dev-"));
const home = path.join(dir, "settings");
const library = path.join(dir, "library");
for (const folder of [home, library]) {
  fs.mkdirSync(folder, { mode: 0o700 });
}
const args = process.argv.slice(2);
if (args.length > 1 || args[0]?.startsWith("-")) {
  throw Error("Usage: npm run dev:blood -- [project folder]");
}
const project = args.length ? [path.resolve(args[0])] : [path.join(dir, "Untitled"), "--new"];
if (!args.length) {
  fs.mkdirSync(project[0]);
}
let child;
let generation = 0;
let modules = 0;

function notify(name, value = "") {
  const file = path.join(home, name);
  fs.writeFileSync(file + ".tmp", value);
  fs.renameSync(file + ".tmp", file);
}

async function compile(command, args, cwd, signal) {
  const proc = spawn(command, args, { cwd, signal, stdio: "inherit" });
  const [code] = await once(proc, "exit");
  if (code !== 0) {
    throw Error("Build failed. Save again to retry.");
  }
}

function launch(binary, projectArgs) {
  const app = spawn(binary, [...projectArgs, "--global-assets", library], {
    env: { ...process.env, CLAWCUT_STUDIO_HOME: home },
    cwd: root,
    stdio: ["ignore", "pipe", "inherit"],
    detached: !windows,
  });
  child = app;
  modules = 0;
  const lines = createInterface({ input: app.stdout });
  lines.on("line", (line) => {
    if (line === "restart-required") {
      process.stdout.write("Incompatible frame. Rebuilding the host.\n");
      actor.send({ type: "CHANGE", kind: "host" });
    } else if (line === "restart-failed") {
      app.emit("restartFailed");
    } else if (line === "reloaded") {
      process.stdout.write("Updated the running window.\n");
    }
  });
  app.once("error", stop);
  app.once("exit", (code) => {
    if (code !== 0 || !fs.existsSync(path.join(home, "resume"))) {
      stop(code === 0 ? null : Error("The editor stopped unexpectedly."));
    }
  });
  process.stdout.write("Watching Blood sources. Close the window to stop.\n");
}

async function build({ input, signal }) {
  const n = ++generation;
  const hot = child && input === "frame" && !windows && modules < 32;
  const flags = ["--frozen", "build", hot ? "dev.frame" : "dev.main", "--dev", "--all-errors"];
  if (hot) {
    const file = path.join(home, "frame-" + n + (process.platform === "darwin" ? ".dylib" : ".so"));
    await compile(
      "blood",
      [...flags, "--emit", "dylib", "--state-type", "dev.Frame", "-o", file],
      source,
      signal,
    );
    modules++;
    notify("reload", String(n));
    return;
  }
  if (input === "resources") {
    await compile(process.execPath, ["desktop/build-blood.mjs"], root, signal);
  }
  const base = path.join(dir, String(n));
  const bin = path.join(base, "out");
  fs.mkdirSync(bin, { recursive: true });
  if (!windows) {
    flags.push("--export-rt");
  }
  const binary = path.join(bin, "Clawcut" + exe);
  await compile("blood", [...flags, "-o", binary], source, signal);
  fs.mkdirSync(path.join(base, "public"));
  fs.copyFileSync(path.join(root, "public/claw.svg"), path.join(base, "public/claw.svg"));
  for (const name of [
    "icons.json",
    "icons.rgba",
    "skills.json",
    "entities.json",
    "suffixes.txt",
    "web.json",
    "render.json",
    "clawcut-panels" + exe,
    "clawcut-preview" + exe,
    "clawcut-transcripts" + exe,
  ]) {
    fs.copyFileSync(path.join(out, name), path.join(bin, name));
  }
  if (!child) {
    return launch(binary, project);
  }
  process.stdout.write("Restarting when the project is saved and idle.\n");
  const failure = new AbortController();
  const failed = () => failure.abort();
  child.once("restartFailed", failed);
  try {
    notify("restart");
    const [code] = await once(child, "exit", { signal: AbortSignal.any([signal, failure.signal]) });
    if (signal.aborted || code !== 0) {
      return;
    }
  } finally {
    child.off("restartFailed", failed);
  }
  const cursor = JSON.parse(fs.readFileSync(path.join(home, "resume"), "utf8"));
  launch(binary, [cursor.project]);
}

function stop(error) {
  watcher.close();
  actor.stop();
  if (error) {
    process.stderr.write(error.message + "\n");
    process.exitCode = 1;
  }
}

const actor = createActor(
  watchMachine(build, (error) => process.stderr.write(error.message + "\n")),
).start();
const watcher = fs.watch(source, { recursive: true }, (_event, file) => {
  const kind = changeKind(file ?? "");
  if (kind) {
    actor.send({ type: "CHANGE", kind });
  }
});
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    if (child) {
      notify("quit");
    } else {
      stop();
    }
  });
}
process.stdout.write("Development profile " + dir + "\n");
actor.send({ type: "CHANGE", kind: "host" });
