import { app, BrowserWindow, Menu, dialog, ipcMain, net, protocol, shell } from "electron";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  conversation,
  modelName,
  assetSchema,
  compile,
  context,
  empty,
  projectSchema,
  reportSchema,
} from "../out/model.js";
import { ask, localModels } from "./openclaw.mjs";

const base = path.resolve(import.meta.dirname, "..");
const devPort = process.env.CLAWCUT_DEV_PORT;
const development = !app.isPackaged && devPort && /^\d{1,5}$/.test(devPort);
const page = development
  ? `http://127.0.0.1:${devPort}/`
  : pathToFileURL(path.join(base, "dist/index.html")).href;
let win,
  session,
  dirty = false;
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
  if (!file.startsWith(root + path.sep) || (await fs.realpath(file)) !== file)
    throw Error("Unsafe project path");
  return file;
}
async function read(root, name) {
  return fs.readFile(await inside(root, name), "utf8");
}
async function save(s, p) {
  if (s.saving) throw Error("Save in progress");
  s.saving = true;
  try {
    const next = JSON.stringify(p, null, 2) + "\n";
    const file = path.join(s.root, "project.json");
    if (s.raw === undefined) await fs.writeFile(file, next, { flag: "wx" });
    else {
      const tmp = path.join(s.root, ".clawcut", randomUUID() + ".json");
      await inside(s.root, ".clawcut");
      await fs.writeFile(tmp, next, { flag: "wx" });
      try {
        if (s.raw !== (await read(s.root, "project.json")))
          throw Error("Project changed on disk. Reopen before saving.");
        await fs.rename(tmp, file);
      } finally {
        await fs.unlink(tmp).catch(() => {});
      }
    }
    s.raw = next;
  } finally {
    s.saving = false;
  }
}
async function choose(create) {
  const result = await dialog.showOpenDialog(win, {
    title: create ? "Choose a new empty project folder" : "Open project folder",
    properties: ["openDirectory", "createDirectory"],
  });
  if (result.canceled) return null;
  const root = await fs.realpath(result.filePaths[0]);
  if (create && (await fs.readdir(root)).some((n) => n !== ".DS_Store"))
    throw Error("Choose an empty folder");
  const raw = create ? undefined : await read(root, "project.json");
  const p = projectSchema.parse(create ? empty(path.basename(root)) : JSON.parse(raw));
  for (const dir of ["media", ".clawcut", ".clawcut/tmp", "exports"]) {
    await fs.mkdir(path.join(root, dir), { recursive: true });
    await inside(root, dir);
  }
  const next = { root, raw, id: randomUUID(), previews: [], queue: Promise.resolve(), revision: 0 };
  if (create) await save(next, p);
  session = next;
  dirty = false;
  return { project: p, id: next.id };
}
function enqueuePreview(s, job) {
  // Coalesce intermediate edits while a render is running.
  const revision = ++s.revision;
  const result = s.queue.then(() => {
    if (s !== session || revision !== s.revision) throw Error("Preview superseded");
    return worker(s, job);
  });
  s.queue = result.catch(() => {});
  return result;
}
function worker(s, job) {
  return new Promise((resolve, reject) => {
    const child = spawn("python3", ["-B", path.join(base, "backend/media.py"), s.root], {
      cwd: base,
    });
    let out = "",
      err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", reject);
    child.stdin.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) return reject(Error(err || "Media worker stopped"));
      try {
        resolve(JSON.parse(out));
      } catch {
        reject(Error("Invalid media worker response"));
      }
    });
    child.stdin.end(JSON.stringify(job));
  });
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
    const id = randomUUID();
    const relative = "media/" + id + path.extname(file).toLowerCase();
    await inside(s.root, "media");
    await fs.copyFile(file, path.join(s.root, relative), fs.constants.COPYFILE_EXCL);
    const meta = await worker(s, { op: "prepare", path: relative });
    assets.push(assetSchema.parse({ ...meta, id, path: relative, name: path.basename(file) }));
  }
  return assets;
}
async function messages(s) {
  const directory = await inside(s.root, ".clawcut");
  const name = "conversation.json";
  if (!(await fs.readdir(directory)).includes(name)) return [];
  return conversation.parse(JSON.parse(await read(s.root, ".clawcut/" + name)));
}

async function request(event, action, data) {
  if (
    event.senderFrame !== win.webContents.mainFrame ||
    event.senderFrame.url.split("#")[0] !== page
  )
    throw Error("Invalid sender");
  if (action === "new" || action === "open") {
    if (session?.asking) throw Error("Wait for OpenClaw before switching projects");
    return choose(action === "new");
  }
  const s = session;
  if (!s || data?.id !== s.id) throw Error("Open a project folder first");
  switch (action) {
    case "models":
      return localModels();
    case "conversation":
      return messages(s);
    case "dirty":
      dirty = z.boolean().parse(data.value);
      return;
    case "changed":
      return !s.saving && s.raw !== (await read(s.root, "project.json"));
    case "reload": {
      const raw = await read(s.root, "project.json");
      const project = projectSchema.parse(JSON.parse(raw));
      s.raw = raw;
      return project;
    }
    case "import":
      return importMedia(s, data.one === true);
    case "reports": {
      const dir = await inside(s.root, "exports");
      const versions = (await fs.readdir(dir))
        .filter((v) => /^v\d+$/.test(v))
        .sort((a, b) => Number(b.slice(1)) - Number(a.slice(1)));
      const reports = [];
      for (const name of versions) {
        try {
          reports.push(
            reportSchema.parse(JSON.parse(await read(s.root, "exports/" + name + "/report.json"))),
          );
        } catch {
          /* Ignore interrupted exports. */
        }
      }
      return reports;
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
  if (action === "save") return save(s, p);
  if (action === "ask") {
    const question = z.string().trim().min(1).max(1500).parse(data.question);
    const prompt = context(
      p,
      question,
      z.int().nonnegative().parse(data.at),
      z.string().max(64).optional().parse(data.selected),
    );
    if (data.remote === true) {
      const result = await dialog.showMessageBox(win, {
        message: "Send this text to OpenAI?",
        detail: prompt,
        buttons: ["Cancel", "Send once"],
        defaultId: 0,
        cancelId: 0,
      });
      if (result.response !== 1) throw Error("Request cancelled");
    }
    const remote = data.remote === true;
    const model = remote ? "gpt-4.1-mini" : modelName.parse(data.model);
    if (s.asking) throw Error("Wait for the current request");
    s.asking = true;
    try {
      const response = await ask(s.root, prompt, remote, model);
      const history = await messages(s);
      const directory = await inside(s.root, ".clawcut");
      const temp = path.join(directory, randomUUID() + ".json");
      const next = conversation.parse([
        ...history.slice(-99),
        { question, answer: response.answer, model },
      ]);
      await fs.writeFile(temp, JSON.stringify(next, null, 2), { flag: "wx", mode: 0o600 });
      await fs.rename(temp, path.join(directory, "conversation.json"));
      return response;
    } finally {
      s.asking = false;
    }
  }
  if (action === "export" || action === "preview") {
    const plan = compile(p);
    const run = action === "preview" ? enqueuePreview : worker;
    const result = await run(s, { op: action, plan, project: p });
    if (action === "export") return reportSchema.parse(result);
    const name = z
      .string()
      .regex(/^[a-f0-9]{32}\.mp4$/)
      .parse(result);
    s.previews.push(name);
    if (s.previews.length > 2)
      await fs.unlink(await inside(s.root, ".clawcut/tmp/" + s.previews.shift())).catch(() => {});
    return name;
  }
  throw Error("Unknown action");
}
function command(name) {
  win.webContents.send("command", name);
}
app
  .whenReady()
  .then(() => {
    protocol.handle("cut", async (req) => {
      const url = new URL(req.url),
        s = session;
      const name = url.pathname.slice(1);
      if (
        !s ||
        url.hostname !== s.id ||
        !/^([\w-]+\.jpg|tmp\/[a-f0-9]{32}\.mp4|exports\/v\d+\/beat-\d+\.jpg)$/.test(name)
      )
        return new Response(null, { status: 403 });
      const file = await inside(s.root, name.startsWith("exports/") ? name : ".clawcut/" + name);
      return net.fetch(pathToFileURL(file).href, { headers: req.headers });
    });
    ipcMain.handle("editor", request);
    win = new BrowserWindow({
      width: 1480,
      height: 940,
      minWidth: 1050,
      minHeight: 700,
      backgroundColor: "#101114",
      webPreferences: {
        devTools: Boolean(development),
        sandbox: true,
        nodeIntegration: false,
        contextIsolation: true,
        preload: path.join(base, "desktop/preload.cjs"),
      },
    });
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (event) => event.preventDefault());
    win.webContents.session.setPermissionRequestHandler((_web, _perm, cb) => cb(false));
    const canClose = () =>
      !dirty ||
      dialog.showMessageBoxSync(win, {
        message: "Discard unsaved changes?",
        buttons: ["Keep editing", "Discard"],
        cancelId: 0,
      }) === 1;
    win.on("close", (event) => {
      if (!canClose()) event.preventDefault();
    });
    if (development) {
      process.on("message", (message) => {
        // Only the dev launcher interprets this exit code as a restart.
        if (message === "restart" && canClose()) app.exit(75);
      });
    }
    const item = (label, key, action) => ({
      label,
      accelerator: "CmdOrCtrl+" + key,
      click: () => command(action),
    });
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        ...(process.platform === "darwin" ? [{ role: "appMenu" }] : []),
        {
          label: "File",
          submenu: [
            item("New Project…", "N", "new"),
            item("Open Project…", "O", "open"),
            item("Save Project", "S", "save"),
            item("Add Media…", "I", "import"),
            item("Export…", "E", "export"),
            { role: "close" },
          ],
        },
        { role: "editMenu" },
        { label: "Help", submenu: [item("Keyboard Shortcuts", "/", "shortcuts")] },
      ]),
    );
    return win.loadURL(page);
  })
  .catch((error) => {
    dialog.showErrorBox("Claw Cut", String(error));
    app.quit();
  });
app.on("window-all-closed", () => app.quit());
