// Exercise a real renderer over stdio, without any debug hooks in the package.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { z } from "zod";
import { adapterTarget } from "../desktop/mcp-adapter.mjs";
import { executable, helper } from "../desktop/product.mjs";
import { python } from "../desktop/python.mjs";

const development = process.argv.includes("--dev");
const command = development ? adapterTarget({ development: true }).adapter : helper;
const root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), "cc-")));
const profile = path.join(root, "Démo profile");
const project = path.join(root, "Vidéo test");
const name = path.basename(root);
const destination = path.join(root, "Cut été.mp4");
const source = path.join(root, "Import été.mp4");
const env = {
  ...process.env,
  HOME: root,
  ...(development ? { CLAWCUT_DEV_PROFILE: profile } : {}),
  CLAWCUT_PYTHON: python,
  CLAWCUT_OPENSHELL: path.join(root, "absent"),
};
await fs.mkdir(profile);
await fs.mkdir(project);
await fs.writeFile(
  path.join(project, "project.json"),
  JSON.stringify({
    version: 1,
    name,
    portrait: false,
    assets: [],
    clips: [],
    notes: [],
    markers: [],
  }),
);
await fs.writeFile(
  path.join(profile, "settings.json"),
  JSON.stringify({
    projectsDirectory: root,
    lastProject: await fs.realpath(project),
    mcpAlways: true,
    autosave: false,
  }),
);
execFileSync("ffmpeg", [
  "-v",
  "error",
  "-f",
  "lavfi",
  "-i",
  "testsrc2=s=1920x1080:r=30:d=1",
  "-c:v",
  "libx264",
  "-preset",
  "ultrafast",
  source,
]);
const launch = development
  ? [process.execPath, [process.env.npm_execpath, "run", "dev"]]
  : [executable, ["--user-data-dir=" + profile]];
console.log("Running", process.platform, process.arch, ...launch, command);
const app = spawn(...launch, {
  env,
  stdio: ["ignore", "pipe", "inherit"],
  cwd: development ? process.cwd() : root,
});
let pid = development ? undefined : app.pid;
app.stdout.on("data", (chunk) => {
  process.stdout.write(chunk);
  const match = /Electron PID (\d+)/.exec(chunk.toString());
  if (development && match) pid = Number(match[1]);
});
const exit = once(app, "exit");
app.on("exit", (code, signal) => console.log("Exit", code, signal));
const closed = Promise.withResolvers();
let client;
async function until(read, limit = 60000) {
  const deadline = Date.now() + limit;
  while (Date.now() < deadline) {
    assert.equal(app.signalCode, null, "Editor stopped by signal");
    assert.equal(app.exitCode, null, "Editor exited early");
    const value = await read();
    if (value) return value;
    await delay(300);
  }
  throw Error("Timed out waiting for " + read);
}
async function call(name, args = {}) {
  const request = { name, arguments: args };
  let result = await client.callTool(request);
  // A state read immediately after placing media can miss the five-second
  // deadline on a hosted runner. Request one fresh snapshot, never replay an edit.
  if (
    name === "get_editor_state" &&
    Object.keys(args).length === 0 &&
    result.isError &&
    result.content[0].text === "The editor request expired."
  ) {
    console.log("Editor state read expired. Requesting a fresh snapshot.");
    result = await client.callTool(request);
  }
  assert.ok(!result.isError, name + " " + result.content[0].text);
  return JSON.parse(result.content[0].text);
}
const state = () => call("get_editor_state");
async function write(name, args) {
  const result = await call(name, { ...args, revision: (await state()).revision });
  assert.notEqual(result.status, "pending_review", name);
  return result;
}
const action = (action, params) => write("request_action", { action, ...params });
function quit() {
  if (!pid) return;
  if (process.platform === "win32") {
    execFileSync("powershell.exe", [
      "-NoProfile",
      "-Command",
      "if (!(Get-Process -Id " + pid + ").CloseMainWindow()) {exit 1}",
    ]);
  } else {
    process.kill(pid, "SIGTERM");
  }
}
try {
  // The development command compiles the Blood workers with an isolated
  // HOME. Give a cold build its own deadline before timing the connection.
  if (development) await until(() => pid, 180_000);
  await until(async () => {
    const candidate = new Client({ name: "desktop-check", version: "1" });
    try {
      await candidate.connect(
        new StdioClientTransport({
          command,
          args: [],
          env: { HOME: root },
          cwd: root,
          stderr: "ignore",
        }),
      );
      client = candidate;
      return true;
    } catch {
      await candidate.close();
    }
  });
  client.onclose = closed.resolve;
  const { tools } = await client.listTools();
  assert.ok(tools.some((tool) => tool.name === "get_editor_state"));
  assert.ok(tools.some((tool) => tool.name === "propose_sequence"));
  assert.match(client.getInstructions(), /propose_sequence/);
  const initial = await until(() => state().catch(() => null));
  // Never act on a user's running editor.
  if (initial.name !== name) {
    console.error("Unexpected project. Disposable profile entries", await fs.readdir(profile));
  }
  assert.equal(initial.name, name);
  // The review machine starts in Review until it loads the profile's grant.
  const ready = () =>
    until(async () => {
      const current = await state();
      assert.equal(current.name, name);
      return current.direct;
    });
  await ready();
  const { skills } = await client.request(
    { method: "skills/list", params: {} },
    z.object({ skills: z.array(z.object({ uri: z.string() })) }),
  );
  const uri = skills.find((skill) => skill.uri.endsWith("/clean-opening/SKILL.md"))?.uri;
  assert.ok(uri);
  const assembly = skills.find((skill) => skill.uri.endsWith("/assemble-video/SKILL.md"));
  assert.ok(assembly);
  assert.match(
    (await client.readResource({ uri: assembly.uri })).contents[0].text,
    /propose_sequence/,
  );
  const { skill } = await client.request(
    { method: "skills/get", params: { uri } },
    z.object({ skill: z.object({ uri: z.string() }) }),
  );
  assert.equal(skill.uri, uri);
  assert.ok((await client.readResource({ uri })).contents[0].text.length);
  console.log("Connected to", tools.length, "tools and", skills.length, "skills");
  const { assetId } = await write("import_media", {
    name: path.basename(source),
    data: await fs.readFile(source, "base64"),
  });
  assert.ok(assetId);
  await write("propose_edits", { edits: [{ op: "place", asset: assetId, track: "video" }] });
  assert.equal((await state()).duration, 30);
  await action("seek", { frame: 3 });
  assert.equal((await state()).playhead, 3);
  await action("play");
  await until(async () => (await state()).playhead > 3, 15000);
  await action("pause");
  await action("save");
  await until(async () => !(await state()).unsaved);
  await write("open_project", { path: project });
  await ready();
  assert.equal((await state()).clips[0].asset, assetId);
  const result = await write("export_video", { path: destination, resolution: "1080p", fps: 30 });
  assert.equal(result.status, "exported");
  const info = JSON.parse(
    execFileSync("ffprobe", [
      "-v",
      "error",
      "-select_streams",
      "v",
      "-show_entries",
      "stream=nb_frames,width,height",
      "-of",
      "json",
      destination,
    ]),
  );
  assert.deepEqual(info.streams[0], { width: 1920, height: 1080, nb_frames: "30" });
  console.log("Import, preview, edit, save, reopen and export passed");
  quit();
  const timeout = AbortSignal.timeout(20000);
  const [code] = await Promise.race([
    Promise.all([exit, closed.promise]).then(([result]) => result),
    once(timeout, "abort").then(() => {
      throw Error("Shutdown timed out");
    }),
  ]);
  assert.equal(code, 0);
  console.log("Editor and MCP helper exited");
} finally {
  if (app.exitCode === null && app.signalCode === null) {
    if (pid) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {}
    }
    app.kill();
  }
  await client?.close();
  await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
