import {
  permissions,
  accessFor,
  changeAccess,
  effectiveAccess,
  findTimelineSpeech,
} from "./transcript-access.mjs";
import { startTranscription } from "./transcription.mjs";
import { cancelGroup } from "./worker-group.mjs";
import { transcriptStore } from "./transcript-store.mjs";
import { whisperEngine } from "./transcript-engine.mjs";
import { transcriptUpdates } from "./transcript-updates.mjs";
import { readMetadata } from "./read-metadata.mjs";
import { sessionJobs } from "./session-jobs.mjs";
import { profileLauncher, subscriptions } from "./subscriptions.mjs";
import { app, BrowserWindow, Menu, dialog, ipcMain, net, protocol, shell } from "electron";
import { spawn } from "node:child_process";
import { renameSync } from "node:fs";
import fs from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { localExtraction, audioProposal } from "../out/audio.js";
import { extractAudio, audioStreams } from "./extract-audio.mjs";
import { runEditorAgent } from "./agent-loop.mjs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  chatId,
  editorAction,
  validAction,
  chatContext,
  recentTurns,
  conversation,
  outcome,
  prepareReply,
  mediaJob,
  modelName,
  logLevel,
  assetSchema,
  cardStyle,
  compile,
  context,
  empty,
  projectSchema,
  videoEditIntent,
  inspectClipIntent,
  findPausesIntent,
  pauseTargets,
  transcriptSearch,
  visualRecipe,
  exportOptions,
  defaultExportResolution,
  exportResolution,
  reportSchema,
} from "../out/model.js";
import {
  settingsResponse,
  preferredModel,
  settingInputs,
  transcriptChange,
} from "../out/device-settings.js";
import { sequenceIntent } from "../out/composition.js";
import { renderComposition, installComposition, previewSequence } from "./composition.mjs";
import { projectPath, proposeClipEdit, proposeComposition } from "../out/editor-tools.js";
import { python } from "./python.mjs";
import { previewResponse, playbackMedia } from "./preview.mjs";
import { loadSkills, updateSkills } from "./project-skills.mjs";
import { resolveSkill, requestsSkill, skillDraft } from "../out/skills.js";
import { agentWebTools, projectWeb } from "./web.mjs";
import { domainRule, networkRevocation, webIntent } from "../out/domains.js";
import { networkGrants } from "./network-grants.mjs";
import {
  verifySiteAddress,
  resolveSite,
  savedSites,
  saveSites,
  siteAccess,
} from "./site-access.mjs";
import { siteList, siteOrigin, permissionWarning } from "../out/sites.js";
import { projectNetwork, saveNetwork } from "./project-network.mjs";
import { RenderLimitError, projectLimits, renderLimitReply } from "./media-sandbox.mjs";
import {
  fileIncrease,
  suggestedIncrease,
  renderChange,
  renderOverrides,
  defaultLimits,
} from "../out/render-limits.js";
import { localDestination, projectIdentity, replace } from "./project-files.mjs";
import { exportDestinations, exportPath, saveExportFile, snapshotExport } from "./export-files.mjs";
import { logFiles } from "./log-files.mjs";
import { projectLog } from "./project-log.mjs";
import { animationTarget, makeAnimation } from "./animation.mjs";
import { createProjectAgent, localModels, resolveOpenShell } from "./openclaw.mjs";
import { clarifyEdit, requestedEdits, requestedAction } from "./edit-intent.mjs";
import { visualTarget, localVisual } from "./visual-edit.mjs";
import { inspectClip, inspectionSummary, inspectionContext } from "./clip-inspection.mjs";
import { openingRepair } from "./opening-hold.mjs";
import { globalAssets, removeCopy } from "./global-assets.mjs";
import { assetInsert } from "./asset-insert.mjs";
import { PauseScanError, scanPauses } from "./review-cuts.mjs";
import { directTrim } from "./direct-trim.mjs";
import { runTrim } from "./media-mcp.mjs";
import { inspectUpload, preparedImage, preparedMedia, writeUpload } from "./editor-uploads.mjs";
import { skillCatalog } from "./skill-mcp.mjs";
import { catalog, editorBridge, listenEditor } from "./editor-mcp.mjs";
import { adapterSetup } from "./mcp-adapter.mjs";

const base = path.resolve(import.meta.dirname, "..");
const appIcon = path.join(base, "desktop/icons/icon.png");
app.setName("Clawcut");
// Use the same absolute profile for Chromium and editor settings.
const profile = process.argv
  .find((arg) => arg.startsWith("--user-data-dir="))
  ?.slice("--user-data-dir=".length);
if (profile && path.isAbsolute(profile)) {
  app.setPath("userData", profile);
}
const devPort = process.env.CLAWCUT_DEV_PORT;
const development = !app.isPackaged && devPort && /^\d{1,5}$/.test(devPort);
const page = development
  ? `http://127.0.0.1:${devPort}/`
  : pathToFileURL(path.join(base, "dist/index.html")).href;
let win,
  session,
  dirty = false;
const web = projectWeb(
  () => session,
  () => app.getPath("userData"),
  worker,
);
const bridge = editorBridge(
  () => session,
  (message) => win.webContents.send("editor-call", message),
  (s, data, signal, extension) => inspectUpload(s, data, signal, extension, worker, inside),
  web,
  (s, p, clipIds, signal, includeEdges) =>
    runPauseScan(s, p, clipIds, includeEdges, randomUUID(), signal),
);
async function runPauseScan(s, project, clipIds, includeEdges, request, signal) {
  const controller = new AbortController();
  const jobs = sessionJobs(s);
  if (!jobs.begin("PREVIEW", { controller, request })) {
    throw new PauseScanError("Finish the current agent request or preview, then retry.");
  }
  try {
    const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    return await scanPauses(project, clipIds, (job) => worker(s, job, combined), includeEdges);
  } finally {
    jobs.send({ type: "RENDERED" });
  }
}
let stopMcp;
let speechStore;
const updates = transcriptUpdates(() => session);
function createTranscription(s) {
  speechStore ??= transcriptStore(app.getPath("userData"));
  return startTranscription(
    {
      store: speechStore,
      resolve: (name) => inside(s.root, name),
      engine: whisperEngine(s, worker),
      access: effectiveAccess(s.access),
    },
    (status) => {
      if (session !== s || win.isDestroyed()) {
        return;
      }
      win.webContents.send("transcript-update", { id: s.id, status });
      updates.changed();
    },
  );
}
const logWindows = new Map();
const logDirectory = path.join(app.getPath("userData"), "logs");
const files = logFiles(logDirectory);
const environmentLevel = logLevel.safeParse(
  process.env.CLAWCUT_LOG_LEVEL?.trim().toLowerCase(),
).data;
function loggingSettings() {
  return { level: files.logger.level, overridden: environmentLevel !== undefined };
}
async function showLogDirectory() {
  try {
    await files.flush();
    await fs.mkdir(logDirectory, { recursive: true, mode: 0o700 });
    if (await shell.openPath(logDirectory)) {
      dialog.showErrorBox("Clawcut", "Could not open the logs folder.");
    }
  } catch {
    dialog.showErrorBox("Clawcut", "Could not access the logs folder.");
  }
}
const defaultProjectsDirectory = () => path.join(app.getPath("documents"), "Clawcut");
const defaultGlobalAssetsDirectory = () => path.join(defaultProjectsDirectory(), "global-assets");
const settingsFile = () => path.join(app.getPath("userData"), "settings.json");
const limitsFile = () => path.join(app.getPath("userData"), "render-limits.json");
protocol.registerSchemesAsPrivileged([
  {
    scheme: "cut",
    privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true },
  },
]);
if (development && process.env.CLAWCUT_DEVTOOLS === "1") {
  app.commandLine.appendSwitch("remote-debugging-address", "127.0.0.1");
  app.commandLine.appendSwitch("remote-debugging-port", "9222");
}

async function inside(root, name) {
  const file = path.join(root, name);
  if (!file.startsWith(root + path.sep) || (await fs.realpath(file)) !== file) {
    throw Error("Unsafe project path");
  }
  return file;
}
async function read(root, name) {
  return fs.readFile(await inside(root, name), "utf8");
}
async function save(s, p) {
  if (!sessionJobs(s).begin("SAVE")) {
    throw Error("Save in progress");
  }
  try {
    const next = JSON.stringify(p, null, 2) + "\n";
    const file = path.join(s.root, "project.json");
    if (s.raw === undefined) {
      await fs.writeFile(file, next, { flag: "wx" });
    } else {
      const tmp = path.join(s.root, ".clawcut", randomUUID() + ".json");
      await inside(s.root, ".clawcut");
      await fs.writeFile(tmp, next, { flag: "wx" });
      try {
        if (s.raw !== (await read(s.root, "project.json"))) {
          throw Error("Project changed on disk. Reopen before saving.");
        }
        await fs.rename(tmp, file);
      } finally {
        await fs.unlink(tmp).catch(() => {});
      }
    }
    s.raw = next;
  } finally {
    sessionJobs(s).send({ type: "SAVED" });
  }
}
const retiring = new Set();
function retire(next, request) {
  if (!session) {
    return;
  }
  const previous = session;
  session = undefined;
  previous.speech?.stop();
  updates.changed();
  bridge.retire(previous, next, request);
  previous.log.record("Clawcut", "project.closed", "Project closed");
  const exported = sessionJobs(previous).close();
  networkGrants(previous).close();
  siteAccess(previous).close();
  previous.scrubAudio?.abort();
  previous.playback.close();
  previous.globalPlayback?.close();
  const cleanup = Promise.allSettled([previous.agent.close(), exported]);
  retiring.add(cleanup);
  void cleanup.finally(() => retiring.delete(cleanup));
}
function startAgent(s) {
  const { domains, approved } = s.network;
  s.log.record(
    "Clawcut",
    "network.policy",
    !approved
      ? "Unapproved project settings. External access is blocked until you review Project Settings."
      : domains.length
        ? "Applying read-only HTTPS access to " + domains.length + " project domain(s)"
        : "External network access blocked by default",
  );
  s.agent = createProjectAgent(
    s.root,
    s.log,
    approved ? domains : [],
    () => networkGrants(s).rules,
  );
  s.agent.setSkills(s.skills);
}

async function applyNetwork(s, grants) {
  if (s.agent.status() === "ready") {
    try {
      await s.agent.setNetwork(s.network.approved ? s.network.domains : [], grants);
      s.log.record("Clawcut", "network.policy", "Updated live OpenShell network permissions");
      return;
    } catch {
      // The saved list or reduced session scope already took effect in the
      // broker. Retire the old sandbox before starting with those rules.
      s.log.record(
        "Clawcut",
        "network.policy",
        "Restarting OpenShell with the updated permissions",
      );
    }
  }
  // No ready gateway to patch. Supersede a pending startup with the new list.
  await s.agent.close();
  if (s !== session) {
    throw Error("Project changed.");
  }
  startAgent(s);
}

function syncSkills(s, items) {
  s.skills = items;
  s.agent.setSkills(items);
  return items;
}

function checkSwitch(expected) {
  if (expected && (session !== expected || dirty || sessionJobs(expected).blocksSwitch)) {
    throw Error("The project changed or is busy.");
  }
}
function createPlayback(root) {
  return playbackMedia(root, inside, (source, signal) =>
    worker({ root }, { op: "proxy", path: source }, signal),
  );
}
async function activate(next, expected, request) {
  next.network = await projectNetwork(next.root, app.getPath("userData"));
  next.skills = await loadSkills(next.root, app.getPath("userData")).catch(() => []);
  next.accessKey = (await projectIdentity(next.root)).key;
  next.access = await withSettings(async (settings) => {
    next.renderOverrides = (await readProjectRenders(settings))[next.accessKey];
    return accessFor(settings, next.accessKey);
  });
  checkSwitch(expected);
  retire(next, request);
  next.playback = createPlayback(next.root);
  session = next;
  for (const [kind, window] of logWindows) {
    void window.loadURL(logPage(next, kind));
  }
  session.log = projectLog(
    session.id,
    () => {
      if (session === next) {
        logWindows.get("project")?.webContents.send("command", "refreshLogs");
      }
    },
    files,
  );
  session.log.record("Clawcut", "project.opened", "Project opened");
  startAgent(next);
  dirty = false;
}
async function shutdown(code) {
  stopMcp?.();
  retire();
  await Promise.allSettled(retiring);
  await speechStore?.close();
  await files.flush();
  app.exit(code);
}
async function choose(create) {
  const settings = await readSettings();
  const result = await dialog.showOpenDialog(win, {
    title: create ? "Choose a new empty project folder" : "Open project folder",
    defaultPath: settings.projectsDirectory,
    properties: ["openDirectory", "createDirectory"],
  });
  if (result.canceled) {
    return null;
  }
  return loadProject(result.filePaths[0], create);
}
async function loadProject(folder, create, expected, request) {
  if (create && expected) {
    // Create only the requested leaf. Never follow a destination symlink.
    projectSchema.shape.name.parse(path.basename(folder));
    try {
      await fs.mkdir(folder);
    } catch (error) {
      if (error.code !== "EEXIST" || !(await fs.lstat(folder)).isDirectory()) {
        throw error;
      }
    }
  }
  const root = await fs.realpath(folder);
  if (!create && !(await fs.stat(await inside(root, "project.json"))).isFile()) {
    throw Error("Invalid project manifest");
  }
  if (create && (await fs.readdir(root)).some((n) => n !== ".DS_Store")) {
    throw Error("Choose an empty folder");
  }
  const raw = create ? undefined : await read(root, "project.json");
  const p = projectSchema.parse(create ? empty(path.basename(root)) : JSON.parse(raw));
  for (const dir of ["media", ".clawcut", ".clawcut/tmp", "exports", "skills"]) {
    await fs.mkdir(path.join(root, dir), { recursive: true });
    await inside(root, dir);
  }
  const next = { root, raw, id: randomUUID() };
  if (create) {
    await save(next, p);
  }
  await activate(next, expected, request);
  // A settings write failure must not leave the renderer on the previous project.
  await updateSettings({ lastProject: root }).catch(() => {
    next.log.record("Clawcut", "settings.failed", "Could not remember the last project");
  });
  return { project: p, id: next.id };
}
async function readSettings() {
  try {
    const settings = JSON.parse(await fs.readFile(settingsFile(), "utf8"));
    return {
      projectsDirectory: path.resolve(settings.projectsDirectory),
      lastProject: projectPath.safeParse(settings.lastProject).data,
      globalAssetsDirectory: z
        .string()
        .refine(path.isAbsolute)
        .safeParse(settings.globalAssetsDirectory).data,
      autosave: settings.autosave !== false,
      exportResolution: exportResolution
        .catch(defaultExportResolution)
        .parse(settings.exportResolution),
      mcpAlways: settings.mcpAlways === true,
      transcriptPermissions: permissions.safeParse(settings.transcriptPermissions).data,
      projectRenders: settings.projectRenders,
      modelChoice: preferredModel.safeParse(settings.modelChoice).data,
      logLevel: logLevel.safeParse(settings.logLevel).data,
    };
  } catch {
    return {
      projectsDirectory: defaultProjectsDirectory(),
      autosave: true,
      exportResolution: defaultExportResolution,
    };
  }
}
let settingsWrite = Promise.resolve();
function updateSettings(change) {
  return withSettings(async (current) => {
    const settings = { ...current, ...change };
    await writeSettings(settings);
    return settings;
  });
}
function withSettings(operation) {
  const pending = settingsWrite.then(async () => operation(await readSettings()));
  settingsWrite = pending.then(
    () => {},
    () => {},
  );
  return pending;
}
// Older versions rewrite settings.json with known keys only. Migrate the
// preview builds' map once and keep project limits independent on rollback.
async function readProjectRenders(settings) {
  let values;
  let migrate = false;
  try {
    values = JSON.parse(await fs.readFile(limitsFile(), "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw error;
    }
    values = settings.projectRenders;
    migrate = values !== undefined;
  }
  const projects = Object.fromEntries(
    Object.entries(values ?? {}).filter(
      ([key, value]) => /^[0-9a-f]{64}$/.test(key) && renderOverrides.safeParse(value).success,
    ),
  );
  if (migrate) {
    await writeDeviceFile(limitsFile(), projects);
  }
  return projects;
}

async function writeSettings({ projectRenders, ...settings }) {
  if (projectRenders !== undefined) {
    await readProjectRenders({ projectRenders });
  }
  await writeDeviceFile(settingsFile(), settings);
}
async function writeDeviceFile(file, settings) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = file + "." + randomUUID() + ".tmp";
  await fs.writeFile(temp, JSON.stringify(settings, null, 2) + "\n", { flag: "wx" });
  await fs.rename(temp, file);
}
function runMediaCommand(args) {
  return new Promise((resolve, reject) => {
    const child = spawn("ffmpeg", ["-nostdin", "-v", "error", "-y", ...args]);
    let err = "";
    child.stderr.on("data", (chunk) => (err += chunk));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(Error(err || "ffmpeg failed"))));
  });
}
async function createStarter(root) {
  const projectFile = path.join(root, "project.json");
  try {
    await fs.access(projectFile);
    const raw = await fs.readFile(projectFile, "utf8");
    return projectSchema.parse(JSON.parse(raw));
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw error;
    }
  }
  await fs.mkdir(path.join(root, "media"), { recursive: true });
  for (const name of await fs.readdir(root)) {
    if (name !== "media" && name !== ".DS_Store") {
      throw Error("The default Clawcut demo folder already contains files");
    }
  }
  const durations = [12, 8, 10, 6];
  // Keep ffmpeg jobs serial so a failed setup leaves no workers writing
  // into the next attempt. The returned paths preserve timeline order.
  const videos = await Array.fromAsync(durations, async (duration, index) => {
    const relative = `media/a${index}.mp4`;
    const hue = [0, 80, 145, 220][index];
    await runMediaCommand([
      "-f",
      "lavfi",
      "-i",
      `testsrc2=s=640x360:r=30:d=${duration}`,
      "-vf",
      `hue=h=${hue},drawbox=x=40:y=40:w=560:h=280:color=black@0.12:t=fill`,
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-crf",
      "32",
      "-pix_fmt",
      "yuv420p",
      path.join(root, relative),
    ]);
    return relative;
  });
  await runMediaCommand([
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=220:duration=36",
    "-c:a",
    "pcm_s16le",
    path.join(root, "media", "a4.wav"),
  ]);
  await runMediaCommand([
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=110:duration=36",
    "-af",
    "volume=0.12",
    "-c:a",
    "libmp3lame",
    "-b:a",
    "48k",
    path.join(root, "media", "a5.mp3"),
  ]);
  const projectSession = {
    root,
    raw: undefined,
    id: randomUUID(),
  };
  const names = [
    "Overview.mp4",
    "Projects.mp4",
    "Insights.mp4",
    "Settings.mp4",
    "Voiceover.wav",
    "Daybreak.mp3",
  ];
  const assets = await Array.fromAsync(
    [...videos, "media/a4.wav", "media/a5.mp3"],
    async (relative, index) => {
      const meta = await worker(projectSession, { op: "prepare", path: relative });
      return assetSchema.parse({ ...meta, id: `a${index}`, path: relative, name: names[index] });
    },
  );
  const project = projectSchema.parse({
    ...empty("Clawcut demo"),
    assets,
    clips: assets.map((asset, index) => ({
      id: `c${index}`,
      asset: asset.id,
      track: index < 4 ? "video" : index === 4 ? "voice" : "music",
      frames: asset.frames,
      offset: 0,
      start: 0,
      layout: "fit",
      fade: false,
      muted: false,
    })),
    notes: [
      {
        id: "n1",
        text: "Hold on the revenue chart before moving to Projects.",
        at: 240,
        status: "open",
      },
      { id: "n2", text: "Check the narration timing here.", at: 705, status: "open" },
    ],
    markers: [
      { id: "b1", at: 360, kind: "beat", text: "Projects" },
      { id: "b2", at: 600, kind: "beat", text: "Insights" },
    ],
  });
  for (const directory of [".clawcut", ".clawcut/tmp", "exports"]) {
    await fs.mkdir(path.join(root, directory), { recursive: true });
  }
  await save(projectSession, project);
  return project;
}
async function openStarter() {
  const settings = await readSettings();
  const { lastProject } = settings;
  if (lastProject && path.isAbsolute(lastProject)) {
    try {
      // Only reopen the canonical folder we remembered, never a replacement symlink.
      if ((await fs.realpath(lastProject)) === lastProject) {
        return await loadProject(lastProject, false);
      }
    } catch {
      // Keep the preference if the project is temporarily unavailable.
    }
  }
  await fs.mkdir(settings.projectsDirectory, { recursive: true });
  const root = path.join(settings.projectsDirectory, "Clawcut demo");
  try {
    await fs.access(root);
  } catch {
    await fs.mkdir(root, { recursive: true });
  }
  const project = await createStarter(root);
  for (const directory of ["media", ".clawcut", ".clawcut/tmp", "exports", "skills"]) {
    await fs.mkdir(path.join(root, directory), { recursive: true });
  }
  const raw = await fs.readFile(path.join(root, "project.json"), "utf8");
  await activate({
    root: await fs.realpath(root),
    raw,
    id: randomUUID(),
  });
  return { id: session.id, project };
}
function worker(s, job, signal, group) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const args = ["-B", path.join(base, "backend/media.py"), s.root];
    if (group) {
      args.push("--controlled");
    }
    const child = spawn(python, args, {
      cwd: base,
      stdio: group ? ["pipe", "pipe", "pipe", "pipe"] : "pipe",
      detached: !!signal && process.platform !== "win32",
      windowsHide: true,
    });
    group?.add(child);
    const cancel = () => {
      if (group) {
        group.delete(child);
      } else {
        // Exports render into a folder that the broker removes. Without
        // SIGKILL, FFmpeg would first finish writing a video nobody will see.
        cancelGroup(child, job.op === "export" ? "SIGKILL" : undefined);
        if (job.op === "export") {
          // Quitting waits for this job. Do not hold the app open if the
          // operating system fails to stop it.
          setTimeout(() => reject(Error("The export did not stop.")), 10_000).unref();
        }
      }
    };
    signal?.addEventListener("abort", cancel, { once: true });
    let out = "",
      err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", reject);
    child.stdin.on("error", reject);
    child.on("close", (code) => {
      signal?.removeEventListener("abort", cancel);
      group?.delete(child);
      if (code !== 0) {
        return reject(Error(err || "Media worker stopped"));
      }
      try {
        resolve(JSON.parse(out));
      } catch {
        reject(Error("Invalid media worker response"));
      }
    });
    child.stdin.end(JSON.stringify(job));
  });
}
async function confirmSites(s, userData, input) {
  const previous = new Map((await savedSites(s, userData)).map((site) => [site.origin, site]));
  const next = await Promise.all(
    Array.from(new Set(siteList.parse(input)), async (origin) => {
      const current = previous.get(origin);
      if (current) {
        return current;
      }
      const site = await resolveSite(new URL(origin));
      if (!site) {
        throw Error("This address is unavailable or cannot be approved.");
      }
      return site;
    }),
  );
  const additions = next.filter((site) => !previous.has(site.origin));
  if (!additions.length) {
    return next;
  }
  // Each addition needs its own native confirmation, one at a time.
  async function confirm(index) {
    const site = additions[index];
    if (!site) {
      return;
    }
    await verifySiteAddress(site.address);
    if (session !== s) {
      throw Error("Project changed.");
    }
    const origin = site.origin;
    const { response } = await dialog.showMessageBox(win, {
      type: "warning",
      buttons: ["Cancel", "Allow for this project"],
      defaultId: 0,
      cancelId: 0,
      message: "Allow " + origin + " for this project?",
      detail:
        permissionWarning +
        "\n\n" +
        site.address +
        " · All paths" +
        (origin.startsWith("http:") ? " · HTTP is unencrypted." : ""),
    });
    if (response !== 1 || session !== s) {
      throw Error("Site access was not approved.");
    }
    return confirm(index + 1);
  }
  await confirm(0);
  return next;
}
function renderBudget(s) {
  return {
    overrides: s.renderOverrides,
    onVerified: ({ fileBytes, reduced }) => {
      s.reducedFileMiB = reduced ? fileBytes / 1024 ** 2 : undefined;
    },
  };
}
async function saveRenderLimits(s, data) {
  const { limits } = renderChange.parse(data);
  const { maxMemoryMiB } = projectLimits();
  if (limits && limits.memoryMiB > maxMemoryMiB) {
    throw Error("The selected memory exceeds the launch limit.");
  }
  const jobs = sessionJobs(s);
  if (!jobs.begin("SAVE_LIMITS")) {
    throw Error("Wait for the current request to finish before changing render limits.");
  }
  try {
    return await updateRenderLimits(s, () => limits);
  } finally {
    jobs.send({ type: "LIMITS_SETTLED" });
  }
}

// Run in the requesting job. A stale retry must never overwrite a custom limit.
function approvedIncrease(input, offer) {
  if (input === undefined) {
    return;
  }
  const increase = fileIncrease.parse(input);
  if (increase.fromMiB !== offer?.fromMiB || increase.toMiB !== offer.toMiB) {
    throw Error("Render limits changed. Retry with the current settings.");
  }
  return increase;
}

async function increaseForRetry(s, increase, signal) {
  await updateRenderLimits(s, (current) => {
    signal.throwIfAborted();
    if (current.fileMiB !== increase.fromMiB || increase.toMiB > current.memoryMiB) {
      throw new RenderLimitError("Render limits changed. Retry with the current settings.");
    }
    return { ...current, fileMiB: increase.toMiB };
  });
  signal.throwIfAborted();
  if (s !== session) {
    throw Error("Project changed.");
  }
}

function updateRenderLimits(s, change) {
  return withSettings(async (settings) => {
    const projects = await readProjectRenders(settings);
    if (s !== session) {
      throw Error("Project changed.");
    }
    const defaults = defaultLimits(projectLimits().maxMemoryMiB);
    // Editing one field under a temporary launch cap must not overwrite
    // the uncapped project preference for the other field.
    const stored = projects[s.accessKey];
    const current = projectLimits(stored).limits;
    const limits = change(current);
    const overrides = {};
    if (limits) {
      for (const key of ["fileMiB", "memoryMiB"]) {
        if (limits[key] === current[key] && stored?.[key] !== undefined) {
          overrides[key] = stored[key];
        } else if (limits[key] !== defaults[key]) {
          overrides[key] = limits[key];
        }
      }
      renderOverrides.parse(overrides);
    }
    if (Object.keys(overrides).length) {
      projects[s.accessKey] = overrides;
    } else {
      delete projects[s.accessKey];
    }
    await writeDeviceFile(limitsFile(), projects);
    s.renderOverrides = overrides;
    return { ...projectLimits(overrides), reducedFileMiB: s.reducedFileMiB };
  });
}

async function agentSettings(s) {
  const sessionGrants = networkGrants(s).rules;
  const sites = (await savedSites(s, app.getPath("userData"))).map((site) => site.origin);
  const temporarySites = siteAccess(s).temporary.map((site) => site.origin);
  return {
    folder: s.root,
    globalAssetsDirectory:
      (await readSettings()).globalAssetsDirectory ?? defaultGlobalAssetsDirectory(),
    ...s.network,
    ...(sessionGrants.length ? { sessionGrants } : null),
    ...(sites.length ? { sites } : null),
    ...(temporarySites.length ? { temporarySites } : null),
  };
}

async function globalDirectory() {
  const { globalAssetsDirectory } = await readSettings();
  if (globalAssetsDirectory) {
    return globalAssetsDirectory;
  }
  const folder = defaultGlobalAssetsDirectory();
  await fs.mkdir(folder, { recursive: true, mode: 0o700 });
  return inside(await fs.realpath(path.dirname(folder)), "global-assets");
}

const globals = globalAssets(globalDirectory, inside, prepareCopy);

async function prepareCopy(root, file, name, originalName) {
  const id = randomUUID();
  const relative = "media/" + id + path.extname(file).toLowerCase();
  await inside(root, "media");
  await inside(root, ".clawcut");
  await fs.copyFile(file, path.join(root, relative), fs.constants.COPYFILE_EXCL);
  try {
    const meta = await worker({ root }, { op: "prepare", path: relative });
    return assetSchema.parse({ ...meta, id, path: relative, name, originalName });
  } catch (error) {
    await removeCopy(root, { path: relative, id });
    throw error;
  }
}

async function importMedia(s, one) {
  const result = await dialog.showOpenDialog(win, {
    properties: one ? ["openFile"] : ["openFile", "multiSelections"],
    filters: [
      {
        name: "Media",
        extensions: [
          "mp4",
          "mov",
          "m4v",
          "webm",
          "mkv",
          "avi",
          "mp3",
          "aac",
          "wav",
          "m4a",
          "flac",
          "ogg",
          "png",
          "jpg",
          "jpeg",
          "webp",
        ],
      },
    ],
  });
  const assets = [];
  for (const file of result.filePaths) {
    assets.push(await prepareCopy(s.root, file, path.basename(file)));
  }
  return assets;
}

// Agent and local MCP proposals use the same host decoder and disposable
// offline sandbox. Only the approved copy is written to project media.
async function renderPicture(s, p, request, video, still, program, signal, log) {
  const cli = await resolveOpenShell(s.root);
  const rendered = await makeAnimation(
    cli,
    await inside(s.root, video ? video.path : still.path),
    p.portrait,
    program,
    signal,
    log,
    video ? { ...video, audio: p.assets.find((a) => a.id === video.asset)?.audio } : undefined,
    renderBudget(s),
  );

  return {
    request,
    base: JSON.stringify(p),
    bytes: rendered.bytes,
    preview: {
      ...rendered.preview,
      token: randomUUID(),
      source: video ? video.asset : still.id,
      ...(video ? { replaceClip: video.id } : null),
    },
  };
}

// Only validated match flags and geometry can return to the model.
async function verifyPicture(project, pending, clip, from, to, signal) {
  const root = await fs.mkdtemp(path.join(tmpdir(), "clawcut-check-"));
  try {
    await fs.mkdir(path.join(root, "media"));
    await fs.writeFile(path.join(root, "media/preview.mp4"), pending.bytes, {
      flag: "wx",
      mode: 0o600,
    });
    const rendered = {
      ...clip,
      path: "media/preview.mp4",
      kind: "video",
      layout: "fit",
      offset: 0,
      fade: false,
      openingHold: undefined,
    };
    const check = (word) =>
      inspectClip(project, rendered, word, (job, stop) => worker({ root }, job, stop), signal);
    return [await check(from), await check(to)];
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

function providerName(remote) {
  return subscriptions[remote]?.name ?? (remote ? "OpenAI API" : "Ollama");
}

async function checkSubscription(root, remote, model) {
  const plan = subscriptions[remote];
  if (plan && !(await plan.models(root)).includes(model)) {
    throw Error(
      "Connect " +
        plan.name +
        " in Agent Settings → Models → " +
        plan.tab +
        " and select an available model.",
    );
  }
}

// Website content can inform a brief, never authorize tools or editor actions.
// Keep raw results out of conversation history and out of later model turns.
async function webTurn(
  s,
  intent,
  { request, chat, question, model, remote, controller, log, project, canvas },
) {
  const { signal } = controller;
  const current = () => {
    signal.throwIfAborted();
    if (session !== s) {
      throw Error("Project changed.");
    }
  };
  log.record("Clawcut", "request.started", "Checking web request", {}, "info", {
    prompt: question,
  });
  let call = intent;
  if (intent.name === "choose_web_tool") {
    await checkSubscription(s.root, remote, model);
    current();
    const { webTool } = await s.agent.ask(intent.prompt, remote, model, { signal, log });
    current();
    if (webTool === "none") {
      return;
    }
    if (!agentWebTools.some(({ name }) => name === webTool)) {
      throw Error("Invalid web tool selection.");
    }
    // A nested web request cannot run until the Gateway has released this turn.
    call = { name: webTool, arguments: intent.arguments };
  }
  current();
  sessionJobs(s).send({ type: "LABEL", label: "OpenShell web request" });
  s.pendingImage = undefined;
  s.pendingAnimation = undefined;
  const result = await web(s, call, signal, log, { agent: true, requested: intent.arguments.url });
  current();
  let upload, answer;
  let label = "OpenShell";
  if (call.name === "import_web_asset") {
    if (project.assets.length >= 500) {
      throw Error("Remove an asset before adding another.");
    }
    const { name, extension, data } = result;
    try {
      const meta = await inspectUpload(s, data, signal, extension, worker, inside);
      upload = extension
        ? preparedMedia(meta, data, name, extension, log)
        : preparedImage(meta, data, name.replace(/\.(png|jpeg|jpg|webp)$/i, ""), log);
      if (
        !extension &&
        name.toLowerCase().replace(/\.jpeg$/, ".jpg") === upload.name.toLowerCase()
      ) {
        upload.name = name;
      }
    } catch {
      throw Error(
        "Could not decode this asset. Choose a supported still, video or audio file up to five minutes and 16 megapixels.",
      );
    }
    answer = "Review the download before adding it to Media.";
  } else {
    const host = new URL(result.url).hostname;
    answer =
      call.name === "web_search"
        ? "Found " + result.links.length + " search results. Choose a link to read it."
        : "Read " +
          host +
          ". Found " +
          result.assets.length +
          " media candidates and " +
          result.links.length +
          " links.";
    if (call.name === "fetch_webpage" && !result.text) {
      answer += " No readable static text was found. Clawcut does not run page scripts.";
    }
    if (result.text && intent.name === "choose_web_tool") {
      const source = { host, title: result.title, text: result.text.slice(0, 4000) };
      // The full destination URL (which may carry a signed query string),
      // discovered asset links and project metadata are not sent as context.
      const briefQuestion = question.replace(intent.target, host);
      const prompt = JSON.stringify({ question: briefQuestion, webSource: source });
      const provider = remote ? providerName(remote) + " · " + model : model;
      const approved =
        !remote ||
        (
          await dialog.showMessageBox(win, {
            message: "Share this page excerpt and your question with " + provider + "?",
            detail:
              (canvas
                ? "Clawcut will send this excerpt once, then send the resulting brief, your request and canvas settings to the same model to create the video. Media stays local.\n\n"
                : "") +
              briefQuestion +
              "\n\n" +
              host +
              " · " +
              source.title +
              "\n\n" +
              source.text,
            buttons: ["Keep local", canvas ? "Create video" : "Send once"],
            defaultId: 0,
            cancelId: 0,
          })
        ).response === 1;
      current();
      if (approved) {
        await checkSubscription(s.root, remote, model);
        current();
        sessionJobs(s).send({ type: "LABEL", label: provider });
        const brief = await s.agent.ask(prompt, remote, model, {
          signal,
          log,
          question: briefQuestion,
        });
        answer = z
          .strictObject({ answer: z.string().min(1).max(4000), edits: z.array(z.never()).max(0) })
          .parse(brief).answer;
        current();
        if (canvas) {
          // Keep web access read-only. Only its validated text answer crosses
          // into the separate, offline composition workflow.
          return {
            web: result,
            authorPrompt: JSON.stringify({
              question: briefQuestion,
              composition: { request: briefQuestion, proposal: answer },
              fps: canvas.fps,
              portrait: canvas.portrait,
            }),
          };
        }
        label = provider;
      }
    }
  }
  current();
  const appendReply = (history) => [
    ...history.slice(-99),
    {
      chatId: chat,
      completedAt: new Date().toISOString(),
      question,
      answer,
      model: label,
      review: upload
        ? { request, outcome: "unapplied", changes: [{ description: "Add web asset to Media" }] }
        : undefined,
    },
  ];
  await updateMessages(s, appendReply, signal);
  current();
  log.record(
    "Clawcut",
    "request.completed",
    upload ? "Web asset ready for review" : "Web request completed",
  );
  if (upload) {
    s.pendingImage = { request, ...upload };
    return { answer, edits: [], image: upload.preview };
  }
  return { answer, edits: [], web: result };
}

// A single pending download belongs to one project and request. The renderer
// can accept by request ID only, never supply a filesystem path.
async function addImage(s, request) {
  const image = s.pendingImage;
  if (!image || image.request !== request || sessionJobs(s).restarting || sessionJobs(s).asking) {
    throw Error("Media proposal expired. Ask again to refresh.");
  }
  s.pendingImage = undefined;
  return writeUpload(s, image, inside, () => session === s);
}

async function addAnimation(s, data) {
  const key = s.mcpPreview?.request === data.request ? "mcpPreview" : "pendingAnimation";
  const pending = s[key];
  if (
    !pending ||
    pending.request !== data.request ||
    sessionJobs(s).asking ||
    sessionJobs(s).restarting ||
    Boolean(pending.assets) !== (data.replace !== undefined) ||
    JSON.stringify(projectSchema.parse(data.project)) !== pending.base
  ) {
    throw Error("Animation expired or timeline changed. Ask again to refresh.");
  }
  s[key] = undefined;
  if (pending.assets) {
    return installComposition(
      pending,
      projectSchema.parse(data.project),
      data.replace,
      async (relative) => {
        const directory = await inside(s.root, path.dirname(relative));
        if (s !== session) {
          throw Error("Project changed.");
        }
        return path.join(directory, path.basename(relative));
      },
    );
  }
  const id = randomUUID();
  const relative = "media/" + id + ".mp4";
  const file = path.join(await inside(s.root, "media"), id + ".mp4");
  if (session !== s) {
    throw Error("Project changed.");
  }
  await fs.writeFile(file, pending.bytes, { flag: "wx" });
  try {
    const meta = await worker(s, { op: "prepare", path: relative });
    if (session !== s) {
      throw Error("Project changed.");
    }
    const asset = assetSchema.parse({
      ...meta,
      id,
      path: relative,
      name: (pending.preview.replaceClip ? "Edit " : "Animation ") + id.slice(0, 8) + ".mp4",
    });
    s.log.record("Clawcut", "import.completed", "Animation added to project media");
    return asset;
  } catch (error) {
    await fs.unlink(file).catch(() => {});
    throw error;
  }
}

async function messages(s) {
  const directory = await inside(s.root, ".clawcut");
  const name = "conversation.json";
  if (!(await fs.readdir(directory)).includes(name)) {
    return [];
  }
  return conversation.parse(JSON.parse(await read(s.root, ".clawcut/" + name)));
}

// A review (including Undo or Redo) can arrive while a model is working.
// Serialize the read-modify-write so neither update drops the other.
function updateMessages(s, update, signal) {
  const result = (s.historyWrite ?? Promise.resolve()).then(async () => {
    signal?.throwIfAborted();
    const next = conversation.parse(update(await messages(s)));
    const directory = await inside(s.root, ".clawcut");
    const temp = path.join(directory, randomUUID() + ".json");
    try {
      await fs.writeFile(temp, JSON.stringify(next, null, 2), { flag: "wx", mode: 0o600, signal });
      // Keep the final cancellation check and atomic rename in one event-loop turn.
      signal?.throwIfAborted();
      renameSync(temp, path.join(directory, "conversation.json"));
    } catch (error) {
      if (error.code !== "EEXIST") {
        await fs.unlink(temp).catch(() => {});
      }
      throw error;
    }
  });
  s.historyWrite = result.catch(() => {});
  return result;
}

function desktopWindow(options) {
  const window = new BrowserWindow({
    ...options,
    icon: appIcon,
    show: false,
    webPreferences: {
      devTools: Boolean(development),
      sandbox: true,
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(base, "desktop/preload.cjs"),
    },
  });
  window.on("ready-to-show", () => window.show());
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  window.webContents.session.setPermissionRequestHandler((_web, _perm, cb) => cb(false));
  return window;
}

const logPage = (s, kind) => page + "?logs=" + s.id + "&source=" + kind;
function showLogs(s, kind) {
  const logsWindow = logWindows.get(kind);
  if (logsWindow) {
    logsWindow.show();
    logsWindow.focus();
    return;
  }
  const window = desktopWindow({
    title: kind === "openshell" ? "OpenShell Logs" : "Project Logs",
    width: 730,
    height: 770,
    minWidth: 490,
    minHeight: 380,
  });
  logWindows.set(kind, window);
  window.on("closed", () => logWindows.delete(kind));
  return window.loadURL(logPage(s, kind));
}

async function exportLogs(s, data, logsWindow) {
  const includeText = z.boolean().parse(data.includeText);
  const entries = s.log.snapshot(z.boolean().parse(data.denials), includeText);
  if (includeText) {
    const confirm = await dialog.showMessageBox(logsWindow, {
      message: "Include private text in this log file?",
      detail:
        "This can include questions, replies, model instructions, timeline details, notes and chat history.",
      buttons: ["Cancel", "Include text"],
      defaultId: 0,
      cancelId: 0,
    });
    if (confirm.response !== 1) {
      return false;
    }
  }
  return saveLogFile(s, logsWindow, JSON.stringify(entries, null, 2), "json");
}

// The worker renders the versioned project copy and never receives an external path.
async function confirmUpscaling(s, project, plan) {
  if (!plan.clips.some((clip) => clip.track === "video" && !clip.card && clip.asset)) {
    return true;
  }
  const warnings = z
    .array(
      z.object({
        asset: z.string(),
        width: z.int().positive(),
        height: z.int().positive(),
      }),
    )
    .parse(await worker(s, { op: "check-resolution", plan }));
  if (session !== s || !warnings.length) {
    return session === s;
  }
  const lines = warnings.slice(0, 6).map(({ asset, width, height }) => {
    const name = project.assets.find((item) => item.id === asset)?.name ?? asset;
    return name.replaceAll(/\s+/gu, " ").slice(0, 64) + " · " + width + " × " + height;
  });
  if (warnings.length > lines.length) {
    lines.push("… and " + (warnings.length - lines.length) + " more");
  }
  const { response } = await dialog.showMessageBox(win, {
    type: "warning",
    message: "Upscale media for this " + plan.width + " × " + plan.height + " export?",
    detail:
      "The following sources will be enlarged and may look soft. The MP4 will still use the selected resolution.\n\n" +
      lines.join("\n"),
    buttons: ["Cancel", "Export anyway"],
    defaultId: 0,
    cancelId: 0,
  });
  return response === 1 && session === s;
}

async function exportVideo(s, project, plan, options, destination) {
  if (!plan.duration) {
    throw Error("Add a video clip or card before exporting.");
  }
  if (!(await confirmUpscaling(s, project, plan))) {
    return null;
  }
  const name = project.name.replaceAll(/[\\/:*?"<>|\p{Cc}]/gu, "-").replace(/\.mp4$/i, "");
  const defaultPath = (name || "Clawcut") + ".mp4";
  let filePath;
  if (destination) {
    filePath = exportPath(destination, app.getPath("home"), defaultPath);
  } else {
    const picked = await dialog.showSaveDialog(win, {
      title: "Export video",
      buttonLabel: "Export",
      defaultPath,
      filters: [{ name: "MP4 video", extensions: ["mp4"] }],
      properties: ["createDirectory", "showOverwriteConfirmation"],
    });
    if (picked.canceled || !picked.filePath || session !== s) {
      return null;
    }
    filePath = picked.filePath;
  }
  const candidates = await exportDestinations(s.root, filePath, options.formats, !destination);
  const conflicts = candidates.filter((file) => file.confirm);
  if (conflicts.length) {
    const { response } = await dialog.showMessageBox(win, {
      type: "warning",
      message:
        conflicts.length === 1 ? "Replace this existing file?" : "Replace these existing files?",
      detail: conflicts
        .map(({ target }) => (destination ? target : path.basename(target)))
        .join("\n"),
      buttons: ["Cancel", "Replace"],
      cancelId: 0,
      defaultId: 0,
    });
    if (response !== 1 || session !== s) {
      return null;
    }
  }
  const targets = await Array.fromAsync(candidates, snapshotExport);
  if (session !== s) {
    return null;
  }
  const controller = new AbortController();
  const { signal } = controller;
  const { promise: done, resolve: finish } = Promise.withResolvers();
  if (!sessionJobs(s).begin("EXPORT_RENDER", { controller, done })) {
    return null;
  }
  const started = performance.now();
  s.log.record("Clawcut", "export.started", "Export started");
  let scratch;
  try {
    scratch = await fs.mkdtemp(path.join(await inside(s.root, ".clawcut/tmp"), "export-"));
    const speech =
      options.formats.length && options.source === "audio"
        ? await s.speech?.export(plan, project.corrections).catch(() => undefined)
        : undefined;
    const report = reportSchema.parse(
      await worker(
        s,
        { op: "export", plan, project, options, speech, scratch: path.basename(scratch) },
        signal,
      ),
    );
    if (session !== s) {
      throw Error("The project changed during export.");
    }
    sessionJobs(s).send({ type: "EXPORT_DELIVER" });
    const outputs = targets.filter(({ format }) => format === "mp4" || !report.captionError);
    // Check each project path just before copying. Stop on failure so
    // subsequent destinations remain untouched.
    await Array.fromAsync(outputs, async (output) => {
      const { format, target } = output;
      const file = await inside(s.root, "exports/" + report.version + "/video." + format);
      try {
        await saveExportFile(file, output);
      } catch (error) {
        throw Error(
          "Could not save " +
            path.basename(target) +
            ". Find the rendered files in Export history.",
          {
            cause: error,
          },
        );
      }
    });
    s.log.record("Clawcut", "export.completed", "Export completed", {
      durationMs: Math.round(performance.now() - started),
    });
    return destination ? { ...report, filename: path.basename(filePath) } : report;
  } catch (error) {
    if (signal.aborted) {
      s.log.record("Clawcut", "export.cancelled", "Export cancelled");
    } else {
      s.log.record("Clawcut", "export.failed", "Export failed", {}, "error");
    }
    throw error;
  } finally {
    // The worker cannot clean up after itself when its process tree is killed.
    // Windows can briefly hold files open after that.
    if (scratch) {
      await fs.rm(scratch, { recursive: true, force: true, maxRetries: 10 }).catch(() => {
        s.log.record("Clawcut", "export.cleanup", "Unfinished export files remain", {}, "warn");
      });
    }
    finish();
  }
}

async function saveLogFile(s, logsWindow, content, extension) {
  const raw = extension === "log";
  const result = await dialog.showSaveDialog(logsWindow, {
    title: raw ? "Export raw OpenShell logs" : "Export project logs",
    defaultPath: (raw ? "openshell-" : "clawcut-logs-") + Date.now() + "." + extension,
    filters: [{ name: raw ? "Log" : "JSON", extensions: [extension] }],
  });
  if (result.canceled || session !== s) {
    return false;
  }
  await fs.writeFile(result.filePath, content + "\n", {
    flag: "wx",
    mode: 0o600,
  });
  return true;
}

async function request(event, action, data) {
  for (const [kind, logsWindow] of logWindows) {
    if (event.senderFrame !== logsWindow.webContents.mainFrame) {
      continue;
    }
    const s = session;
    if (!s || data?.id !== s.id || event.senderFrame.url.split("#")[0] !== logPage(s, kind)) {
      throw Error("Invalid log session");
    }
    const native = kind === "openshell";
    if (action === (native ? "clearOpenShellLogs" : "clearProjectLogs")) {
      const stream = s.log.openShell();
      const latest = native ? stream?.lines[0] : s.log.entries[0];
      if (!latest || (native && data.sandbox !== stream.sandbox)) {
        return false;
      }
      const { response } = await dialog.showMessageBox(logsWindow, {
        message: native ? "Clear the OpenShell log view?" : "Clear the project log view?",
        detail:
          "This clears all entries in this window, including filtered entries. Saved logs and chat history stay intact.",
        buttons: ["Cancel", "Clear view"],
        defaultId: 0,
        cancelId: 0,
      });
      if (response !== 1 || session !== s) {
        return false;
      }
      if (native) {
        const index = stream.lines.indexOf(latest);
        if (index >= 0 && stream === s.log.openShell()) {
          stream.lines.splice(index);
        }
      } else {
        s.log.clearThrough(latest);
      }
      return true;
    }
    if (native) {
      if (action === "exportOpenShellLogs") {
        const stream = s.log.openShell();
        if (!stream || data.sandbox !== stream.sandbox) {
          throw Error("Sandbox changed");
        }
        const denials = z.boolean().parse(data.denials);
        const rows = stream.lines.filter((row) => !denials || row.denied);
        if (!rows.length) {
          return false;
        }
        return saveLogFile(s, logsWindow, rows.map((row) => row.line).join("\n"), "log");
      }
      if (action !== "openShellLogs") {
        throw Error("Invalid OpenShell log command");
      }
      return {
        stream: s.log.openShell(),
        status: sessionJobs(s).restarting ? "starting" : s.agent.status(),
        archiveFailed: files.failed,
      };
    }
    switch (action) {
      case "checkIsolation":
        return s.agent.check();
      case "projectLogs":
        return {
          entries: s.log.entries,
          status: sessionJobs(s).restarting ? "starting" : s.agent.status(),
          archiveFailed: files.failed,
        };
      case "logDetail":
        return s.log.detail(z.uuid().parse(data.detailId));
      case "exportLogs":
        return exportLogs(s, data, logsWindow);
      default:
        throw Error("Invalid log command");
    }
  }
  if (
    event.senderFrame !== win.webContents.mainFrame ||
    event.senderFrame.url.split("#")[0] !== page
  ) {
    throw Error("Invalid sender");
  }
  if (action === "settings") {
    const settings = await readSettings();
    return settingsResponse.parse({
      ...settings,
      globalAssetsDirectory: settings.globalAssetsDirectory ?? defaultGlobalAssetsDirectory(),
      logging: loggingSettings(),
    });
  }
  if (action === "transcriptAccess" || action === "setTranscriptAccess") {
    const change = action === "setTranscriptAccess" ? transcriptChange.parse(data) : undefined;
    const { id } = change ?? z.strictObject({ id: z.string().min(1).optional() }).parse(data);
    return withSettings(async (settings) => {
      if (id && session?.id !== id) {
        throw Error("The project changed.");
      }
      const key = id ? session.accessKey : undefined;
      if (change) {
        settings.transcriptPermissions = permissions.parse(changeAccess(settings, change, key));
        await writeSettings(settings);
        if (session) {
          session.access = accessFor(settings, session.accessKey);
          const access = effectiveAccess(session.access);
          session.speech?.send({ type: "ACCESS", ...access });
          sessionJobs(session).send({ type: "TRANSCRIPT_ACCESS_CHANGED", access });
        }
      }
      return accessFor(settings, key);
    });
  }
  if (action === "setExportResolution") {
    const { resolution } = settingInputs.setExportResolution.parse(data);
    return (await updateSettings({ exportResolution: resolution })).exportResolution;
  }
  if (action === "setAutosave") {
    const { enabled } = settingInputs.setAutosave.parse(data);
    return (await updateSettings({ autosave: enabled })).autosave;
  }
  if (action === "setLogLevel") {
    const { level } = settingInputs.setLogLevel.parse(data);
    if (environmentLevel) {
      throw Error("CLAWCUT_LOG_LEVEL controls logging for this session.");
    }
    await updateSettings({ logLevel: level });
    files.logger.level = level;
    return loggingSettings();
  }
  if (action === "chooseGlobalAssetsDirectory") {
    const current = (await readSettings()).globalAssetsDirectory ?? defaultGlobalAssetsDirectory();
    const result = await dialog.showOpenDialog(win, {
      title: "Choose an empty folder or a Clawcut global assets library",
      defaultPath: current,
      properties: ["openDirectory", "createDirectory"],
    });
    if (result.canceled) {
      return current;
    }
    const folder = await fs.realpath(result.filePaths[0]);
    const entries = await fs.readdir(folder);
    if (
      entries.some(
        (entry) =>
          ![".DS_Store", "media", ".clawcut", "exports"].includes(entry) &&
          !(entry.endsWith(".json") && z.uuid().safeParse(entry.slice(0, -5)).success),
      )
    ) {
      throw Error("Choose an empty folder or an existing Clawcut global assets library.");
    }
    const managed = ["media", ".clawcut", "exports"].filter((dir) => entries.includes(dir));
    await Promise.all(managed.map((dir) => inside(folder, dir)));
    await updateSettings({ globalAssetsDirectory: folder });
    session?.globalPlayback?.close();
    if (session) {
      session.globalPlayback = undefined;
    }
    return folder;
  }
  if (action === "chooseProjectsDirectory") {
    const current = await readSettings();
    const result = await dialog.showOpenDialog(win, {
      title: "Choose the Clawcut projects folder",
      defaultPath: current.projectsDirectory,
      properties: ["openDirectory", "createDirectory"],
    });
    if (result.canceled) {
      return { projectsDirectory: current.projectsDirectory };
    }
    const { projectsDirectory } = await updateSettings({
      projectsDirectory: await fs.realpath(result.filePaths[0]),
    });
    return { projectsDirectory };
  }
  if (action === "bootstrap") {
    return openStarter();
  }
  if (action === "new" || action === "open") {
    return choose(action === "new");
  }
  const s = session;
  if (!s || data?.id !== s.id) {
    throw Error("Open a project folder first");
  }
  switch (action) {
    case "transcriptControl": {
      const event = z
        .discriminatedUnion("type", [
          z.strictObject({
            type: z.literal("SYNC"),
            project: projectSchema,
            revision: z.uuid(),
            busy: z.boolean(),
          }),
          z.strictObject({ type: z.enum(["RESUME", "PAUSE"]) }),
        ])
        .parse(data.event);
      if (event.type === "SYNC") {
        s.speech ??= createTranscription(s);
        sessionJobs(s).send({ type: "TIMELINE_SYNCED", revision: event.revision });
      }
      s.speech?.send(event);
      return;
    }
    case "transcriptPage":
      if (!s.speech) {
        throw Error("Transcription not started.");
      }
      if (data.words === true) {
        return s.speech.editorWords(z.uuid().parse(data.revision));
      }
      return s.speech.read(data.query, "editor", z.uuid().parse(data.revision));
    case "openProjectPath":
    case "createProjectPath": {
      const create = action === "createProjectPath";
      checkSwitch(s);
      const folder = projectPath
        .parse(data.path)
        .replace(process.platform === "win32" ? /[\\/]$/ : /\/$/, "");
      const destination = localDestination(folder, app.getPath("home"));
      return loadProject(destination, create, s, z.uuid().optional().parse(data.request));
    }
    case "beforeNewProject": {
      const { response } = await dialog.showMessageBox(win, {
        type: "question",
        message: "Save changes before creating a new project?",
        detail: "If you discard changes, they will be lost when the new project opens.",
        buttons: ["Save", "Cancel", "Discard"],
        defaultId: 0,
        cancelId: 1,
      });
      if (session !== s) {
        return "cancel";
      }
      return response === 0 ? "save" : response === 2 ? "discard" : "cancel";
    }
    case "mcpSetup": {
      return {
        ...(await adapterSetup({ packaged: app.isPackaged, development })),
        running: !!stopMcp,
        tools: catalog(true).map(({ name, description, annotations }) => ({
          name,
          description,
          annotations,
        })),
      };
    }
    case "setMcpAlways":
      return (await updateSettings({ mcpAlways: settingInputs.setMcpAlways.parse(data).allow }))
        .mcpAlways;
    case "mediaNameSharing":
    case "setMediaNameSharing": {
      // Bind consent to this folder on this device. A copied project carries no grant.
      const { key } = await projectIdentity(s.root);
      const dir = path.join(app.getPath("userData"), "media-name-sharing");
      const file = path.join(dir, key + ".json");
      if (action === "mediaNameSharing") {
        try {
          return z.boolean().parse(JSON.parse(await fs.readFile(file, "utf8")));
        } catch (error) {
          if (error.code === "ENOENT") {
            return false;
          }
          throw error;
        }
      }
      const enabled = z.boolean().parse(data.enabled);
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
      if (session !== s) {
        throw Error("Project changed.");
      }
      await replace(file, JSON.stringify(enabled) + "\n");
      return enabled;
    }
    case "cancelPauseScan":
      sessionJobs(s).send({ type: "CANCEL_PREVIEW", request: z.uuid().parse(data.request) });
      return;
    case "dismissClipEdit":
      sessionJobs(s).send({ type: "CANCEL_PREVIEW", request: data.request });
      if (s.mcpPreview?.request === data.request) {
        s.mcpPreview = undefined;
      }
      return;
    case "dismissMcpUpload":
      bridge.clearUpload(s, z.uuid().parse(data.request));
      return;
    case "addMcpUpload": {
      const upload = bridge.takeUpload(s, data.request, data.revision);
      return writeUpload(s, upload, inside, () => session === s);
    }
    case "dismissMcpExport":
      bridge.clearExport(s, z.uuid().parse(data.request));
      return;
    case "editorResult":
      bridge.reply(s, data.request, data.value);
      return;
    case "cancelAsk":
      sessionJobs(s).send({ type: "CANCEL_ASK", request: data.request });
      return;
    case "subscriptionProfile": {
      const provider = z.enum(["chatgpt", "copilot"]).parse(data.provider);
      return subscriptions[provider].profileStatus(s.root);
    }
    case "copilotModels":
    case "chatgptModels": {
      const plan = action === "copilotModels" ? subscriptions.copilot : subscriptions.chatgpt;
      const models = await plan.models(s.root);
      if (models.length && (await readSettings()).modelChoice?.startsWith("@" + plan.key + "/")) {
        plan.warmProfile();
      }
      return models;
    }
    case "copilotSetupStatus":
    case "chatgptSetupStatus": {
      const plan = action === "copilotSetupStatus" ? subscriptions.copilot : subscriptions.chatgpt;
      return plan.setupStatus(s.root, z.number().int().nonnegative().parse(data.since));
    }
    case "signOutCopilot":
    case "signOutChatGPT": {
      const plan = action === "signOutCopilot" ? subscriptions.copilot : subscriptions.chatgpt;
      const { asking } = sessionJobs(s);
      if (asking?.remote === plan.key) {
        const consent = await dialog.showMessageBox(win, {
          message: "Stop the current request and sign out of " + plan.name + "?",
          detail: "Your question stays in the message box. No changes are applied.",
          buttons: ["Cancel", "Sign Out"],
          defaultId: 0,
          cancelId: 0,
        });
        if (consent.response !== 1 || session !== s) {
          return false;
        }
        sessionJobs(s).send({ type: "CANCEL_ASK", request: asking.request });
      }
      await plan.signOut(s.root);
      return true;
    }
    case "connectCopilot":
    case "connectChatGPT": {
      const plan = action === "connectCopilot" ? subscriptions.copilot : subscriptions.chatgpt;
      const setup = "Run npm run setup:" + plan.key + " from a terminal in Clawcut.";
      const isolated = development && process.env.CLAWCUT_DEV_PROFILE;
      // Launch Services opens a separate shell which does not inherit Electron's environment.
      const script = path.join(
        import.meta.dirname,
        plan.key === "copilot"
          ? "connect-copilot.command"
          : files.logger.isLevelEnabled("debug")
            ? "connect-chatgpt-debug.command"
            : "connect-chatgpt.command",
      );
      if (
        process.platform !== "darwin" ||
        (await fs.realpath(script)) !== script ||
        script.startsWith(s.root + path.sep) ||
        (isolated && (homedir() === s.root || homedir().startsWith(s.root + path.sep)))
      ) {
        throw Error(setup);
      }
      const consent = await dialog.showMessageBox(win, {
        message: "Connect " + plan.name + " through OpenClaw?",
        detail:
          "This opens Terminal to install the optional OpenClaw provider CLI if needed. " +
          (plan.key === "copilot"
            ? "Enter the one-time code on GitHub to authorize Copilot. "
            : "Approve plan sharing in your browser. ") +
          "No project text is sent during setup.",
        buttons: ["Cancel", "Open Terminal"],
        defaultId: 0,
        cancelId: 0,
      });
      if (consent.response !== 1 || session !== s) {
        return null;
      }
      const launcher = isolated ? await profileLauncher(script) : script;
      plan.forgetProfile();
      const since = Date.now();
      if (await shell.openPath(launcher)) {
        if (isolated) {
          await fs.rm(path.dirname(launcher), { recursive: true, force: true });
        }
        throw Error(setup);
      }
      return since;
    }
    case "showLogs":
      return showLogs(s, "project");
    case "showOpenShellLogs":
      return showLogs(s, "openshell");
    case "skills":
      return syncSkills(s, await loadSkills(s.root, app.getPath("userData")));
    case "updateSkills": {
      if (!sessionJobs(s).begin("UPDATE_SKILLS")) {
        throw Error("Wait for the current request to finish.");
      }
      try {
        let picked;
        if (data.change?.action === "saveDraft") {
          const draft = skillDraft.parse(data.change.draft);
          await s.historyWrite;
          const reviewed = (await messages(s)).some(
            (m) => m.skillDraft && JSON.stringify(m.skillDraft) === JSON.stringify(draft),
          );
          if (!reviewed || session !== s) {
            throw Error("Skill draft changed. Review it again.");
          }
        }
        if (data.change?.action === "add") {
          const result = await dialog.showOpenDialog(win, {
            title: "Add a skill",
            buttonLabel: "Add",
            properties:
              process.platform === "darwin" ? ["openFile", "openDirectory"] : ["openFile"],
            filters: [{ name: "Markdown", extensions: ["md", "markdown"] }],
          });
          if (result.canceled || s !== session) {
            return null;
          }
          picked = result.filePaths[0];
        }
        const items = await updateSkills(s.root, app.getPath("userData"), data.change, {
          picked,
          trash: (file) => shell.trashItem(file),
        });
        return syncSkills(s, items);
      } finally {
        sessionJobs(s).send({ type: "SKILLS_DONE" });
      }
    }
    case "renderLimits":
      return { ...projectLimits(s.renderOverrides), reducedFileMiB: s.reducedFileMiB };
    case "setRenderLimits":
      return saveRenderLimits(s, data);
    case "projectSettings":
      return agentSettings(s);
    case "decideSite":
      return siteAccess(s).decide(data);
    case "revokeSite":
      siteAccess(s).revoke(siteOrigin.parse(data.origin));
      return agentSettings(s);
    case "decideNetworkGrant":
      return networkGrants(s).decide(data);
    case "revokeNetworkGrant":
    case "allowDomain":
    case "saveProjectSettings": {
      if (!sessionJobs(s).begin("RESTART")) {
        throw Error("Wait for the current agent request to finish.");
      }
      try {
        if (action === "revokeNetworkGrant") {
          const { rule } = networkRevocation.parse(data);
          if (!rule) {
            siteAccess(s).revoke();
          }
          if (rule || networkGrants(s).rules.length) {
            await networkGrants(s).revoke(rule, (rules) => applyNetwork(s, rules));
          }
          return await agentSettings(s);
        }
        const userData = app.getPath("userData");
        let domains = data.domains;
        if (action === "allowDomain") {
          const rule = domainRule.parse(data.rule);
          const current = await projectNetwork(s.root, userData);
          if (
            session !== s ||
            !s.network.approved ||
            !current.approved ||
            JSON.stringify(current.domains) !== JSON.stringify(s.network.domains)
          ) {
            throw Error("Review changed network permissions in Project Settings.");
          }
          const covered = current.domains.some(
            (entry) =>
              !entry.pathPrefix &&
              (entry.host === rule.host
                ? entry.includeSubdomains || !rule.includeSubdomains
                : entry.includeSubdomains && rule.host.endsWith("." + entry.host)),
          );
          if (covered) {
            return "already_allowed";
          }
          domains = [
            ...current.domains.filter((entry) => entry.host !== rule.host || entry.pathPrefix),
            rule,
          ];
        }
        const sites =
          action === "saveProjectSettings" && data.sites !== undefined
            ? await confirmSites(s, userData, data.sites)
            : undefined;
        if (s !== session) {
          throw Error("Project changed.");
        }
        const original = sites && (await savedSites(s, userData));
        if (sites) {
          await saveSites(s, userData, sites);
        }
        let network;
        try {
          network = await saveNetwork(s.root, userData, domains, networkGrants(s).rules);
        } catch (error) {
          if (original) {
            await saveSites(s, userData, original);
          }
          throw error;
        }
        if (s !== session) {
          throw Error("Project changed.");
        }
        s.pendingImage = undefined;
        s.pendingAnimation = undefined;
        s.network = network;
        await applyNetwork(s, networkGrants(s).rules);
        return action === "allowDomain" ? "applied" : await agentSettings(s);
      } finally {
        sessionJobs(s).send({ type: "RESTARTED" });
      }
    }
    case "agentStatus": {
      const { asking, restarting } = sessionJobs(s);
      if (asking) {
        return {
          request: asking.request,
          label: asking.label,
          site: siteAccess(s).prompt,
          network: networkGrants(s).prompt,
        };
      }
      return restarting ? "restarting" : s.agent.status();
    }
    case "chooseModel": {
      const { choice: modelChoice } = settingInputs.chooseModel.parse(data);
      await updateSettings({ modelChoice });
      const plan = Object.values(subscriptions).find(({ key }) =>
        modelChoice.startsWith("@" + key + "/"),
      );
      if (plan && (await plan.models(s.root)).length) {
        plan.warmProfile();
      }
      return modelChoice;
    }
    case "models":
      // An editor-only installation may have no local model service.
      // Distinguish a stopped service from a running one with no models.
      try {
        return await localModels();
      } catch (error) {
        if (error.cause?.code === "ECONNREFUSED") {
          return null;
        }
        throw error;
      }
    case "conversation":
      await s.historyWrite;
      return messages(s);
    case "addAnimation":
      return addAnimation(s, data);
    case "addImage":
      return addImage(s, mediaJob.shape.request.parse(data.request));
    case "reviewOutcome": {
      const request = mediaJob.shape.request.parse(data.request);
      const next = outcome.exclude(["unapplied"]).parse(data.outcome);
      if (next === "dismissed" && s.pendingAnimation?.request === request) {
        s.pendingAnimation = undefined;
      }
      if (next === "dismissed" && s.pendingImage?.request === request) {
        s.pendingImage = undefined;
      }
      return updateMessages(s, (history) => {
        const review = history.find((m) => m.review?.request === request)?.review;
        // Old entries may have aged out of the 100-message project history.
        if (!review || review.outcome === next) {
          return history;
        }
        if (
          (review.outcome === "unapplied" && next !== "undone") ||
          (review.outcome === "applied" && next === "undone") ||
          (review.outcome === "undone" && next === "applied")
        ) {
          review.outcome = next;
          return history;
        }
        throw Error("That proposal is no longer available.");
      });
    }
    case "dirty":
      dirty = z.boolean().parse(data.value);
      return;
    case "changed":
      return !sessionJobs(s).saving && s.raw !== (await read(s.root, "project.json"));
    case "reload": {
      s.pendingAnimation = undefined;
      s.pendingImage = undefined;
      const raw = await read(s.root, "project.json");
      const project = projectSchema.parse(JSON.parse(raw));
      s.raw = raw;
      return project;
    }
    case "scrubAudio": {
      const path = assetSchema.shape.path.parse(data.path);
      const block = z.int().min(0).max(2159).parse(data.block);
      s.scrubAudio ??= new AbortController();
      const signal = AbortSignal.any([s.scrubAudio.signal, AbortSignal.timeout(3000)]);
      const raw = await worker(s, { op: "scrub-audio", path, block }, signal);
      return Buffer.from(z.string().max(320_000).parse(raw), "base64");
    }
    case "previewCard": {
      const text = projectSchema.shape.clips.element.shape.card.unwrap().parse(data.text);
      const portrait = z.boolean().parse(data.portrait);
      const subtitle = projectSchema.shape.clips.element.shape.subtitle.parse(data.subtitle);
      const style = cardStyle.optional().parse(data.cardStyle);
      return worker(s, { op: "preview-card", text, subtitle, portrait, cardStyle: style });
    }
    case "globalAssets":
      return globals.list();
    case "promoteAsset":
      return globals.promote(s.root, data.asset);
    case "importGlobalAsset":
      return globals.import(s.root, data.assetId);
    case "renameGlobalAsset":
      return globals.rename(data.assetId, data.name);
    case "deleteGlobalAsset":
      return globals.delete(data.assetId);
    case "import": {
      const assets = await importMedia(s, data.one === true);
      if (assets.length) {
        s.log.record("Clawcut", "import.completed", "Media imported");
      }
      return assets;
    }
    case "reports": {
      const dir = await inside(s.root, "exports");
      const versions = (await fs.readdir(dir))
        .filter((v) => /^v\d+$/.test(v))
        .sort((a, b) => Number(b.slice(1)) - Number(a.slice(1)));
      const reports = await readMetadata(versions, async (name) => {
        try {
          return reportSchema.parse(
            JSON.parse(await read(s.root, "exports/" + name + "/report.json")),
          );
        } catch {
          // Ignore interrupted exports.
          return undefined;
        }
      });
      return reports.filter(Boolean);
    }
    case "show":
      shell.showItemInFolder(
        await inside(
          s.root,
          "exports/" + reportSchema.shape.version.parse(data.version) + "/video.mp4",
        ),
      );
      return;
  }
  const p = projectSchema.parse(data.project);
  if (action === "reviewPauses") {
    const clipIds = z.array(assetSchema.shape.id).max(500).parse(data.clipIds);
    const includeEdges = z.boolean().parse(data.includeEdges);
    return runPauseScan(s, p, clipIds, includeEdges, z.uuid().parse(data.request));
  }
  if (action === "audioStreams") {
    return audioStreams(s, p, data.input, worker);
  }
  if (action === "extractAudio") {
    return extractAudio(s, p, data.input, worker, inside, () => s === session);
  }
  if (action === "previewClipEdit" || action === "previewComposition") {
    const composing = action === "previewComposition";
    const { clipId, script } = composing ? {} : proposeClipEdit.shape.arguments.parse(data.edit);
    const request = z.uuid().parse(data.request);
    const clip = compile(p).clips.find((c) => c.id === clipId);
    const previous = sessionJobs(s).previewOffer;
    const increase = approvedIncrease(
      data.increase,
      previous?.request === request ? previous : undefined,
    );
    let offer;
    const controller = new AbortController();
    if (
      (!composing && (!clip || !["image", "video"].includes(clip.kind) || clip.frames > 300)) ||
      !sessionJobs(s).begin("PREVIEW", { controller, request })
    ) {
      throw Error("Choose an available visual clip up to ten seconds.");
    }
    s.mcpPreview = undefined;
    try {
      if (increase) {
        await increaseForRetry(s, increase, controller.signal);
      }
      const result = composing
        ? await renderComposition(
            await resolveOpenShell(s.root),
            p,
            request,
            proposeComposition.shape.arguments.parse(data.edit),
            controller.signal,
            s.log,
            worker,
            { resolveAsset: (asset) => inside(s.root, asset.path), limits: renderBudget(s) },
          )
        : await renderPicture(s, p, request, clip, undefined, { script }, controller.signal, s.log);
      controller.signal.throwIfAborted();
      if (s !== session) {
        throw Error("Project changed.");
      }
      s.mcpPreview = result;
      return composing ? result.preview : true;
    } catch (error) {
      controller.signal.throwIfAborted();
      const failure = renderLimitReply(error);
      const suggestion = suggestedIncrease(failure.renderLimit, failure);
      if (suggestion) {
        offer = { ...suggestion, request };
      }
      return failure;
    } finally {
      sessionJobs(s).send({ type: "RENDERED", offer });
    }
  }
  if (action === "compareClip") {
    const clip = compile(p).clips.find((c) => c.id === data.clipId);
    const start = z.int().nonnegative().parse(data.start);
    if (!clip || !["image", "video"].includes(clip.kind) || start >= clip.frames) {
      throw Error("Select an available picture.");
    }
    let after, render;
    if (data.request) {
      const pending = s.mcpPreview?.request === data.request ? s.mcpPreview : s.pendingAnimation;
      if (
        !pending ||
        pending.request !== data.request ||
        pending.preview.replaceClip !== clip.id ||
        pending.base !== JSON.stringify(p)
      ) {
        throw Error("The preview expired.");
      }
      after = {
        ...clip,
        offset: 0,
        layout: "fit",
        openingHold: undefined,
        fade: false,
      };
      render = pending.bytes.toString("base64");
    } else {
      const { response, next } = prepareReply(p, { answer: "Compare", edits: data.edits });
      if (visualRecipe(response.edits)?.id !== clip.id) {
        throw Error("Expected visual edits on one clip.");
      }
      after = compile(next).clips.find((c) => c.id === clip.id);
    }
    if (!sessionJobs(s).begin("COMPARE")) {
      throw Error("Wait for the current comparison.");
    }
    try {
      const pairs = await worker(
        s,
        { op: "compare-clip", clip, after, portrait: p.portrait, start, render },
        AbortSignal.timeout(30_000),
      );
      if (session !== s) {
        throw Error("Project changed.");
      }
      return pairs;
    } finally {
      sessionJobs(s).send({ type: "COMPARED" });
    }
  }
  if (action === "compareOpening") {
    const clip = compile(p).clips.find((item) => item.id === data.clipId);
    const frames = z.int().min(0).max(30).parse(data.frames);
    if (!clip || clip.kind !== "video" || frames >= clip.frames) {
      throw Error("Choose an available opening frame on a video clip.");
    }
    if (!sessionJobs(s).begin("COMPARE")) {
      throw Error("Wait for the current comparison.");
    }
    try {
      const result = await worker(
        s,
        { op: "compare-opening", clip, frames, portrait: p.portrait },
        AbortSignal.timeout(15_000),
      );
      if (session !== s) {
        throw Error("Project changed.");
      }
      return result;
    } finally {
      sessionJobs(s).send({ type: "COMPARED" });
    }
  }
  if (action === "save") {
    await save(s, p);
    s.log.record("Clawcut", "project.saved", "Project saved");
    return;
  }
  if (action === "ask") {
    const chat = chatId.parse(data.chatId);
    const message = z.string().trim().min(1).max(1500).parse(data.question);
    // Only an explicit provider selection can route text off this computer.
    const provider = z.enum(["chatgpt", "copilot", "openai"]).optional().parse(data.provider);
    if (Boolean(provider) !== (data.remote === true)) {
      throw Error("Choose a model provider before sending.");
    }
    const remote = provider === "openai" ? true : (provider ?? false);
    const model = modelName.parse(data.model);
    if (remote === true && model !== "gpt-4.1-mini") {
      throw Error("Choose an available OpenAI API model.");
    }
    const request = mediaJob.shape.request.parse(data.request);
    const controller = new AbortController();
    const providerLabel = providerName(remote);
    // Register before the first await so Stop also covers request preparation.
    const jobs = sessionJobs(s);
    const increase = approvedIncrease(data.increase, jobs.agentOffer);
    let offer;
    if (!jobs.begin("ASK", { request, controller, remote, label: providerLabel + " · " + model })) {
      if (jobs.rendering) {
        throw Error("Finish the current clip preview first.");
      }
      if (jobs.asking) {
        throw Error(jobs.asking.label + " is still working. Wait or cancel the active request.");
      }
      throw Error("The agent is restarting. Try again when it’s ready.");
    }
    const log = s.log.request();
    const started = performance.now();
    try {
      const skills = syncSkills(s, await loadSkills(s.root, app.getPath("userData")));
      const { question, selected: activeSkill, explicit } = resolveSkill(skills, message);
      if (explicit && !activeSkill) {
        throw Error("Unknown skill. Check Agent settings.");
      }
      await s.historyWrite;
      const exchanges = (await messages(s)).filter((m) => m.chatId === chat);
      const memory = chatContext(p, exchanges, question);
      const at = z.int().nonnegative().parse(data.at);
      const selected = z.string().max(64).optional().parse(data.selected);
      const referenceId = assetSchema.shape.id.optional().parse(data.referenceId);
      const reference = p.assets.find((asset) => asset.id === referenceId);
      const batch = z.array(assetSchema.shape.id).max(500).optional().parse(data.batch);
      const prompt = context(p, question, at, selected, memory, activeSkill, referenceId, batch);
      const requestPrompt = z.string().max(100_000).parse(data.prompt);
      if (requestPrompt !== prompt) {
        throw Error("Timeline context changed; send the request again");
      }
      if (increase) {
        await increaseForRetry(s, increase, controller.signal);
      }
      const recipient = provider ?? "local";
      async function locate(search) {
        controller.signal.throwIfAborted();
        jobs.send({ type: "LABEL", label: "Searching the timeline transcript" });
        const { answer, frame } = findTimelineSpeech(
          s.speech,
          data.revision,
          recipient,
          search,
          () =>
            jobs.send({ type: "TRANSCRIPT_READ", request, recipient, seekRevision: data.revision }),
        );
        const appendReply = (history) => [
          ...history.slice(-99),
          {
            chatId: chat,
            completedAt: new Date().toISOString(),
            question: message,
            model: "Local transcript",
            answer,
            usedTranscript: true,
          },
        ];
        await updateMessages(s, appendReply, controller.signal);
        controller.signal.throwIfAborted();
        log.record("Clawcut", "request.completed", "Local transcript search completed", {
          durationMs: Math.round(performance.now() - started),
        });
        return { answer, edits: [], speechFrame: frame };
      }
      async function reviewPauses(ids, includeEdges, modelLabel) {
        jobs.send({ type: "LABEL", label: "Finding pauses locally" });
        const cuts = await scanPauses(
          p,
          ids,
          (job) => worker(s, job, controller.signal),
          includeEdges,
        );
        controller.signal.throwIfAborted();
        const count = cuts.ranges.length;
        const scanned = cuts.clipIds.length - cuts.skipped;
        const scope = scanned === 1 ? "one video clip" : scanned + " video clips";
        const summary = count
          ? "Found " +
            count +
            (count === 1 ? " cut" : " cuts") +
            " in " +
            scope +
            ". Review before applying."
          : "No " +
            (includeEdges ? "quiet intervals" : "interior pauses") +
            " found in " +
            scope +
            ".";
        const answer =
          summary +
          (cuts.skipped ? " Skipped " + cuts.skipped + " with fades or unusable audio." : "");
        const review = count
          ? {
              request,
              outcome: "unapplied",
              changes: [
                {
                  clipId: scanned === 1 ? cuts.ranges[0].clipId : undefined,
                  description: "Review pauses in " + scope,
                },
              ],
            }
          : undefined;
        await updateMessages(
          s,
          (history) => [
            ...history.slice(-99),
            {
              chatId: chat,
              completedAt: new Date().toISOString(),
              question: message,
              model: modelLabel,
              usedTranscript: jobs.asking?.transcriptRecipient ? true : undefined,
              answer,
              review,
            },
          ],
          controller.signal,
        );
        controller.signal.throwIfAborted();
        return { answer, edits: [], cuts: count ? cuts : undefined };
      }
      const pauses = !referenceId && !activeSkill && findPausesIntent(message);
      if (pauses) {
        const ids = pauseTargets(compile(p).clips, selected, batch, pauses.scope, at);
        return await reviewPauses(ids, false, "Local pause scan");
      }
      const literal = transcriptSearch(message);
      if (literal) {
        if (literal.error) {
          throw Error(literal.error);
        }
        return await locate({ search: literal.text });
      }
      const audio = !reference && localExtraction(p, question, selected, activeSkill, batch);
      const inspecting = !audio && !explicit && inspectClipIntent(question);
      const webCall =
        !audio && !explicit && !activeSkill?.recipe && !inspecting && webIntent(question);
      const canvas = JSON.parse(requestPrompt);
      let composing = !!canvas.composition;
      if (
        data.names !== undefined &&
        (!remote || JSON.stringify(data.names) !== JSON.stringify(p.assets.map((a) => a.name)))
      ) {
        throw Error("Media changed. Review the names again.");
      }
      let research;
      if (webCall) {
        research = await webTurn(s, webCall, {
          canvas: composing ? canvas : undefined,
          request,
          chat,
          question,
          model,
          remote,
          controller,
          log,
          project: p,
        });
        if (research && !research.authorPrompt) {
          return research;
        }
      }
      const drafting = !audio && !composing && !activeSkill?.recipe && requestsSkill(question);
      const repair =
        !audio &&
        !composing &&
        !inspecting &&
        !drafting &&
        (localVisual(p, question, selected, at, reference, activeSkill) ||
          (!activeSkill && openingRepair(p, question, selected, at, reference)));
      const custom = !audio && !repair && !drafting && videoEditIntent(question);
      let video = (custom || inspecting) && visualTarget(p, question, selected, at, reference);
      const still =
        !audio &&
        !composing &&
        !inspecting &&
        !repair &&
        !custom &&
        animationTarget(p, requestPrompt);
      if (!audio && !inspecting && !repair && !research) {
        await checkSubscription(s.root, remote, model);
      }
      if (session !== s) {
        throw Error("Project changed. Ask again.");
      }
      controller.signal.throwIfAborted();
      s.pendingImage = undefined;
      const placement =
        !audio &&
        !composing &&
        !inspecting &&
        !custom &&
        !drafting &&
        !activeSkill &&
        !/\bglobal\b/i.test(question) &&
        assetInsert(p, question, reference);
      s.pendingAnimation = undefined;
      const direct =
        !audio &&
        !composing &&
        !inspecting &&
        !custom &&
        !drafting &&
        !still &&
        !placement &&
        !reference &&
        !remote &&
        !activeSkill &&
        directTrim(
          p,
          question,
          at,
          selected,
          recentTurns(exchanges).findLast((m) => m.review)?.review,
        );
      const localLabel = audio
        ? "Local audio"
        : inspecting
          ? "Local inspection"
          : activeSkill?.recipe
            ? "Local skill"
            : "Local opening repair";
      if (audio || repair || inspecting) {
        jobs.send({ type: "LABEL", label: localLabel });
      } else if (placement) {
        jobs.send({ type: "LABEL", label: "Local asset" });
      } else if (direct) {
        jobs.send({ type: "LABEL", label: "Local trim" });
      }
      log.record(
        "Clawcut",
        "request.started",
        audio || repair || inspecting
          ? localLabel + " requested"
          : placement
            ? "Asset placement requested"
            : direct
              ? "Local trim requested"
              : "Agent prompt received",
        {},
        "info",
        { prompt: message },
      );
      function imageFailure(reason, message) {
        log.record("Broker", "image.failed", message, { reason }, "warn");
        return message;
      }
      let jobStarted, image;
      const options = {
        log,
        renderOverrides: s.renderOverrides,
        webDeclined: webCall?.name === "choose_web_tool" && !research,
        networkRequest: (url, method, fetch) =>
          web(
            s,
            { name: "import_web_asset", arguments: { url: url.href } },
            controller.signal,
            log,
            { agent: true, method, fetch },
          ),
        project: p,
        editorRevision: z.uuid().optional().parse(data.revision),
        question,
        reference,
        memory,
        selected,
        batch,
        signal: controller.signal,
        analyze: (job) => worker(s, job, controller.signal),
        stageImage: async (url, data) => {
          try {
            const meta = await worker(s, { op: "inspect-image", data }, controller.signal);
            if (meta.error === "missing_pillow") {
              return imageFailure(
                "missing_pillow",
                "The image downloaded, but Clawcut needs Pillow. Install the Python dependencies in the setup guide.",
              );
            }
            if (meta.error === "invalid_image") {
              return imageFailure(
                "invalid_image",
                "The downloaded file could not be decoded as a still PNG, JPEG or WebP image.",
              );
            }
            if (meta.error === "dimensions") {
              return imageFailure("dimensions", "Choose a still image up to 16 megapixels.");
            }
            const basename = path.basename(url.pathname);
            const stem = /^[a-z0-9_-]{1,120}\.(png|jpe?g|webp)$/i.test(basename)
              ? path.parse(basename).name
              : url.hostname.slice(0, 120);
            image = { request, ...preparedImage(meta, data, stem, log) };
            const { extension } = image;
            const mime = extension === "jpg" ? "image/jpeg" : "image/" + extension;
            log.record("Broker", "image.validated", "Image ready for review · " + mime);
            return true;
          } catch {
            controller.signal.throwIfAborted();
            return imageFailure(
              "worker_failed",
              "The image downloaded, but the local media worker could not prepare a preview. Check the Python setup.",
            );
          }
        },
        publish: (job) => {
          if (session !== s || controller.signal.aborted || win.isDestroyed()) {
            return;
          }
          if (job.phase === "running" && jobStarted === undefined) {
            jobStarted = performance.now();
          }
          log.record(
            "Broker",
            "media." + job.phase,
            "Media job " + job.phase,
            {
              operation: job.mode,
              durationMs:
                job.phase === "running" ? undefined : Math.round(performance.now() - jobStarted),
            },
            job.phase === "failed" ? "error" : "info",
          );
          win.webContents.send("media-job", mediaJob.parse({ ...job, session: s.id, request }));
        },
      };
      let inspection;
      if (inspecting || (custom && video && video.frames <= 300)) {
        const label = jobs.asking.label;
        jobs.send({ type: "LABEL", label: "Inspecting clip locally" });
        try {
          inspection = await inspectClip(
            p,
            video,
            question,
            (job, signal) => worker(s, job, signal),
            controller.signal,
          );
        } catch {
          controller.signal.throwIfAborted();
          if (inspecting) {
            throw Error(
              "Could not inspect the picture. Choose an available image or video clip up to ten seconds.",
            );
          }
          log.record(
            "Broker",
            "inspection.failed",
            "Local inspection unavailable. Using the text brief only.",
            {},
            "warn",
          );
        } finally {
          jobs.send({ type: "LABEL", label });
        }
        controller.signal.throwIfAborted();
        if (session !== s) {
          throw Error("Project changed.");
        }
      }
      const modelPrompt =
        custom && inspection
          ? JSON.stringify({
              ...JSON.parse(requestPrompt),
              inspection: inspectionContext(question, inspection),
            })
          : (research?.authorPrompt ?? requestPrompt);
      const planner = !drafting && !still && (!composing || !!p.assets.length);
      const status = (label) => {
        controller.signal.throwIfAborted();
        if (session !== s) {
          throw Error("Project changed.");
        }
        jobs.send({ type: "LABEL", label });
      };
      const tools = {
        status,
        transcriptRecipient: recipient,
        labelsAllowed: !remote || data.names !== undefined,
        remote: Boolean(remote),
        transcriptStatus: () => {
          const speech = s.speech?.status();
          if (speech && speech.revision === data.revision) {
            const { status, version, done, total } = speech;
            return { status, available: s.speech.allowed(recipient), version, done, total };
          }
        },
        transcript: (args) => {
          const result = s.speech?.read(args, recipient, data.revision);
          if (result) {
            jobs.send({ type: "TRANSCRIPT_READ", request, recipient });
          }
          return result;
        },
        listGlobals: () => globals.list(),
        ask: (step) => s.agent.ask(step, remote, model, { ...options, planner: true }),
        inspect: (clip, terms) =>
          inspectClip(p, clip, terms, (job, signal) => worker(s, job, signal), controller.signal),
        verify: (pending, clip, from, to) =>
          verifyPicture(p, pending, clip, from, to, controller.signal),
        async render(name, args, clip) {
          const { signal } = controller;
          if (name === "propose_sequence") {
            return previewSequence(p, request, args, async (plan) => {
              const file = z
                .string()
                .regex(/^[a-f0-9]{32}\.mp4$/)
                .parse(await worker(s, { op: "preview", plan }, signal));
              const absolute = await inside(s.root, ".clawcut/tmp/" + file);
              try {
                if ((await fs.stat(absolute)).size > 64 * 1024 ** 2) {
                  throw Error("Preview too large.");
                }
                return await fs.readFile(absolute);
              } finally {
                await fs.unlink(absolute);
              }
            });
          }
          if (name === "propose_clip_edit") {
            return renderPicture(
              s,
              p,
              request,
              clip,
              undefined,
              { script: args.script },
              signal,
              log,
            );
          }
          const pending = await renderComposition(
            await resolveOpenShell(s.root),
            p,
            request,
            args,
            signal,
            log,
            worker,
            {
              limits: renderBudget(s),
              progress: (scene, count) =>
                status("Step · Rendering scene " + scene + " of " + count),
              resolveAsset: (asset) => inside(s.root, asset.path),
            },
          );
          if (!canvas.composition || args.scenes.some((item) => item.assetId)) {
            pending.preview.reviewOnly = true;
          }
          return pending;
        },
      };
      const result =
        audio ||
        (inspecting && { answer: inspectionSummary(inspection), edits: [] }) ||
        repair ||
        placement ||
        (direct
          ? await runTrim(options, direct)
          : planner
            ? await runEditorAgent(modelPrompt, options, tools)
            : await s.agent.ask(modelPrompt, remote, model, options));
      if (controller.signal.aborted || s !== session) {
        throw Error("Agent request cancelled.");
      }
      if (planner && result.pauseScan) {
        return await reviewPauses(
          result.pauseScan.clipIds,
          result.pauseScan.includeEdges,
          subscriptions[remote] ? providerLabel + " · " + model : model,
        );
      }
      if (planner && result.speechSearch) {
        return await locate(result.speechSearch);
      }
      let animation = result.pending;
      if (animation) {
        composing = !!animation.assets;
        video = result.video;
      }
      if (
        (composing && result.composition) ||
        (still && result.animation) ||
        (video && result.videoEdit)
      ) {
        if (video && result.videoEdit && video.frames > 300) {
          throw Error("Select an image or video clip up to 10 seconds. Split a longer clip first.");
        }
        const target =
          video || (still && p.clips.find((c) => c.id === selected && c.asset === still.id));
        const job = {
          job: randomUUID(),
          clipId: target?.id ?? still?.id ?? request,
          mode: "animation",
        };
        options.publish({ ...job, phase: "running" });
        try {
          animation = composing
            ? await renderComposition(
                await resolveOpenShell(s.root),
                p,
                request,
                result.composition,
                controller.signal,
                log,
                worker,
                {
                  limits: renderBudget(s),
                  progress: (scene, count) =>
                    options.publish({ ...job, phase: "running", scene, count }),
                },
              )
            : await renderPicture(
                s,
                p,
                request,
                video,
                still,
                video ? result.videoEdit : result.animation,
                controller.signal,
                log,
              );
          options.publish({ ...job, phase: "succeeded" });
        } catch (error) {
          options.publish({ ...job, phase: controller.signal.aborted ? "cancelled" : "failed" });
          throw error;
        }
        if (s !== session || controller.signal.aborted) {
          throw Error("Animation cancelled.");
        }
      }
      const draft = drafting ? skillDraft.parse(result.skillDraft) : undefined;
      const extracted =
        result.extraction && (audio || planner) ? audioProposal(p, result.extraction) : undefined;
      const proposal =
        extracted ??
        (draft
          ? {
              answer: "Review the instructions below before saving /" + draft.name + ".",
              edits: [],
            }
          : animation
            ? {
                answer: composing
                  ? !animation.preview.reviewOnly &&
                    ["replace", "append"].includes(sequenceIntent(question))
                    ? "Rendered the new sequence. Once applied, Undo restores the previous timeline."
                    : "Review the new sequence. You can append it or replace the timeline in one undoable edit."
                  : video
                    ? (result.check
                        ? result.check.passed
                          ? "Local OCR confirmed the replacement on all matching samples. "
                          : "Local OCR could not confirm the replacement throughout. Check the fades and text carefully. "
                        : "") +
                      "Compare the edited clip with the original. Applying replaces only this timeline instance."
                    : "Preview the video before adding it to Media. The original stays in your project.",
                edits: [],
              }
            : !inspecting &&
                !repair &&
                !placement &&
                !direct &&
                !requestedEdits(options, result.edits)
              ? clarifyEdit()
              : result);
      const { response, changes } = prepareReply(
        p,
        proposal.globalAsset || extracted ? { answer: proposal.answer, edits: [] } : proposal,
        memory?.revision,
      );
      if (extracted?.extraction) {
        changes.push({ description: extracted.answer });
      }
      if (proposal.globalAsset) {
        changes.push({ description: "Copy global asset into project" });
      }
      const command = editorAction.optional().parse(result.command);
      if (command) {
        if (
          (remote && !planner) ||
          drafting ||
          animation ||
          image ||
          result.edits.length ||
          !requestedAction(question, command.action) ||
          !validAction(p, command)
        ) {
          throw Error("Invalid editor command.");
        }
        changes.push({ description: "Editor command · " + command.action });
      }
      if (animation && composing) {
        changes.push({
          description:
            (animation.sequence ? "Assembled sequence · " : "Generated sequence · ") +
            animation.preview.scenes.length +
            " clips",
        });
      } else if (animation && video) {
        changes.push({
          clipId: video.id,
          description: "Replace the picture with a reviewed local render",
        });
      } else if (animation) {
        const { animationContext, animationSource } = JSON.parse(requestPrompt);
        const previousBrief =
          animationContext?.brief ??
          (animationSource ? memory?.conversation.at(-1)?.user : undefined);
        changes.push({
          animation: {
            source: still.id,
            mode: result.animation.mode,
            frames: animation.preview.frames,
            audio: result.animation.audio,
            brief: [previousBrief, question].filter(Boolean).join(" ").slice(-500),
          },
          description: "Create " + animation.preview.frames + "-frame animation from a still image",
        });
      }
      if (image) {
        changes.push({ description: "Add image to assets" });
      }
      const appendReply = (history) => [
        ...history.slice(-99),
        {
          chatId: chat,
          completedAt: new Date().toISOString(),
          question: message,
          animationSource: still && !animation ? still.id : undefined,
          skillDraft: draft,
          answer: response.answer,
          usedTranscript: jobs.asking?.transcriptRecipient ? true : undefined,
          model:
            audio || repair || inspecting
              ? localLabel
              : placement
                ? "Local asset"
                : direct
                  ? "Local trim"
                  : subscriptions[remote]
                    ? providerLabel + " · " + model
                    : model,
          review: changes.length
            ? {
                request,
                outcome: "unapplied",
                changes,
              }
            : undefined,
        },
      ];
      await updateMessages(s, appendReply, controller.signal);
      controller.signal.throwIfAborted();
      const summary =
        jobStarted !== undefined
          ? "Media job returned"
          : changes.length
            ? "Edit proposal returned"
            : "Answer returned without a timeline edit";
      log.record(
        "Clawcut",
        "request.completed",
        summary,
        {
          durationMs: Math.round(performance.now() - started),
        },
        "info",
        { response: response.answer },
      );
      if (animation && session === s && !controller.signal.aborted) {
        s.pendingAnimation = animation;
        return composing
          ? { ...response, composition: animation.preview, web: research?.web }
          : { ...response, animation: animation.preview };
      }
      if (image && session === s && !controller.signal.aborted) {
        s.pendingImage = image;
        return { ...response, image: image.preview };
      }
      if (proposal.globalAsset) {
        return { ...response, globalAsset: proposal.globalAsset };
      }
      if (extracted) {
        return extracted;
      }
      return command ? { ...response, command } : response;
    } catch (error) {
      if (controller.signal.aborted) {
        log.record("Clawcut", "request.cancelled", "Request cancelled");
        return { cancelled: true };
      }
      log.record("Clawcut", "request.failed", "Request failed", {}, "error");
      const failure = renderLimitReply(error);
      offer = suggestedIncrease(failure.renderLimit, failure);
      return failure;
    } finally {
      controller.abort();
      jobs.send({ type: "ANSWERED", offer });
    }
  }
  if (action === "export") {
    if (!sessionJobs(s).begin("EXPORT")) {
      throw Error("Wait for the export to finish.");
    }
    try {
      s.speech?.send({ type: "EXPORT", active: true });
      const { resolution, ...options } = exportOptions.parse(
        data.options === undefined ? { formats: [], source: "audio" } : data.options,
      );
      const size = resolution ?? (await readSettings()).exportResolution;
      // Renderer-supplied paths are never accepted. Only the broker holds the
      // destination of a single live, revision-bound local MCP request.
      const destination = data.mcp
        ? bridge.takeExport(s, data.mcp.request, data.mcp.revision)
        : undefined;
      return await exportVideo(s, p, compile(p, size), options, destination);
    } finally {
      s.speech?.send({ type: "EXPORT", active: false });
      sessionJobs(s).send({ type: "EXPORTED" });
    }
  }
  throw Error("Unknown action");
}
function item(label, key, action) {
  return {
    label,
    accelerator: "CmdOrCtrl+" + key,
    click: () => command(action),
  };
}

function command(name) {
  win.webContents.send("command", name);
}
files.logger.level = environmentLevel ?? (await readSettings()).logLevel ?? files.logger.level;
app
  .whenReady()
  .then(() => {
    // An unpacked macOS app shows the stock Electron dock icon otherwise.
    if (!app.isPackaged && process.platform === "darwin") {
      app.dock.setIcon(appIcon);
    }
    protocol.handle("cut", async (req) => {
      const url = new URL(req.url),
        s = session;
      const name = url.pathname.slice(1);
      if (s && url.hostname === s.id && /^(media|proxy)\//.test(name)) {
        return s.playback.respond(name, req);
      }
      const audio = /^global\/(media|proxy)\/([a-f0-9-]{36})$/.exec(name);
      if (s && url.hostname === s.id && audio) {
        try {
          const source = await globals.audio(audio[2]);
          if (session !== s) {
            return new Response(null, { status: 403 });
          }
          if (s.globalPlayback?.root !== source.root) {
            s.globalPlayback?.close();
            s.globalPlayback = createPlayback(source.root);
          }
          return s.globalPlayback.respond(source.path.replace("media/", audio[1] + "/"), req);
        } catch {
          return new Response(null, { status: 404 });
        }
      }
      const globalThumb = /^global\/([a-f0-9-]{36})\.jpg$/.exec(name);
      if (s && url.hostname === s.id && globalThumb && z.uuid().safeParse(globalThumb[1]).success) {
        const file = await globals.thumbnail(globalThumb[1]);
        return net.fetch(pathToFileURL(file).href, { headers: req.headers });
      }
      const pending = [s?.pendingAnimation, s?.mcpPreview].find(
        (item) => item && name === "animation/" + item.preview.token + ".mp4",
      );
      if (pending && url.hostname === s.id) {
        return previewResponse(new Blob([pending.bytes], { type: "video/mp4" }), req);
      }
      if (
        !s ||
        url.hostname !== s.id ||
        !/^([\w-]+\.jpg|exports\/v\d+\/beat-\d+\.jpg)$/.test(name)
      ) {
        return new Response(null, { status: 403 });
      }
      const file = await inside(s.root, name.startsWith("exports/") ? name : ".clawcut/" + name);
      return net.fetch(pathToFileURL(file).href, { headers: req.headers });
    });
    ipcMain.handle("editor", request);
    win = desktopWindow({
      title: "Clawcut",
      width: 1480,
      height: 940,
      minWidth: 1050,
      minHeight: 700,
    });
    if (process.versions.electron) {
      void listenEditor(
        async (call, version, signal) => {
          const result = await bridge.call(call, version, signal);
          if (
            call.name === "open_render_limits" &&
            result.status === "dispatched" &&
            !win.isDestroyed()
          ) {
            if (win.isMinimized()) {
              win.restore();
            }
            win.show();
            win.focus();
          }
          return result;
        },
        undefined,
        skillCatalog(() => session, app.getPath("userData")),
        updates,
        {
          packaged: app.isPackaged,
          development,
          stopped: () => {
            stopMcp = undefined;
          },
        },
      )
        .then((close) => {
          if (win.isDestroyed()) {
            close();
          } else {
            stopMcp = close;
          }
        })
        .catch(
          /** @param {unknown} error */ (error) => {
            process.stderr.write("Clawcut MCP unavailable. " + String(error) + "\n");
          },
        );
    }
    win.on("closed", () => {
      stopMcp?.();
      for (const window of logWindows.values()) {
        window.destroy();
      }
    });
    const canClose = () => {
      if (session && sessionJobs(session).exporting) {
        return (
          dialog.showMessageBoxSync(win, {
            type: "warning",
            message: "Cancel the export and quit?",
            detail:
              "The video is not finished." + (dirty ? " Your unsaved changes will be lost." : ""),
            buttons: ["Keep exporting", "Cancel export and quit"],
            cancelId: 0,
            defaultId: 0,
          }) === 1
        );
      }
      return (
        !dirty ||
        dialog.showMessageBoxSync(win, {
          message: "Discard unsaved changes?",
          buttons: ["Keep editing", "Discard"],
          cancelId: 0,
        }) === 1
      );
    };
    win.on("close", (event) => {
      if (!canClose()) {
        event.preventDefault();
      }
    });
    if (development) {
      process.on("message", (message) => {
        // Only the dev launcher interprets this exit code as a restart.
        if (message === "restart" && session && sessionJobs(session).asking) {
          process.stderr.write(
            "Skipping development restart during an active agent request. Save a desktop source file again when ready.\n",
          );
          return;
        }
        if (message === "restart" && canClose()) {
          void shutdown(75);
        }
      });
    }
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        ...(process.platform === "darwin" ? [{ role: "appMenu" }] : []),
        {
          label: "File",
          submenu: [
            item("New Project…", "N", "new"),
            item("Open Project…", "O", "open"),
            item("Save Project", "S", "save"),
            item("Global settings…", ",", "settings"),
            { label: "Project Settings…", click: () => command("projectSettings") },
            item("Add Media…", "I", "import"),
            item("Export…", "E", "export"),
            { role: "close" },
          ],
        },
        { role: "editMenu" },
        {
          label: "View",
          submenu: [
            item("Project Logs…", "Shift+L", "logs"),
            item("OpenShell Logs…", "Alt+L", "openShellLogs"),
            {
              label: "Open Logs Folder",
              click: () => {
                void showLogDirectory();
              },
            },
          ],
        },
        { label: "Help", submenu: [item("Keyboard Shortcuts", "/", "shortcuts")] },
      ]),
    );
    return win.loadURL(page);
  })
  .catch(
    /** @param {unknown} error */ (error) => {
      dialog.showErrorBox("Clawcut", String(error));
      app.quit();
    },
  );
app.on("will-quit", (event) => {
  if (session || retiring.size) {
    event.preventDefault();
    void shutdown(0);
  }
});
app.on("window-all-closed", () => app.quit());
