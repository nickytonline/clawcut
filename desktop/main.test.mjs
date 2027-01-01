import { preparePauses } from "./pauses.fixture.mjs";
import fs from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { expect, it, vi } from "vite-plus/test";
import { addClip, apply, chatContext, context, reply } from "../out/model.js";
import { resolveSkill } from "../out/skills.js";
import { sample } from "../src/sample";
import { localModels } from "./openclaw.mjs";
import { subscriptions } from "./subscriptions.mjs";
const { chatgpt, copilot } = subscriptions;
// Exercise the desktop broker with real folders and media, replacing Electron and the sandbox.
const shell = vi.hoisted(() => ({
  event: { senderFrame: { url: "" } },
  nativeLogs: { senderFrame: { url: "" } },
  logs: { senderFrame: { url: "" } },
  openPath: vi.fn(),
  saveDialog: vi.fn(),
  fetch: vi.fn(),
  dialog: vi.fn(),
  confirm: vi.fn(),
  send: vi.fn(),
  remote: vi.fn(),
  exit: vi.fn(),
  ask: vi.fn(),
  web: vi.fn(),
  start: vi.fn(() => ({
    status: () => "ready",
    setSkills: vi.fn(),
    setNetwork: vi.fn(async () => {}),
    withOnce: vi.fn((_project, _session, _once, fetch) => fetch()),
    ask: shell.ask,
    web: shell.web,
    close: vi.fn(async () => {}),
  })),
  request: undefined,
  bridge: undefined,
  media: undefined,
}));
vi.mock("./editor-mcp.mjs", async (original) => {
  const module = await original();
  return {
    ...module,
    editorBridge: (...args) => {
      shell.bridge = module.editorBridge(...args);
      return shell.bridge;
    },
  };
});
vi.mock("./subscriptions.mjs", async (original) => {
  const { subscriptions } = await original();
  function mockPlan(key) {
    return {
      ...subscriptions[key],
      models: vi.fn(async () => []),
      profileStatus: vi.fn(async () => "none"),
      warmProfile: vi.fn(),
      forgetProfile: vi.fn(),
      signOut: vi.fn(async () => {}),
    };
  }
  return {
    subscriptions: {
      chatgpt: mockPlan("chatgpt"),
      copilot: mockPlan("copilot"),
    },
  };
});
vi.mock("./openclaw.mjs", async (original) => ({
  ...(await original()),
  createProjectAgent: shell.start,
  localModels: vi.fn(),
}));
vi.mock("electron", () => ({
  app: {
    isPackaged: true,
    whenReady: () => Promise.resolve(),
    on: vi.fn(),
    exit: shell.exit,
    quit: vi.fn(),
    getPath: (name) => path.join(tmpdir(), "clawcut-test-" + name),
    setName: vi.fn(),
    dock: { setIcon: vi.fn() },
  },
  Menu: { setApplicationMenu: vi.fn(), buildFromTemplate: vi.fn() },
  BrowserWindow: class {
    constructor(options) {
      if (options.title === "Project Logs" || options.title === "OpenShell Logs") {
        this.webContents.mainFrame = (
          options.title === "Project Logs" ? shell.logs : shell.nativeLogs
        ).senderFrame;
        this.webContents.send = vi.fn();
      }
    }
    show = vi.fn();
    focus = vi.fn();
    isDestroyed = () => false;
    webContents = {
      send: shell.send,
      mainFrame: shell.event.senderFrame,
      setWindowOpenHandler: vi.fn(),
      on: vi.fn(),
      session: { setPermissionRequestHandler: vi.fn() },
    };
    on = vi.fn();
    loadURL(url) {
      this.webContents.mainFrame.url = url;
    }
  },
  dialog: {
    showErrorBox: vi.fn(),
    showOpenDialog: shell.dialog,
    showSaveDialog: shell.saveDialog,
    showMessageBoxSync: shell.confirm,
    showMessageBox: shell.remote,
  },
  ipcMain: {
    handle: (_, callback) => {
      shell.request = callback;
    },
  },
  net: { fetch: shell.fetch },
  shell: { openPath: shell.openPath },
  protocol: {
    registerSchemesAsPrivileged: vi.fn(),
    handle: (scheme, handler) => {
      if (scheme === "cut") {
        shell.media = handler;
      }
    },
  },
}));

async function pendingNetwork(id) {
  let network;
  await vi.waitFor(async () => {
    network = (await shell.request(shell.event, "agentStatus", { id })).network;
    expect(network).toBeDefined();
  });
  return network;
}

it("creates a folder, imports media, saves, previews and detects conflicting external edits", async () => {
  const { app, dialog } = await import("electron");
  app.dock.setIcon.mockClear();
  dialog.showErrorBox.mockClear();
  vi.stubEnv("CLAWCUT_DEV_PORT", "5173");
  await import("./main.mjs");
  vi.unstubAllEnvs();
  expect(dialog.showErrorBox.mock.calls).toEqual([]);
  expect(app.dock.setIcon.mock.calls).toEqual([]);
  expect(shell.event.senderFrame.url).toMatch(/^file:.*\/dist\/index\.html$/);
  const dir = await fs.mkdtemp(path.join(tmpdir(), "clawcut-folder-"));
  try {
    const folder = path.join(dir, "Demo");
    await fs.mkdir(folder);
    const file = path.join(folder, "project.json");
    const take = path.join(dir, "take.mp4");
    execFileSync("ffmpeg", [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=s=320x180:r=30:d=0.4",
      take,
    ]);
    const photo = path.join(dir, "Photo.JPEG");
    execFileSync("ffmpeg", [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=teal:s=640x640",
      "-frames:v",
      "1",
      photo,
    ]);
    const request = shell.request.bind(null, shell.event);
    shell.dialog
      .mockResolvedValueOnce({ filePaths: [folder] })
      .mockResolvedValueOnce({ filePaths: [take, photo] })
      .mockResolvedValueOnce({ filePaths: [folder] });
    const { id, project: initial } = await request("new");
    expect(initial.name).toBe("Demo");
    expect(shell.start).toHaveBeenCalledWith(
      await fs.realpath(folder),
      expect.anything(),
      [],
      expect.any(Function),
    );
    const agent = shell.start.mock.results.at(-1).value;
    expect(await request("agentStatus", { id })).toBe("ready");
    const assets = await request("import", { id });
    expect(assets[1]).toMatchObject({
      name: "Photo.JPEG",
      path: expect.stringMatching(/\.jpeg$/),
      kind: "image",
      width: 640,
      height: 640,
      frames: 150,
      audio: false,
    });
    expect(await fs.readFile(path.join(folder, assets[1].path))).toEqual(await fs.readFile(photo));
    const project = addClip({ ...initial, assets }, assets[0], "video");
    await request("save", { id, project });
    const bytes = await fs.readFile(take);
    const url = `cut://${id}/${assets[0].path}`;
    const readMedia = (name) => shell.media(new Request(`cut://${id}/${name}`));
    const still = await readMedia(assets[1].path);
    expect(still.headers.get("Content-Type")).toBe("image/jpeg");
    expect(Buffer.from(await still.arrayBuffer())).toEqual(await fs.readFile(photo));
    expect((await readMedia("media/file.html")).status).toBe(403);
    await fs.symlink(take, path.join(folder, "media", "link.mp4"));
    expect((await readMedia("media/link.mp4")).ok).toBe(false);
    expect(await fs.readdir(path.join(folder, ".clawcut/tmp"))).toEqual([]);
    const card = await request("previewCard", { id, text: "Hello", portrait: true });
    const png = Buffer.from(card, "base64");
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([540, 960]);
    const fallback = assets[0].path.replace("media/", "proxy/");
    const proxies = await Promise.all([readMedia(fallback), readMedia(fallback)]);
    expect(proxies.every((response) => response.ok)).toBe(true);
    expect(await fs.readdir(path.join(folder, ".clawcut/tmp"))).toHaveLength(1);
    await Promise.all(proxies.map((response) => response.arrayBuffer()));
    const range = (value) => shell.media(new Request(url, { headers: { Range: value } }));
    const initialRange = await range("bytes=0-");
    expect(initialRange.status).toBe(206);
    expect(initialRange.headers.get("Accept-Ranges")).toBe("bytes");
    expect(initialRange.headers.get("Content-Type")).toBe("video/mp4");
    expect(initialRange.headers.get("Content-Range")).toBe(
      `bytes 0-${bytes.length - 1}/${bytes.length}`,
    );
    expect(Buffer.from(await initialRange.arrayBuffer())).toEqual(bytes);
    const seek = await range("bytes=32-47");
    expect(seek.status).toBe(206);
    expect(seek.headers.get("Content-Range")).toBe(`bytes 32-47/${bytes.length}`);
    expect(seek.headers.get("Content-Length")).toBe("16");
    expect(Buffer.from(await seek.arrayBuffer())).toEqual(bytes.subarray(32, 48));
    const tail = await range("bytes=-16");
    expect(Buffer.from(await tail.arrayBuffer())).toEqual(bytes.subarray(-16));
    const outside = await range(`bytes=${bytes.length}-`);
    expect(outside.status).toBe(416);
    expect(outside.headers.get("Content-Range")).toBe(`bytes */${bytes.length}`);
    expect(shell.start).toHaveBeenCalledOnce();
    expect(agent.close).not.toHaveBeenCalled();
    const reopened = await request("open");
    expect((await range("bytes=0-")).status).toBe(403);
    expect(agent.close).toHaveBeenCalledOnce();
    expect(shell.start).toHaveBeenCalledTimes(2);
    expect(reopened.project).toEqual(project);
    await request("showLogs", { id: reopened.id });
    await expect(shell.request(shell.logs, "projectLogs", { id })).rejects.toThrow();
    await expect(shell.request(shell.logs, "new")).rejects.toThrow();
    const { entries } = await shell.request(shell.logs, "projectLogs", { id: reopened.id });
    expect(entries.map((item) => item.event)).toEqual(["network.policy", "project.opened"]);
    expect(JSON.stringify(entries)).not.toContain(folder);
    const active = { id: reopened.id };
    const previous = shell.start.mock.results.at(-1).value;
    const domains = [{ host: "example.com", includeSubdomains: true }];
    const settings = {
      folder: await fs.realpath(folder),
      globalAssetsDirectory: (await request("settings")).globalAssetsDirectory,
      domains: [],
      approved: true,
    };
    expect(await request("projectSettings", active)).toEqual(settings);
    await expect(request("saveProjectSettings", { id, domains })).rejects.toThrow();
    await expect(request("saveProjectSettings", { ...active, domains: ["*"] })).rejects.toThrow();
    expect(previous.close).not.toHaveBeenCalled();
    const saved = await request("saveProjectSettings", { ...active, domains });
    expect(saved).toEqual({ ...settings, domains });
    expect(previous.close).not.toHaveBeenCalled();
    expect(previous.setNetwork).toHaveBeenLastCalledWith(domains, []);
    expect(await request("projectSettings", active)).toEqual(saved);
    const allow = (host, includeSubdomains = false) =>
      request("allowDomain", { ...active, rule: { host, includeSubdomains } });
    const starts = shell.start.mock.calls.length;
    expect(await allow("assets.example.com")).toBe("already_allowed");
    expect(shell.start).toHaveBeenCalledTimes(starts);
    await expect(allow("*.example.org")).rejects.toThrow();
    expect(await allow("example.org")).toBe("applied");
    expect(await allow("example.org", true)).toBe("applied");
    expect(await allow("example.org")).toBe("already_allowed");
    expect(previous.setNetwork).toHaveBeenLastCalledWith(
      [...domains, { host: "example.org", includeSubdomains: true }],
      [],
    );
    await fs.writeFile(
      path.join(folder, ".clawcut/network.json"),
      JSON.stringify({ allowedDomains: domains }),
    );
    await expect(allow("other.example.org")).rejects.toThrow("Review changed");
    expect(shell.start).toHaveBeenCalledTimes(starts);
    previous.setNetwork.mockRejectedValueOnce(Error("Live policy update failed"));
    await request("saveProjectSettings", { ...active, domains: [] });
    expect(previous.setNetwork).toHaveBeenLastCalledWith([], []);
    expect(previous.close).toHaveBeenCalledOnce();
    expect(shell.start.mock.calls.at(-1)[2]).toEqual([]);
    const restarted = shell.start.mock.results.at(-1).value;
    restarted.setNetwork.mockRejectedValueOnce(Error("Live policy update failed"));
    expect(await allow("example.org")).toBe("applied");
    expect(restarted.close).toHaveBeenCalledOnce();
    expect(shell.start.mock.calls.at(-1)[2]).toEqual([
      { host: "example.org", includeSubdomains: false },
    ]);
    await request("showOpenShellLogs", active);
    const stream = shell.start.mock.calls.at(-1)[1].startStream("sandbox");
    stream.append("private path");
    await expect(shell.request(shell.nativeLogs, "openShellLogs", active)).resolves.toMatchObject({
      stream: { sandbox: "sandbox", lines: [{ line: "private path" }] },
    });
    await expect(shell.request(shell.nativeLogs, "openShellLogs", { id })).rejects.toThrow();
    await expect(shell.request(shell.nativeLogs, "projectLogs", active)).rejects.toThrow();
    await expect(shell.request(shell.logs, "openShellLogs", active)).rejects.toThrow();
    await expect(
      shell.request(shell.nativeLogs, "exportOpenShellLogs", {
        ...active,
        sandbox: "stale",
        denials: false,
      }),
    ).rejects.toThrow();
    await expect(shell.request(shell.nativeLogs, "new", active)).rejects.toThrow();
    await expect(request("save", { id, project })).rejects.toThrow();
    const external = JSON.stringify({ ...project, name: "Revised" });
    await fs.writeFile(file, external);
    expect(await request("changed", { id: reopened.id })).toBe(true);
    await expect(request("save", { id: reopened.id, project })).rejects.toThrow("changed on disk");
    expect(await fs.readFile(file, "utf8")).toBe(external);
    expect((await request("reload", { id: reopened.id })).name).toBe("Revised");
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}, 30_000);

it("renders the requested MCP destination once and confirms MP4 and sidecars together", async () => {
  await import("./main.mjs");
  const dir = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), "mcp-export-")));
  try {
    const folder = path.join(dir, "Demo");
    await fs.mkdir(folder);
    shell.dialog.mockResolvedValueOnce({ filePaths: [folder] });
    const { id, project } = await shell.request(shell.event, "new");
    project.clips.push({
      id: "title",
      track: "video",
      card: "Hello",
      frames: 6,
      start: 0,
      offset: 0,
      layout: "fit",
      fade: false,
      muted: false,
    });
    project.markers.push({ id: "phrase", kind: "phrase", at: 0, text: "Hello" });
    const options = { resolution: "1080p", formats: ["srt", "vtt", "txt"], source: "markers" };
    const revision = crypto.randomUUID();
    const requestExport = async (target) => {
      const pending = shell.bridge.call(
        { name: "export_video", arguments: { path: target, ...options } },
        revision,
      );
      const [, packet] = shell.send.mock.lastCall;
      await shell.request(shell.event, "editorResult", {
        id,
        request: packet.request,
        value: { status: "pending_review" },
      });
      await pending;
      return { request: packet.request, revision };
    };
    const render = (mcp) => shell.request(shell.event, "export", { id, project, options, mcp });
    shell.saveDialog.mockClear();
    const ticket = await requestExport(dir);
    await expect(render({ ...ticket, revision: crypto.randomUUID() })).rejects.toThrow("expired");
    const first = await render(ticket);
    expect(first).toMatchObject({
      version: "v001",
      filename: "Demo.mp4",
      sidecars: { formats: options.formats },
    });
    for (const ext of ["mp4", ...options.formats]) {
      expect(await fs.readFile(path.join(dir, "Demo." + ext))).toEqual(
        await fs.readFile(path.join(folder, "exports/v001/video." + ext)),
      );
    }
    await expect(render(ticket)).rejects.toThrow("expired");
    shell.remote.mockResolvedValueOnce({ response: 0 });
    expect(await render(await requestExport(path.join(dir, "Demo.mp4")))).toBeNull();
    expect(shell.remote).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        detail: ["mp4", ...options.formats].map((ext) => path.join(dir, "Demo." + ext)).join("\n"),
        defaultId: 0,
      }),
    );
    expect(await fs.readdir(path.join(folder, "exports"))).toEqual(["v001"]);
    await expect(
      render(await requestExport(path.join(folder, "media", "new.mp4"))),
    ).rejects.toThrow("managed project");
    expect(shell.saveDialog).not.toHaveBeenCalled();
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}, 30_000);

it("exports an MP4 to the native picker destination and preserves project history", async () => {
  await import("./main.mjs");
  const root = await fs.mkdtemp(path.join(tmpdir(), "clawcut-export-"));
  try {
    const folder = path.join(root, "Demo");
    await fs.mkdir(folder);
    shell.dialog.mockResolvedValueOnce({ filePaths: [folder] });
    const { id, project } = await shell.request(shell.event, "new");
    const destination = path.join(root, "My video");
    const ignored = path.join(root, "renderer.mp4");
    const render = (options) =>
      shell.request(shell.event, "export", { id, project, filePath: ignored, options });
    await expect(render()).rejects.toThrow("before exporting");
    project.clips.push({
      id: "title",
      track: "video",
      card: "Hello",
      frames: 6,
      start: 0,
      offset: 0,
      layout: "fit",
      fade: false,
      muted: false,
    });
    const picker = Promise.withResolvers();
    shell.saveDialog.mockReturnValueOnce(picker.promise);
    const pending = render();
    await expect(render()).rejects.toThrow("Wait for the export");
    picker.resolve({ canceled: true });
    expect(await pending).toBeNull();
    expect(shell.saveDialog).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        defaultPath: "Demo.mp4",
        filters: [{ name: "MP4 video", extensions: ["mp4"] }],
      }),
    );
    expect(await fs.readdir(path.join(folder, "exports"))).toEqual([]);
    shell.saveDialog.mockResolvedValueOnce({ filePath: destination });
    const report = await render();
    expect(report.version).toBe("v001");
    expect(report.checks[0]).toContain("3840 × 2160");
    const bytes = await fs.readFile(destination + ".mp4");
    expect(bytes.toString("ascii", 4, 8)).toBe("ftyp");
    expect(await fs.readFile(path.join(folder, "exports/v001/video.mp4"))).toEqual(bytes);
    await expect(fs.stat(ignored)).rejects.toMatchObject({ code: "ENOENT" });
    shell.saveDialog.mockResolvedValueOnce({
      filePath: path.join(folder, "exports/v001/video.mp4"),
    });
    await expect(render()).rejects.toThrow("preserve project media and export history");
    expect(await fs.readFile(destination + ".mp4")).toEqual(bytes);
    expect(await shell.request(shell.event, "reports", { id })).toEqual([report]);
    expect(JSON.stringify(report)).not.toContain(destination);
    const options = { formats: ["srt", "vtt", "txt"], source: "markers" };
    await expect(render({ ...options, formats: ["../txt"] })).rejects.toThrow();
    await expect(render({ ...options, formats: ["srt", "srt"] })).rejects.toThrow();
    project.markers.push({ id: "phrase", kind: "phrase", at: 1, text: "Demo & test" });
    const upload = path.join(root, "My video.v2");
    await fs.writeFile(upload + ".MP4", "old movie");
    await fs.writeFile(upload + ".srt", "old captions");
    await fs.writeFile(upload + ".txt", "keep");
    shell.saveDialog.mockResolvedValueOnce({ filePath: upload + ".MP4" });
    shell.remote.mockResolvedValueOnce({ response: 0 });
    expect(await render(options)).toBeNull();
    expect(shell.remote).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        detail: "My video.v2.srt\nMy video.v2.txt",
        buttons: ["Cancel", "Replace"],
        cancelId: 0,
      }),
    );
    expect(await fs.readFile(upload + ".MP4", "utf8")).toBe("old movie");
    expect(await fs.readFile(upload + ".srt", "utf8")).toBe("old captions");
    expect(await fs.readFile(upload + ".txt", "utf8")).toBe("keep");
    expect(await fs.readdir(path.join(folder, "exports"))).toEqual(["v001"]);
    shell.remote.mockResolvedValueOnce({ response: 1 });
    shell.saveDialog.mockResolvedValueOnce({ filePath: upload + ".MP4" });
    await expect(render({ ...options, resolution: "8K" })).rejects.toThrow();
    const bundle = await render({ ...options, resolution: "1440p" });
    expect(bundle.checks[0]).toContain("2560 × 1440");
    expect(bundle.sidecars).toEqual(options);
    expect(bundle.version).toBe("v002");
    for (const ext of ["MP4", ...options.formats]) {
      expect(await fs.readFile(upload + "." + ext)).toEqual(
        await fs.readFile(path.join(folder, "exports/v002/video." + ext.toLowerCase())),
      );
    }
    expect(await fs.readFile(upload + ".txt", "utf8")).toBe("Demo & test\n");
    expect(await fs.readFile(upload + ".srt", "utf8")).toContain("00:00:00,033 --> 00:00:00,200");
    expect(await fs.readFile(upload + ".vtt", "utf8")).toContain("Demo &amp; test");
    expect(await shell.request(shell.event, "reports", { id })).toEqual([bundle, report]);
    shell.remote.mockClear();
    // The native picker already confirmed this MP4. No second prompt or changes
    // to unselected files, and the previous version remains available.
    project.clips[0].card = "Updated";
    shell.saveDialog.mockResolvedValueOnce({ filePath: upload + ".MP4" });
    const updated = await render();
    expect(updated.version).toBe("v003");
    expect(shell.remote).not.toHaveBeenCalled();
    expect(await fs.readFile(upload + ".MP4")).toEqual(
      await fs.readFile(path.join(folder, "exports/v003/video.mp4")),
    );
    expect(await fs.readFile(upload + ".MP4")).not.toEqual(bytes);
    expect(await fs.readFile(upload + ".txt", "utf8")).toBe("Demo & test\n");
    expect(await fs.readFile(path.join(folder, "exports/v001/video.mp4"))).toEqual(bytes);
  } finally {
    shell.remote.mockClear();
    await fs.rm(root, { recursive: true, force: true });
  }
}, 30_000);

it("checks the original footage and requires confirmation before upscaling", async () => {
  await import("./main.mjs");
  const root = await fs.mkdtemp(path.join(tmpdir(), "clawcut-upscale-"));
  const request = shell.request.bind(null, shell.event);
  try {
    const folder = path.join(root, "Demo");
    await fs.mkdir(folder);
    const source = path.join(root, "Take.mp4");
    execFileSync("ffmpeg", [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=s=1080x1920:r=30:d=0.2",
      source,
    ]);
    shell.dialog
      .mockResolvedValueOnce({ filePaths: [folder] })
      .mockResolvedValueOnce({ filePaths: [source] });
    const { id, project: empty } = await request("new");
    const [asset] = await request("import", { id });
    const project = addClip({ ...empty, portrait: true, assets: [asset] }, asset, "video");
    const render = (resolution) =>
      request("export", { id, project, options: { formats: [], source: "audio", resolution } });
    shell.remote.mockClear();
    shell.saveDialog.mockClear();
    shell.remote.mockResolvedValueOnce({ response: 0 });
    expect(await render("4K")).toBeNull();
    expect(shell.remote).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        message: expect.stringContaining("2160 × 3840"),
        detail: expect.stringContaining("Take.mp4 · 1080 × 1920"),
        buttons: ["Cancel", "Export anyway"],
        defaultId: 0,
      }),
    );
    expect(shell.saveDialog).not.toHaveBeenCalled();
    expect(await fs.readdir(path.join(folder, "exports"))).toEqual([]);
    shell.remote.mockResolvedValueOnce({ response: 1 });
    shell.saveDialog.mockResolvedValueOnce({ filePath: path.join(root, "large.mp4") });
    expect((await render("4K")).checks[0]).toContain("2160 × 3840");
    shell.saveDialog.mockResolvedValueOnce({ filePath: path.join(root, "native.mp4") });
    expect((await render("1080p")).checks[0]).toContain("1080 × 1920");
    expect(shell.remote).toHaveBeenCalledTimes(2);
  } finally {
    shell.remote.mockClear();
    await fs.rm(root, { recursive: true, force: true });
  }
}, 30_000);

it("reviews an animation as a separate asset and keeps the selected still intact", async () => {
  await import("./main.mjs");
  const animation = await import("./animation.mjs");
  const root = await fs.mkdtemp(path.join(tmpdir(), "clawcut-animation-"));
  const folder = path.join(root, "project");
  const request = shell.request.bind(null, shell.event);
  const render = vi.spyOn(animation, "makeAnimation");
  vi.stubEnv("CLAWCUT_OPENSHELL", process.execPath);
  try {
    await fs.mkdir(folder);
    const source = path.join(root, "original.png");
    const movie = path.join(root, "result.mp4");
    execFileSync("ffmpeg", [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=green:s=320x180",
      "-frames:v",
      "1",
      source,
    ]);
    execFileSync("ffmpeg", [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=s=1280x720:r=30:d=0.2",
      movie,
    ]);
    const bytes = await fs.readFile(movie);
    shell.dialog
      .mockResolvedValueOnce({ filePaths: [folder] })
      .mockResolvedValueOnce({ filePaths: [source] });
    const { id, project: empty } = await request("new");
    const [image] = await request("import", { id });
    const project = addClip({ ...empty, assets: [image] }, image, "video");
    const selected = project.clips[0].id;
    const before = structuredClone(project);
    const send = async (key, question, selected) =>
      request("ask", {
        id,
        project,
        question,
        at: 0,
        selected,
        request: key,
        model: "test",
        chatId: "legacy",
        prompt: context(
          project,
          question,
          0,
          selected,
          chatContext(project, await request("conversation", { id })),
        ),
      });
    const question = "Animate this image with a slow zoom";
    const ask = async (key) => {
      render.mockResolvedValueOnce({
        bytes,
        preview: {
          frames: 6,
          audio: false,
          width: 1280,
          height: 720,
          renderer: "Metal",
          codec: "libx264",
        },
      });
      shell.ask.mockResolvedValueOnce({
        animation: {
          mode: "camera",
          script: "def camera(t): return (t,0,0,0)",
          frames: 6,
          audio: false,
        },
      });
      return send(key, question, selected);
    };
    const add = (key, p = project) => request("addAnimation", { id, project: p, request: key });
    shell.ask.mockResolvedValueOnce({ answer: "What should the person say?", edits: [] });
    const clarification = await send("line", "Make this still talk.", selected);
    expect(clarification.animation).toBeUndefined();
    expect(render).not.toHaveBeenCalled();
    const speech = {
      mode: "pixels",
      frames: 60,
      script:
        "samples, poses = synthesize('Hello')\nframe = mouth_motion(source,poses)\ndef sound(seconds): return samples",
      audio: true,
    };
    shell.ask.mockResolvedValueOnce({ animation: speech });
    render.mockResolvedValueOnce({
      bytes,
      preview: {
        frames: 60,
        audio: true,
        width: 1280,
        height: 720,
        renderer: "OpenShell",
        codec: "libx264",
      },
    });
    const spoken = await send("spoken", "Say Hello.", undefined);
    expect(spoken.animation.source).toBe(image.id);
    expect(spoken.edits).toEqual([]);
    const history = await request("conversation", { id });
    expect(chatContext(project, history).animationContext).toMatchObject({
      source: image.id,
      brief: "Make this still talk. Say Hello.",
      mode: "pixels",
    });
    expect(await fs.readdir(path.join(folder, "media"))).toHaveLength(1);
    const draft = {
      name: "stinger",
      description: "Create a short intro",
      instructions: "Ask for a line and keep the camera fixed.",
    };
    const draftRequest = "Save that as a stinger skill.";
    shell.ask.mockResolvedValueOnce({ skillDraft: draft });
    const rendered = render.mock.calls.length;
    const proposed = await send("draft", draftRequest, undefined);
    expect(proposed.edits).toEqual([]);
    expect(render).toHaveBeenCalledTimes(rendered);
    expect((await request("conversation", { id })).at(-1).skillDraft).toEqual(draft);
    expect(await request("skills", { id })).toMatchObject([
      { name: "assemble-video", builtIn: true },
      { name: "clean-opening", builtIn: true },
      { name: "extract-audio", builtIn: true },
    ]);
    const saveDraft = (item) =>
      request("updateSkills", { id, change: { action: "saveDraft", draft: item } });
    await expect(saveDraft({ ...draft, instructions: "Changed" })).rejects.toThrow("Review");
    const [installed] = await saveDraft(draft);
    expect(installed).toMatchObject({
      ...draft,
      approved: true,
      automatic: false,
      manualOnly: true,
    });
    await expect(saveDraft(draft)).rejects.toThrow("already exists");
    await request("reviewOutcome", { id, request: "spoken", outcome: "dismissed" });
    const { animation: preview, edits } = await ask("first");
    expect(edits).toEqual([]);
    expect(preview.source).toBe(image.id);
    expect(await fs.readdir(path.join(folder, "media"))).toHaveLength(1);
    const url = "cut://" + id + "/animation/" + preview.token + ".mp4";
    const response = await shell.media(new Request(url, { headers: { Range: "bytes=0-19" } }));
    expect(response.status).toBe(206);
    expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes.subarray(0, 20));
    await request("reviewOutcome", { id, request: "first", outcome: "dismissed" });
    expect((await shell.media(new Request(url))).status).toBe(403);
    await expect(add("first")).rejects.toThrow("expired");
    await ask("second");
    await expect(add("second", { ...project, name: "stale" })).rejects.toThrow("changed");
    const asset = await add("second");
    await expect(add("second")).rejects.toThrow("expired");
    expect(asset.kind).toBe("video");
    expect(asset.id).not.toBe(image.id);
    expect(await fs.readFile(path.join(folder, asset.path))).toEqual(bytes);
    expect(await fs.readFile(path.join(folder, image.path))).toEqual(await fs.readFile(source));
    expect(project).toEqual(before);
  } finally {
    render.mockRestore();
    vi.unstubAllEnvs();
    await fs.rm(root, { recursive: true, force: true });
  }
}, 30_000);

it("keeps downloaded images in memory until a single approval in the original project", async () => {
  await import("./main.mjs");
  const folder = await fs.mkdtemp(path.join(tmpdir(), "clawcut-images-"));
  try {
    shell.dialog.mockResolvedValueOnce({ filePaths: [folder] });
    const { id, project } = await shell.request(shell.event, "new");
    const png = execFileSync("ffmpeg", [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=s=64x32",
      "-frames:v",
      "1",
      "-f",
      "image2pipe",
      "-vcodec",
      "png",
      "pipe:1",
    ]);
    const url = new URL("https://www.example.com/Photo.jpg?token=private");
    const question = "Import " + url.href;
    shell.web.mockReset().mockImplementation(async (_events, target, asset) => {
      expect(asset).toBe(true);
      expect(target.href).toBe(url.href);
      return { type: "image/png", data: png.toString("base64") };
    });
    const ask = async (request) => {
      return shell.request(shell.event, "ask", {
        id,
        request,
        project,
        question,
        chatId: "legacy",
        model: "test",
        at: 0,
        prompt: context(
          project,
          question,
          0,
          undefined,
          chatContext(project, await shell.request(shell.event, "conversation", { id })),
        ),
      });
    };
    const denied = expect(ask("denied")).rejects.toThrow("Network access denied");
    const prompt = await pendingNetwork(id);
    expect(prompt).toMatchObject({ method: "GET", url: url.href, pathPrefix: "/Photo.jpg" });
    const decision = { id, token: prompt.token, choice: "deny", wholeHost: false };
    await shell.request(shell.event, "decideNetworkGrant", decision);
    await denied;
    await expect(shell.request(shell.event, "decideNetworkGrant", decision)).rejects.toThrow(
      "expired",
    );
    expect(shell.web).not.toHaveBeenCalled();
    await shell.request(shell.event, "saveProjectSettings", {
      id,
      domains: [{ host: "example.com", includeSubdomains: true }],
    });
    const add = (request) => shell.request(shell.event, "addImage", { id, request });
    const first = await ask("first");
    expect(first.image).toMatchObject({ width: 64, height: 32 });
    expect(await fs.readdir(path.join(folder, "media"))).toEqual([]);
    await shell.request(shell.event, "reviewOutcome", {
      id,
      request: "first",
      outcome: "dismissed",
    });
    await expect(add("first")).rejects.toThrow("expired");
    await ask("second");
    await expect(add("first")).rejects.toThrow("expired");
    const asset = await add("second");
    expect(asset).toMatchObject({ name: "Photo.png", kind: "image", width: 64, height: 32 });
    expect(await fs.readFile(path.join(folder, asset.path))).toEqual(png);
    await expect(add("second")).rejects.toThrow("expired");
    expect(await fs.readdir(path.join(folder, "media"))).toHaveLength(1);
    await ask("third");
    await shell.request(shell.event, "saveProjectSettings", { id, domains: [] });
    await expect(add("third")).rejects.toThrow("expired");
  } finally {
    await fs.rm(folder, { recursive: true, force: true });
  }
});

it("routes duration requests to local review and rejects ambiguous remote providers", async () => {
  await import("./main.mjs");
  const ask = shell.ask.mockResolvedValue({ answer: "Which clip?", edits: [] });
  const folder = await fs.mkdtemp(path.join(tmpdir(), "clawcut-trim-"));
  try {
    shell.dialog.mockResolvedValueOnce({ filePaths: [folder] });
    const { id } = await shell.request(shell.event, "new");
    const request = (action, data) => shell.request(shell.event, action, { id, ...data });
    const project = sample();
    const question = "Cut the Dashboard.mov to 0.25 seconds from the beginning";
    const data = {
      chatId: "legacy",
      project,
      question,
      at: 0,
      model: "qwen3:14b",
      request: "one",
      prompt: context(project, question, 0),
    };
    await expect(request("ask", { ...data, at: 1 })).rejects.toThrow("Timeline context changed");
    const first = await request("ask", data);
    expect(first.edits).toEqual([{ op: "trim", id: "c0", offset: 0, frames: 8 }]);
    expect(project.clips[0].frames).toBe(360);
    expect(shell.send.mock.calls.map(([, job]) => job.phase)).toEqual(["running", "succeeded"]);
    expect(await request("conversation")).toMatchObject([
      { model: "Local trim", review: { outcome: "unapplied" } },
    ]);
    await request("reviewOutcome", { request: "one", outcome: "applied" });
    const current = apply(project, first.edits);
    const memory = chatContext(current, await request("conversation"));
    const correction = "I mean 0,75 seconds";
    const second = await request("ask", {
      ...data,
      request: "two",
      project: current,
      question: correction,
      prompt: context(current, correction, 0, undefined, memory),
    });
    expect(second.edits).toEqual([{ op: "trim", id: "c0", offset: 0, frames: 23 }]);
    expect(ask).not.toHaveBeenCalled();

    // A renderer cannot suppress history in an existing chat.
    await expect(request("ask", { ...data, conversation: false })).rejects.toThrow(
      "Timeline context changed",
    );
    data.chatId = crypto.randomUUID();
    await expect(request("ask", { ...data, remote: true })).rejects.toThrow("provider");
    await expect(request("ask", { ...data, remote: true, provider: "openai" })).rejects.toThrow(
      "API model",
    );
    expect(shell.remote).not.toHaveBeenCalled();
    expect(ask).not.toHaveBeenCalled();
    await expect(
      request("ask", { ...data, remote: true, provider: "chatgpt", model: "gpt-not-configured" }),
    ).rejects.toThrow("Connect ChatGPT");
    expect(ask).not.toHaveBeenCalled();
    await request("ask", {
      ...data,
      request: "three",
      project: current,
      question: correction,
      prompt: context(current, correction, 0),
    });
    expect(ask).toHaveBeenCalledOnce();
    await request("showLogs");
    const logs = await shell.request(shell.logs, "projectLogs", { id });
    const filePath = path.join(folder, "logs.json");
    shell.saveDialog.mockResolvedValueOnce({ filePath });
    await shell.request(shell.logs, "exportLogs", { id, denials: false, includeText: false });
    expect(JSON.parse(await fs.readFile(filePath, "utf8"))).toEqual(logs.entries);
    const last = await shell.request(shell.logs, "logDetail", {
      id,
      detailId: logs.entries[0].detailId,
    });
    expect(last).toEqual({ response: "Which clip?" });
    const [completed, started] = logs.entries;
    expect(completed.event).toBe("request.completed");
    expect(started.event).toBe("request.started");
    expect(started.requestId).toBeTruthy();
    expect(completed.requestId).toBe(started.requestId);
    expect(
      await shell.request(shell.logs, "logDetail", { id, detailId: started.detailId }),
    ).toEqual({ prompt: correction });
    expect(logs.entries[2].requestId).not.toBe(started.requestId);
    expect(JSON.stringify(logs)).not.toContain(correction);
    expect(JSON.stringify(logs)).not.toContain(question);
    expect(logs.entries).toContainEqual(
      expect.objectContaining({ event: "media.succeeded", durationMs: expect.any(Number) }),
    );
    const wait = Promise.withResolvers();
    ask.mockImplementationOnce(() => wait.promise);
    const pending = request("ask", {
      ...data,
      request: "four",
      chatId: crypto.randomUUID(),
      question: correction,
      prompt: context(project, correction, 0),
    });
    await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(2));
    await expect(request("agentStatus")).resolves.toEqual({
      request: "four",
      label: "Ollama · qwen3:14b",
    });
    const before = (await shell.request(shell.logs, "projectLogs", { id })).entries[0];
    expect(before.event).toBe("request.started");
    expect(await shell.request(shell.logs, "logDetail", { id, detailId: before.detailId })).toEqual(
      { prompt: correction },
    );
    wait.reject(Error("model failed"));
    await expect(pending).rejects.toThrow("model failed");
    await expect(request("agentStatus")).resolves.toBe("ready");
    const failed = (await shell.request(shell.logs, "projectLogs", { id })).entries[0];
    expect(failed).toMatchObject({ event: "request.failed", requestId: before.requestId });
    expect(failed.detailId).toBeUndefined();

    const history = await request("conversation");
    const clear = () => shell.request(shell.logs, "clearProjectLogs", { id });
    await expect(shell.request(shell.nativeLogs, "clearProjectLogs", { id })).rejects.toThrow();
    await expect(shell.request(shell.logs, "clearProjectLogs", { id: "stale" })).rejects.toThrow();
    shell.remote.mockResolvedValueOnce({ response: 0 }).mockResolvedValueOnce({ response: 1 });
    await expect(clear()).resolves.toBe(false);
    expect((await shell.request(shell.logs, "projectLogs", { id })).entries[0]).toEqual(failed);
    await expect(clear()).resolves.toBe(true);
    expect((await shell.request(shell.logs, "projectLogs", { id })).entries).toEqual([]);
    expect(
      await shell.request(shell.logs, "logDetail", { id, detailId: before.detailId }),
    ).toBeUndefined();
    expect(await request("conversation")).toEqual(history);
    expect(JSON.parse(await fs.readFile(filePath, "utf8"))).toContainEqual(completed);
    shell.remote.mockClear();
  } finally {
    ask.mockRestore();
    await fs.rm(folder, { recursive: true, force: true });
  }
});

it("creates demo media on first launch and reopens saved edits without a model", async () => {
  const { app } = await import("electron");
  await import("./main.mjs");
  const dir = await fs.mkdtemp(path.join(tmpdir(), "clawcut-first-run-"));
  const paths = vi.spyOn(app, "getPath").mockImplementation((name) => path.join(dir, name));
  try {
    shell.start.mockReturnValueOnce({
      status: () => "unavailable",
      setSkills: vi.fn(),
      close: async () => {},
    });
    const { id, project } = await shell.request(shell.event, "bootstrap");
    expect(await shell.request(shell.event, "agentStatus", { id })).toBe("unavailable");
    const root = path.join(dir, "documents", "Clawcut", "Clawcut demo");
    expect(project.assets).toHaveLength(6);
    for (const asset of project.assets) {
      expect((await fs.stat(path.join(root, asset.path))).size).toBeGreaterThan(0);
    }
    const edited = { ...project, notes: [] };
    await shell.request(shell.event, "save", { id, project: edited });
    const reopened = await shell.request(shell.event, "bootstrap");
    expect(reopened.project).toEqual(edited);
  } finally {
    paths.mockRestore();
    await fs.rm(dir, { recursive: true, force: true });
  }
}, 30_000);

it("decodes bounded scrub audio only from the active project's media", async () => {
  await import("./main.mjs");
  const dir = await fs.mkdtemp(path.join(tmpdir(), "clawcut-scrub-"));
  const request = shell.request.bind(null, shell.event);
  try {
    shell.dialog.mockResolvedValueOnce({ filePaths: [dir] });
    const { id } = await request("new");
    const file = path.join(dir, "media", "tone.wav");
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=duration=11", file]);
    const audio = { id, path: "media/tone.wav", block: 0 };
    const first = await request("scrubAudio", audio);
    expect(first).toHaveLength(240_000);
    expect(first.some((byte) => byte !== 0)).toBe(true);
    expect(await request("scrubAudio", { ...audio, block: 1 })).toHaveLength(24_000);
    for (const bad of [{ id: "other" }, { path: "../tone.wav" }, { block: -1 }, { block: 0.5 }]) {
      await expect(request("scrubAudio", { ...audio, ...bad })).rejects.toThrow();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

it("streams only managed global audio for the current session without importing it", async () => {
  const { app } = await import("electron");
  await import("./main.mjs");
  const dir = await fs.mkdtemp(path.join(tmpdir(), "clawcut-listen-"));
  const paths = vi.spyOn(app, "getPath").mockImplementation((name) => path.join(dir, name));
  const request = shell.request.bind(null, shell.event);
  try {
    const file = path.join(dir, "tone.wav");
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=duration=1", file]);
    const first = path.join(dir, "First");
    const second = path.join(dir, "Second");
    await fs.mkdir(first);
    await fs.mkdir(second);
    shell.dialog
      .mockResolvedValueOnce({ filePaths: [first] })
      .mockResolvedValueOnce({ filePaths: [file] })
      .mockResolvedValueOnce({ filePaths: [second] });
    const { id } = await request("new");
    const [asset] = await request("import", { id });
    const global = await request("promoteAsset", { id, asset });
    const next = await request("new");
    const url = `cut://${next.id}/global/media/${global.id}`;
    const read = (src) => shell.media(new Request(src, { headers: { Range: "bytes=0-15" } }));
    expect((await read(url.replace(next.id, id))).status).toBe(403);
    const response = await read(url);
    expect(response.status).toBe(206);
    expect(response.headers.get("Content-Type")).toBe("audio/wav");
    expect(Buffer.from(await response.arrayBuffer())).toEqual(
      (await fs.readFile(file)).subarray(0, 16),
    );
    const proxy = await read(url.replace("/media/", "/proxy/"));
    expect(proxy.status).toBe(206);
    await proxy.arrayBuffer();
    expect(await fs.readdir(path.join(second, "media"))).toEqual([]);
    const library = (await request("settings")).globalAssetsDirectory;
    const media = path.join(library, global.path);
    await fs.unlink(media);
    await fs.symlink(file, media);
    expect((await read(url)).ok).toBe(false);
    await fs.unlink(path.join(library, global.id + ".json"));
    expect((await read(url)).ok).toBe(false);
  } finally {
    paths.mockRestore();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

it("keeps independent global assets across projects and restricts access to managed files", async () => {
  const { app } = await import("electron");
  await import("./main.mjs");
  const dir = await fs.mkdtemp(path.join(tmpdir(), "clawcut-globals-"));
  const paths = vi.spyOn(app, "getPath").mockImplementation((name) => path.join(dir, name));
  const request = shell.request.bind(null, shell.event);
  try {
    const first = path.join(dir, "First");
    const second = path.join(dir, "Second");
    const file = path.join(dir, "Image.PNG");
    await fs.mkdir(first);
    await fs.mkdir(second);
    execFileSync("ffmpeg", [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=teal:s=80x60",
      "-frames:v",
      "1",
      file,
    ]);
    shell.dialog
      .mockResolvedValueOnce({ filePaths: [first] })
      .mockResolvedValueOnce({ filePaths: [file] })
      .mockResolvedValueOnce({ filePaths: [second] });
    const { id } = await request("new");
    const [source] = await request("import", { id });
    const asset = { ...source, name: "Logo", originalName: source.name };
    expect(await request("globalAssets", { id })).toEqual([]);
    await expect(
      request("promoteAsset", { id, asset: { ...asset, path: "../Image.PNG" } }),
    ).rejects.toThrow();
    await fs.symlink(file, path.join(first, "media/link.png"));
    await expect(
      request("promoteAsset", { id, asset: { ...asset, id: "link", path: "media/link.png" } }),
    ).rejects.toThrow("Unsafe project path");
    const global = await request("promoteAsset", { id, asset });
    expect(global.id).not.toBe(asset.id);
    expect(global).toMatchObject({
      kind: "image",
      name: "Logo",
      originalName: "Image.PNG",
      width: 80,
      height: 60,
    });
    expect(await fs.readFile(path.join(first, source.path))).toEqual(await fs.readFile(file));
    const next = await request("new");
    await fs.rename(first, first + "-offline");
    expect(next.project.assets).toEqual([]);
    await expect(request("globalAssets", { id })).rejects.toThrow();
    expect(await request("globalAssets", { id: next.id })).toEqual([global]);
    const target = { id: next.id, assetId: global.id };
    const library = path.join(dir, "documents", "Clawcut", "global-assets");
    expect((await request("settings")).globalAssetsDirectory).toBe(library);
    const other = path.join(dir, "shared");
    await fs.mkdir(other);
    shell.dialog
      .mockResolvedValueOnce({ filePaths: [second] })
      .mockResolvedValueOnce({ filePaths: [other] })
      .mockResolvedValueOnce({ canceled: true })
      .mockResolvedValueOnce({ filePaths: [library] });
    await expect(request("chooseGlobalAssetsDirectory")).rejects.toThrow("empty folder");
    expect(await request("chooseGlobalAssetsDirectory")).toBe(await fs.realpath(other));
    expect(await request("globalAssets", { id: next.id })).toEqual([]);
    expect((await request("projectSettings", { id: next.id })).globalAssetsDirectory).toBe(
      await fs.realpath(other),
    );
    expect(await request("chooseGlobalAssetsDirectory")).toBe(await fs.realpath(other));
    await request("chooseGlobalAssetsDirectory");
    expect(await request("globalAssets", { id: next.id })).toEqual([global]);
    const audio = await shell.media(new Request(`cut://${next.id}/global/media/${global.id}`));
    expect(audio.ok).toBe(false);
    const thumb = path.join(library, ".clawcut", global.id + ".jpg");
    await shell.media({ url: "cut://" + next.id + "/global/" + global.id + ".jpg" });
    expect(shell.fetch).toHaveBeenLastCalledWith(
      expect.stringContaining(global.id + ".jpg"),
      expect.anything(),
    );
    expect((await fs.stat(thumb)).size).toBeGreaterThan(0);
    await expect(request("renameGlobalAsset", { ...target, name: "  " })).rejects.toThrow();
    await request("renameGlobalAsset", { ...target, name: "Brand mark" });
    await expect(
      request("deleteGlobalAsset", { ...target, assetId: "../Image.PNG" }),
    ).rejects.toThrow();
    const question = "Import the brand mark from Global assets";
    shell.ask
      .mockResolvedValueOnce({ agentCall: { tool: "media__list_global_assets", arguments: {} } })
      .mockResolvedValueOnce({
        agentCall: { tool: "media__propose_global_import", arguments: { assetId: global.id } },
      });
    const proposal = await request("ask", {
      id: next.id,
      project: next.project,
      question,
      chatId: "legacy",
      request: "copyglobal",
      model: "test",
      at: 0,
      prompt: context(next.project, question, 0),
    });
    expect(proposal.globalAsset).toEqual({
      id: global.id,
      name: "Brand mark",
      kind: "image",
      frames: global.frames,
    });
    const step = shell.ask.mock.calls.at(-1)[0];
    expect(step).toContain("Brand mark");
    expect(step).not.toContain(library);
    expect(step).not.toContain(source.name);
    expect(await fs.readdir(path.join(second, "media"))).toEqual([]);
    expect((await request("conversation", { id: next.id })).at(-1).review.outcome).toBe(
      "unapplied",
    );
    const copy = await request("importGlobalAsset", target);
    expect(copy).toMatchObject({ name: "Brand mark", originalName: "Image.PNG", kind: "image" });
    expect(copy.id).not.toBe(global.id);
    await request("save", { id: next.id, project: { ...next.project, assets: [copy] } });
    await request("deleteGlobalAsset", target);
    expect(await request("globalAssets", { id: next.id })).toEqual([]);
    await expect(fs.stat(path.join(library, global.path))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(fs.stat(thumb)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await fs.readFile(path.join(second, copy.path))).toEqual(await fs.readFile(file));
    expect((await request("reload", { id: next.id })).assets).toEqual([copy]);
    expect((await fs.stat(path.join(second, ".clawcut", copy.id + ".jpg"))).size).toBeGreaterThan(
      0,
    );
  } finally {
    paths.mockRestore();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

it("resumes the last successful project and falls back to the demo while it is unavailable", async () => {
  const { app } = await import("electron");
  await import("./main.mjs");
  const dir = await fs.mkdtemp(path.join(tmpdir(), "clawcut-resume-"));
  const paths = vi.spyOn(app, "getPath").mockImplementation((name) => path.join(dir, name));
  const request = shell.request.bind(null, shell.event);
  try {
    const folder = path.join(dir, "First");
    await fs.mkdir(folder);
    shell.dialog.mockResolvedValueOnce({ filePaths: [folder] });
    const first = await request("new");
    const edited = { ...first.project, portrait: true };
    await request("save", { id: first.id, project: edited });
    expect((await request("bootstrap")).project).toEqual(edited);

    const second = path.join(dir, "Second");
    const demo = path.join(dir, "documents", "Clawcut", "Clawcut demo");
    for (const root of [second, demo]) {
      await fs.mkdir(root, { recursive: true });
      await fs.writeFile(
        path.join(root, "project.json"),
        JSON.stringify({ ...edited, name: path.basename(root) }),
      );
    }
    shell.dialog.mockResolvedValueOnce({ filePaths: [second] });
    const opened = await request("open");
    await request("setAutosave", { enabled: false });
    shell.dialog.mockResolvedValueOnce({ filePaths: [dir] });
    await expect(request("open")).rejects.toThrow();
    const resumed = await request("bootstrap");
    expect(resumed.id).not.toBe(opened.id);
    expect(resumed.project.name).toBe("Second");
    expect(shell.start).toHaveBeenLastCalledWith(
      await fs.realpath(second),
      expect.anything(),
      [],
      expect.any(Function),
    );

    await fs.rename(second, second + "-offline");
    expect((await request("bootstrap")).project.name).toBe("Clawcut demo");
    await fs.symlink(folder, second, "dir");
    expect((await request("bootstrap")).project.name).toBe("Clawcut demo");
    await fs.unlink(second);
    await fs.rename(second + "-offline", second);
    expect((await request("bootstrap")).project.name).toBe("Second");
    await fs.writeFile(path.join(second, "project.json"), "invalid");
    expect((await request("bootstrap")).project.name).toBe("Clawcut demo");
    expect(await fs.readFile(path.join(second, "project.json"), "utf8")).toBe("invalid");
  } finally {
    paths.mockRestore();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

it("limits dev IPC to the active Vite page and asks before a restart discards edits", async () => {
  vi.resetModules();
  const { app, dialog } = await import("electron");
  app.dock.setIcon.mockClear();
  dialog.showErrorBox.mockClear();
  const folder = await fs.mkdtemp(path.join(tmpdir(), "clawcut-dev-"));
  const listeners = new Set(process.listeners("message"));
  app.isPackaged = false;
  vi.stubEnv("CLAWCUT_DEV_PORT", "5188");
  try {
    await import("./main.mjs");
    expect(dialog.showErrorBox.mock.calls).toEqual([]);
    expect(app.dock.setIcon.mock.calls).toEqual(
      process.platform === "darwin" ? [[path.join(import.meta.dirname, "icons", "icon.png")]] : [],
    );
    const frame = shell.event.senderFrame;
    expect(frame.url).toBe("http://127.0.0.1:5188/");
    frame.url = "http://127.0.0.1:5189/";
    await expect(shell.request(shell.event, "new")).rejects.toThrow("Invalid sender");
    frame.url = "http://127.0.0.1:5188/#/";
    shell.dialog.mockResolvedValueOnce({ filePaths: [folder] });
    const { id } = await shell.request(shell.event, "new");
    await shell.request(shell.event, "dirty", { id, value: true });
    const restart = process.listeners("message").find((fn) => !listeners.has(fn));
    shell.confirm.mockReturnValueOnce(0).mockReturnValueOnce(1);
    const agent = shell.start.mock.results.at(-1).value;
    restart("restart");
    expect(shell.exit).not.toHaveBeenCalled();
    expect(agent.close).not.toHaveBeenCalled();
    restart("restart");
    expect(agent.close).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(shell.exit).toHaveBeenCalledWith(75));
  } finally {
    for (const fn of process.listeners("message")) {
      if (!listeners.has(fn)) {
        process.off("message", fn);
      }
    }
    app.isPackaged = true;
    vi.unstubAllEnvs();
    await fs.rm(folder, { recursive: true, force: true });
  }
});

it("asks before quitting during an export, then stops it and removes the unfinished video", async () => {
  vi.resetModules();
  const { app, BrowserWindow } = await import("electron");
  app.on.mockClear();
  shell.exit.mockClear();
  const windows = vi.spyOn(BrowserWindow.prototype, "loadURL");
  const quit = () =>
    app.on.mock.calls.find(([name]) => name === "will-quit")[1]({ preventDefault: vi.fn() });
  const dir = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), "clawcut-quit-")));
  try {
    await import("./main.mjs");
    const win = await vi.waitFor(() => {
      expect(windows).toHaveBeenCalled();
      return windows.mock.contexts[0];
    });
    const folder = path.join(dir, "Demo");
    const target = path.join(dir, "Out.mp4");
    await fs.mkdir(folder);
    shell.dialog.mockResolvedValueOnce({ filePaths: [folder] });
    const { id, project } = await shell.request(shell.event, "new");
    // Long enough that the render cannot finish before it is cancelled.
    project.clips = Array.from({ length: 4 }, (_, i) => ({
      id: "card" + i,
      track: "video",
      card: "Hello",
      frames: 900,
      start: 0,
      offset: 0,
      layout: "fit",
      fade: false,
      muted: false,
    }));
    shell.saveDialog.mockResolvedValueOnce({ filePath: target });
    const options = { resolution: "4K", formats: [], source: "markers" };
    const result = shell.request(shell.event, "export", { id, project, options }).then(
      () => "finished",
      () => "stopped",
    );
    const scratch = path.join(folder, ".clawcut/tmp");
    // The card is drawn just before FFmpeg starts.
    const rendering = async () =>
      (await fs.readdir(scratch, { recursive: true })).some((name) => name.endsWith("card3.png"));
    await vi.waitFor(async () => expect(await rendering()).toBe(true), { timeout: 15_000 });

    const close = win.on.mock.calls.find(([name]) => name === "close")[1];
    const event = { preventDefault: vi.fn() };
    shell.confirm.mockReturnValueOnce(0).mockReturnValueOnce(1);
    close(event);
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(shell.confirm).toHaveBeenLastCalledWith(
      win,
      expect.objectContaining({ message: "Cancel the export and quit?", defaultId: 0 }),
    );
    expect(await rendering()).toBe(true);
    close(event);
    expect(event.preventDefault).toHaveBeenCalledOnce();

    quit();
    await vi.waitFor(() => expect(shell.exit).toHaveBeenCalledWith(0), { timeout: 10_000 });
    // Cleanup must be complete by the time the app exits.
    expect(await fs.readdir(scratch)).toEqual([]);
    expect(await fs.readdir(path.join(folder, "exports"))).toEqual([]);
    expect(await result).toBe("stopped");
    await expect(fs.access(target)).rejects.toThrow();
  } finally {
    windows.mockRestore();
    // Never leave a render behind when an assertion above fails.
    quit();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 10 });
  }
}, 40_000);

it("rejects replayed relative trims and mixed edits across local and remote follow-ups", async () => {
  await import("./main.mjs");
  const folder = await fs.mkdtemp(path.join(tmpdir(), "clawcut-follow-up-"));
  try {
    shell.dialog.mockResolvedValueOnce({ filePaths: [folder] });
    const { id } = await shell.request(shell.event, "new");
    const request = (action, data) => shell.request(shell.event, action, { id, ...data });
    const project = sample();
    const ask = async (question, remote = false) => {
      const history = await request("conversation");
      return request("ask", {
        question,
        remote,
        provider: remote ? "openai" : undefined,
        project,
        model: remote ? "gpt-4.1-mini" : "test",
        selected: "c0",
        chatId: "legacy",
        at: 0,
        request: "turn" + history.length,
        prompt: context(project, question, 0, "c0", chatContext(project, history)),
      });
    };
    const first = await ask("Cut five seconds from the beginning.");
    await request("reviewOutcome", { request: "turn0", outcome: "applied" });
    project.clips = apply(project, first.edits).clips;
    const replay = { op: "trim", id: "c0", offset: 300, frames: 60 };
    const mute = { op: "mute", id: "c0", muted: true };
    shell.ask.mockResolvedValueOnce({ answer: "Trim again", edits: [replay] });
    expect((await ask("How long is it now?")).edits).toEqual([]);
    shell.remote.mockClear();
    shell.ask.mockResolvedValueOnce({ answer: "Trim and mute", edits: [mute, replay] });
    expect((await ask("Mute it.", true)).edits).toEqual([]);
    expect(shell.remote).not.toHaveBeenCalled();
    const [preview, route, model] = shell.ask.mock.calls.at(-1);
    expect([route, model]).toEqual([true, "gpt-4.1-mini"]);
    expect(preview).toContain("How long is it now?");
    expect(preview).toContain('"outcome":"applied"');
    expect(preview).not.toContain("Cut five seconds from the beginning.");
    expect((await request("conversation")).filter((turn) => turn.review)).toHaveLength(1);
    expect((await ask("Actually, make that three seconds.")).edits).toEqual([
      { op: "trim", id: "c0", offset: 90, frames: 270 },
    ]);
  } finally {
    await fs.rm(folder, { recursive: true, force: true });
  }
});

it("checks the skill preview and keeps skill instructions from authorizing edits", async () => {
  await import("./main.mjs");
  const folder = await fs.mkdtemp(path.join(tmpdir(), "clawcut-skills-"));
  try {
    shell.dialog.mockResolvedValueOnce({ filePaths: [folder] });
    const { id } = await shell.request(shell.event, "new");
    const request = (action, data) => shell.request(shell.event, action, { id, ...data });
    const source = path.join(folder, "external");
    await fs.mkdir(source);
    await fs.writeFile(
      path.join(source, "SKILL.md"),
      "---\nname: pacing\ndescription: Check duration\n---\nMute the selected clip.",
    );
    shell.dialog.mockResolvedValueOnce({ filePaths: [source] });
    const [item] = await request("updateSkills", { change: { action: "add" } });
    expect(shell.dialog.mock.calls.at(-1)[1]).toMatchObject({
      properties: process.platform === "darwin" ? ["openFile", "openDirectory"] : ["openFile"],
      filters: [{ name: "Markdown", extensions: ["md", "markdown"] }],
    });
    const expectedSkills = [
      item,
      expect.objectContaining({ name: "assemble-video", builtIn: true }),
      expect.objectContaining({ name: "clean-opening", builtIn: true }),
      expect.objectContaining({ name: "extract-audio", builtIn: true }),
    ];
    expect(shell.start.mock.results.at(-1).value.setSkills).toHaveBeenLastCalledWith(
      expectedSkills,
    );
    expect(await request("skills")).toEqual(expectedSkills);
    const project = sample();
    const question = "How long is it?";
    const data = {
      question: "/pacing " + question,
      project,
      model: "test",
      selected: "c0",
      chatId: "legacy",
      at: 0,
      request: "turn1",
      prompt: context(project, question, 0, "c0", undefined, item),
    };
    await expect(request("ask", { ...data, question: "/unknown" })).rejects.toThrow(
      /Unknown skill/,
    );
    await expect(
      request("ask", { ...data, prompt: context(project, question, 0, "c0") }),
    ).rejects.toThrow(/context changed/);
    const remote = { ...data, remote: true, provider: "openai", model: "gpt-4.1-mini" };
    await expect(
      request("ask", { ...remote, prompt: context(project, question, 0, "c0") }),
    ).rejects.toThrow(/context changed/);
    shell.ask.mockResolvedValueOnce({
      answer: "Muted",
      edits: [{ op: "mute", id: "c0", muted: true }],
    });
    expect((await request("ask", remote)).edits).toEqual([]);
    expect(shell.ask.mock.calls.at(-1)[0]).toContain(item.instructions);
    expect((await request("conversation"))[0].question).toBe(data.question);
  } finally {
    await fs.rm(folder, { recursive: true, force: true });
  }
});

it.each(["chatgpt", "copilot"])(
  "sends only matching timeline text to the chosen %s plan model without a dialog",
  async (provider) => {
    const plan = subscriptions[provider];
    await import("./main.mjs");
    const folder = await fs.mkdtemp(path.join(tmpdir(), "clawcut-chatgpt-"));
    try {
      shell.dialog.mockResolvedValueOnce({ filePaths: [folder] });
      const { id } = await shell.request(shell.event, "new");
      const project = sample();
      const question = "Summarize this cut";
      const prompt = context(project, question, 0);
      const model = "gpt-5.5";
      const data = {
        id,
        request: "plan",
        chatId: "legacy",
        at: 0,
        project,
        question,
        prompt,
        model,
        provider,
        remote: true,
      };

      shell.ask.mockClear().mockResolvedValueOnce({ answer: "A demo", edits: [] });
      shell.remote.mockClear();
      await expect(shell.request(shell.event, "ask", { ...data, at: 1 })).rejects.toThrow(
        "context changed",
      );
      await expect(shell.request(shell.event, "ask", { ...data, remote: false })).rejects.toThrow(
        "provider",
      );
      expect(shell.ask).not.toHaveBeenCalled();
      await expect(shell.request(shell.event, "ask", data)).rejects.toThrow("Connect " + plan.name);
      expect(shell.ask).not.toHaveBeenCalled();
      plan.models.mockResolvedValueOnce([model]);
      await shell.request(shell.event, "ask", data);
      expect(shell.remote).not.toHaveBeenCalled();
      expect(shell.ask).toHaveBeenCalledExactlyOnceWith(prompt, provider, model, expect.anything());
      expect((await shell.request(shell.event, "conversation", { id })).at(-1).model).toBe(
        plan.name + " · " + model,
      );
    } finally {
      await fs.rm(folder, { recursive: true, force: true });
    }
  },
);

it("answers direct transcript searches locally even after an earlier incorrect answer", async () => {
  await import("./main.mjs");
  const folder = await fs.mkdtemp(path.join(tmpdir(), "clawcut-find-"));
  try {
    shell.dialog.mockResolvedValueOnce({ filePaths: [folder] });
    const { id } = await shell.request(shell.event, "new");
    const project = sample();
    const revision = crypto.randomUUID();
    const request = (action, data) => shell.request(shell.event, action, { id, ...data });
    await request("transcriptControl", { event: { type: "SYNC", project, revision, busy: true } });
    const phrase = "Transcript: release checklist";
    const ask = async (version, remote = false, question = phrase) => {
      const history = await request("conversation");
      return request("ask", {
        project,
        question,
        revision: version,
        at: 0,
        chatId: "legacy",
        request: "find" + history.length,
        remote,
        provider: remote ? "chatgpt" : undefined,
        model: remote ? "gpt-5.5" : "test",
        prompt: context(project, question, 0, undefined, chatContext(project, history, question)),
      });
    };
    const prior = [
      {
        chatId: "legacy",
        model: "test",
        question: phrase,
        answer: "The transcript is unavailable.",
      },
    ];
    await fs.writeFile(path.join(folder, ".clawcut", "conversation.json"), JSON.stringify(prior));
    shell.ask.mockClear();
    const set = (recipient, allow) =>
      request("setTranscriptAccess", { scope: "project", recipient, allow });
    await set("local", false);
    expect((await ask(revision)).answer).toContain("Local Ollama agent → Allow");
    await set("local", true);
    expect((await ask(revision)).answer).toContain("processed audio");
    expect((await ask(crypto.randomUUID())).answer).toContain("isn't ready");
    await set("chatgpt", true);
    for (const invalid of ["Transcript:", "Transcript: " + "x".repeat(121)]) {
      await expect(ask(revision, true, invalid)).rejects.toThrow("1 to 120 characters");
    }
    expect((await ask(revision, true)).answer).toContain("processed audio");
    expect((await request("conversation")).at(-1)).toMatchObject({
      model: "Local transcript",
      usedTranscript: true,
    });
    expect(shell.ask).not.toHaveBeenCalled();
  } finally {
    await fs.rm(folder, { recursive: true, force: true });
  }
});

it.each([
  ["planner", "complete"],
  ["literal", "complete"],
  ["planner", "revoke"],
  ["literal", "revoke"],
  ["planner", "stop"],
  ["literal", "stop"],
  ["planner", "edit"],
])("seeks only after committing the speech reply (%s, %s)", async (route, action) => {
  const literal = route === "literal";
  const recipient = literal ? "chatgpt" : "local";
  const write = fs.writeFile;
  const writes = vi.spyOn(fs, "writeFile");
  const transcription = await import("./transcription.mjs");
  const start = transcription.startTranscription;
  const cached = vi.spyOn(transcription, "startTranscription").mockImplementation((input, notify) =>
    start(
      {
        ...input,
        store: {
          load: async () => [
            [
              0,
              [
                { text: " Product launch", start: 500, end: 1200 },
                { text: " Product launch", start: 8200, end: 9100 },
              ],
            ],
          ],
        },
      },
      notify,
    ),
  );
  const folder = await fs.mkdtemp(path.join(tmpdir(), "clawcut-spoken-"));
  try {
    await import("./main.mjs");
    shell.dialog.mockResolvedValueOnce({ filePaths: [folder] });
    const { id } = await shell.request(shell.event, "new");
    const request = (action, data) => shell.request(shell.event, action, { id, ...data });
    const project = sample();
    await fs.writeFile(path.join(folder, project.assets[4].path), "synthetic");
    const revision = crypto.randomUUID();
    await request("setTranscriptAccess", { scope: "project", recipient, allow: true });
    await request("transcriptControl", {
      event: { type: "SYNC", project, revision, busy: false },
    });
    await vi.waitFor(
      () =>
        expect(
          shell.send.mock.calls.some(
            ([name, data]) =>
              name === "transcript-update" && data.id === id && data.status.status === "complete",
          ),
        ).toBe(true),
      { timeout: 5000 },
    );
    shell.ask.mockClear();
    if (!literal) {
      shell.ask.mockResolvedValueOnce({
        agentCall: {
          tool: "media__seek_to_speech",
          arguments: { search: "product launch", occurrence: "last" },
        },
      });
    }
    const question = literal
      ? "Transcript: product launch"
      : "Can you take me back to the final mention of product launch?";
    const answer = literal ? "Found at 00:00:00:15." : "Found at 00:00:08:06.";
    let staged;
    writes.mockImplementation(async (file, data, options) => {
      await write(file, data, options);
      if (typeof data === "string" && data.includes(answer)) {
        staged = file;
        if (action === "revoke") {
          await request("setTranscriptAccess", { scope: "project", recipient, allow: false });
        } else if (action === "stop") {
          await request("cancelAsk", { request: "seek" });
        } else if (action === "edit") {
          await request("transcriptControl", {
            event: { type: "SYNC", project, revision: crypto.randomUUID(), busy: true },
          });
        }
      }
    });
    const result = await request("ask", {
      question,
      project,
      revision,
      at: 0,
      model: literal ? "gpt-5.5" : "test",
      remote: literal,
      provider: literal ? recipient : undefined,
      chatId: "legacy",
      request: "seek",
      prompt: context(project, question, 0),
    });
    expect(shell.ask).toHaveBeenCalledTimes(literal ? 0 : 1);
    expect(staged).toBeDefined();
    if (action === "complete") {
      expect(result).toEqual({ speechFrame: literal ? 15 : 246, answer, edits: [] });
      const history = await request("conversation");
      expect(history.at(-1)).toMatchObject({ answer, usedTranscript: true });
      expect(history.at(-1).review).toBeUndefined();
    } else {
      expect(result).toEqual({ cancelled: true });
      expect(await request("conversation")).toEqual([]);
    }
    await expect(fs.stat(staged)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    writes.mockRestore();
    cached.mockRestore();
    await fs.rm(folder, { recursive: true, force: true });
  }
});

it("routes transcript requests by the selected provider and omits the reply on later turns", async () => {
  await import("./main.mjs");
  const folder = await fs.mkdtemp(path.join(tmpdir(), "clawcut-speech-routing-"));
  try {
    shell.dialog.mockResolvedValueOnce({ filePaths: [folder] });
    const { id, project } = await shell.request(shell.event, "new");
    const request = (action, data) => shell.request(shell.event, action, { id, ...data });
    const revision = crypto.randomUUID();
    await request("transcriptControl", { event: { type: "SYNC", project, revision, busy: false } });
    const question = "Which recording discusses deployment?";
    const ask = async (provider, model, answer) => {
      const history = await request("conversation");
      if (subscriptions[provider]) {
        subscriptions[provider].models.mockResolvedValueOnce([model]);
      }
      shell.ask.mockResolvedValueOnce({
        agentCall: { tool: "media__get_transcript", arguments: { search: "deployment" } },
      });
      if (answer) {
        shell.ask.mockResolvedValueOnce({ answer, edits: [] });
      }
      return request("ask", {
        question,
        project,
        revision,
        provider,
        model,
        remote: !!provider,
        chatId: "legacy",
        at: 0,
        request: "speech" + history.length,
        prompt: context(project, question, 0, undefined, chatContext(project, history, question)),
      });
    };
    for (const recipient of ["local", "shared", "chatgpt", "openai"]) {
      await request("setTranscriptAccess", {
        scope: "project",
        recipient,
        allow: recipient !== "openai",
      });
    }
    expect((await ask("copilot", "claude-sonnet-5")).answer).toContain("GitHub Copilot → Allow");
    expect((await ask("openai", "gpt-4.1-mini")).answer).toContain("OpenAI API → Allow");
    for (const [provider, model] of [
      [undefined, "test"],
      ["chatgpt", "gpt-5.5"],
      ["openai", "gpt-4.1-mini"],
      ["copilot", "claude-sonnet-5"],
    ]) {
      if (provider === "openai" || provider === "copilot") {
        await request("setTranscriptAccess", {
          scope: "project",
          recipient: provider,
          allow: true,
        });
      }
      const answer = "Speech-derived reply";
      expect((await ask(provider, model, answer)).answer).toBe(answer);
      const step = shell.ask.mock.calls.at(-1)[0];
      expect(step).not.toContain(answer);
      expect(JSON.parse(step).observations[0].result).toMatchObject({
        revision,
        scope: "timeline",
        phrases: [],
      });
      expect((await request("conversation")).at(-1).usedTranscript).toBe(true);
    }
  } finally {
    await fs.rm(folder, { recursive: true, force: true });
  }
});

it.each(["revoke access", "cancel request"])(
  "discards the staged transcript reply when interrupted during history write (%s)",
  async (action) => {
    const { app } = await import("electron");
    await import("./main.mjs");
    const dir = await fs.mkdtemp(path.join(tmpdir(), "clawcut-speech-cancel-"));
    const paths = vi.spyOn(app, "getPath").mockImplementation((name) => path.join(dir, name));
    const folder = path.join(dir, "project");
    const write = fs.writeFile;
    const writes = vi.spyOn(fs, "writeFile");
    try {
      await fs.mkdir(folder);
      shell.dialog.mockResolvedValueOnce({ filePaths: [folder] });
      const { id, project } = await shell.request(shell.event, "new");
      const request = (name, data) => shell.request(shell.event, name, { id, ...data });
      const revision = crypto.randomUUID();
      await request("transcriptControl", {
        event: { type: "SYNC", project, revision, busy: false },
      });
      const history = path.join(folder, ".clawcut");
      const files = () =>
        fs.readdir(history).then((names) => names.filter((name) => name.endsWith(".json")).sort());
      const before = await files();
      const answer = "Staged speech reply";
      const question = "Which recording discusses deployment?";
      shell.ask
        .mockResolvedValueOnce({
          agentCall: { tool: "media__get_transcript", arguments: { search: "deployment" } },
        })
        .mockResolvedValueOnce({ answer, edits: [] });
      writes.mockImplementation(async (file, data, options) => {
        await write(file, data, options);
        if (
          typeof data === "string" &&
          data.includes(answer) &&
          data.includes('"usedTranscript"')
        ) {
          if (action === "revoke access") {
            await request("setTranscriptAccess", {
              scope: "project",
              recipient: "local",
              allow: false,
            });
          } else {
            await request("cancelAsk", { request: "staged" });
          }
        }
      });
      const result = await request("ask", {
        question,
        project,
        revision,
        model: "test",
        remote: false,
        chatId: "legacy",
        at: 0,
        request: "staged",
        prompt: context(project, question, 0),
      });
      expect(result).toEqual({ cancelled: true });
      expect(await request("conversation")).toEqual([]);
      expect(await files()).toEqual(before);
    } finally {
      writes.mockRestore();
      paths.mockRestore();
      await fs.rm(dir, { recursive: true, force: true });
    }
  },
);

it("preserves the saved permissions if a change adds an undeclared field", async () => {
  const { app } = await import("electron");
  const access = await import("./transcript-access.mjs");
  await import("./main.mjs");
  const dir = await fs.mkdtemp(path.join(tmpdir(), "speech-permissions-"));
  const paths = vi.spyOn(app, "getPath").mockImplementation((name) => path.join(dir, name));
  const change = vi.spyOn(access, "changeAccess");
  const request = shell.request.bind(null, shell.event);
  const file = path.join(dir, "userData", "settings.json");
  const setLocal = (allow) =>
    request("setTranscriptAccess", { scope: "global", recipient: "local", allow });
  try {
    await setLocal(false);
    const before = await fs.readFile(file, "utf8");
    const saved = JSON.parse(before).transcriptPermissions;
    change.mockReturnValueOnce({
      ...saved,
      defaults: { ...saved.defaults, local: true, extra: true },
    });
    await expect(setLocal(true)).rejects.toThrow(/extra/);
    expect(await fs.readFile(file, "utf8")).toBe(before);
    expect((await request("transcriptAccess", {})).defaults.local).toBe(false);
  } finally {
    change.mockRestore();
    paths.mockRestore();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

it("stores render limits on this device, isolates copies and removes project overrides", async () => {
  const { app } = await import("electron");
  await import("./main.mjs");
  const dir = await fs.mkdtemp(path.join(tmpdir(), "render-settings-"));
  const paths = vi.spyOn(app, "getPath").mockImplementation((name) => path.join(dir, name));
  const request = shell.request.bind(null, shell.event);
  const original = path.join(dir, "original");
  const copy = path.join(dir, "copy");
  const open = async (folder, action = "open") => {
    shell.dialog.mockResolvedValueOnce({ filePaths: [folder] });
    return (await request(action)).id;
  };
  const read = (id) => request("renderLimits", { id });
  const save = (id, limits) => request("setRenderLimits", { id, limits });
  const limits = { fileMiB: 384, memoryMiB: 4096 };
  try {
    await fs.mkdir(original);
    const id = await open(original, "new");
    const initial = await read(id);
    expect(initial.limits).toEqual({ fileMiB: 64, memoryMiB: 2048 });
    const before = await fs.readFile(path.join(original, "project.json"), "utf8");
    for (const invalid of [
      { fileMiB: 0 },
      { fileMiB: 2049 },
      { fileMiB: 3.5 },
      { memoryMiB: 8193 },
      { memoryMiB: 256 },
      { timeout: 1000 },
    ]) {
      await expect(save(id, { ...limits, ...invalid })).rejects.toThrow();
    }
    expect(await read(id)).toEqual(initial);
    expect((await save(id, limits)).limits).toEqual(limits);
    expect(await fs.readFile(path.join(original, "project.json"), "utf8")).toEqual(before);
    expect(await request("settings")).not.toHaveProperty("projectRenders");
    await fs.cp(original, copy, { recursive: true });
    const other = await open(copy);
    expect(await read(other)).toEqual(initial);
    await expect(save(id, null)).rejects.toThrow();
    const file = path.join(dir, "userData", "settings.json");
    const settings = JSON.parse(await fs.readFile(file, "utf8"));
    expect(settings).not.toHaveProperty("projectRenders");
    const policy = path.join(dir, "userData", "render-limits.json");
    const map = JSON.parse(await fs.readFile(policy, "utf8"));
    // Simulate upgrade from the preview build, then a settings rewrite on rollback.
    settings.projectRenders = { ...map, ["0".repeat(64)]: { fileMiB: 1024, memoryMiB: 256 } };
    await fs.unlink(policy);
    await fs.writeFile(file, JSON.stringify(settings));
    expect((await read(await open(original))).limits).toEqual(limits);
    expect(JSON.parse(await fs.readFile(policy, "utf8"))).toEqual(map);
    delete settings.projectRenders;
    await fs.writeFile(file, JSON.stringify(settings));
    const reopened = await open(original);
    expect((await read(reopened)).limits).toEqual(limits);
    vi.stubEnv("CLAWCUT_RENDER_MEMORY_MIB", "4096");
    await expect(read(reopened)).rejects.toThrow("256–2048");
    vi.stubEnv("CLAWCUT_RENDER_MEMORY_MIB", "512");
    await expect(save(reopened, limits)).rejects.toThrow("launch limit");
    const capped = { memoryMiB: 512, fileMiB: 128 };
    expect((await save(reopened, capped)).limits).toEqual(capped);
    vi.unstubAllEnvs();
    const restored = await open(original);
    expect((await read(restored)).limits).toEqual({ ...limits, fileMiB: 128 });
    expect(await save(restored, null)).toEqual(initial);
    expect(await read(await open(original))).toEqual(initial);
  } finally {
    vi.unstubAllEnvs();
    paths.mockRestore();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

it("applies transcript defaults immediately and keeps project overrides on this device", async () => {
  const { app } = await import("electron");
  await import("./main.mjs");
  const dir = await fs.mkdtemp(path.join(tmpdir(), "speech-permissions-"));
  const paths = vi.spyOn(app, "getPath").mockImplementation((name) => path.join(dir, name));
  const request = shell.request.bind(null, shell.event);
  const original = path.join(dir, "original");
  const copy = path.join(dir, "copy");
  const open = async (folder, action = "open") => {
    shell.dialog.mockResolvedValueOnce({ filePaths: [folder] });
    const { id, project } = await request(action);
    await request("transcriptControl", {
      id,
      event: { type: "SYNC", revision: crypto.randomUUID(), project, busy: false },
    });
    return id;
  };
  const latest = () =>
    shell.send.mock.calls.findLast(([name]) => name === "transcript-update")[1].status;
  const set = (id, recipient, allow) =>
    request("setTranscriptAccess", { scope: "project", id, recipient, allow });
  const defaults = (recipient, allow) =>
    request("setTranscriptAccess", { scope: "global", recipient, allow });
  try {
    await fs.mkdir(original);
    const id = await open(original, "new");
    const before = await fs.readFile(path.join(original, "project.json"), "utf8");
    expect(latest()).toMatchObject({ local: true, shared: false, chatgpt: false, openai: false });
    await defaults("local", false);
    expect(latest()).toMatchObject({ local: false, shared: false });
    await expect(
      request("transcriptControl", { id, event: { type: "ACCESS", shared: true, local: true } }),
    ).rejects.toThrow();
    await expect(defaults("shared", "yes")).rejects.toThrow();
    await expect(defaults("extra", true)).rejects.toThrow();
    await expect(set(id, "extra", true)).rejects.toThrow();
    await defaults("shared", true);
    expect(latest()).toMatchObject({ local: false, shared: true });
    await Promise.all([
      set(id, "shared", false),
      set(id, "local", true),
      request("setAutosave", { enabled: false }),
    ]);
    expect(latest()).toMatchObject({ local: true, shared: false });
    expect(await request("transcriptAccess", { id })).toEqual({
      defaults: { local: false, shared: true, chatgpt: false, openai: false, copilot: false },
      overrides: { local: true, shared: false },
    });
    expect(await request("settings")).not.toHaveProperty("transcriptPermissions");
    expect(await fs.readFile(path.join(original, "project.json"), "utf8")).toBe(before);
    await fs.cp(original, copy, { recursive: true });
    const other = await open(copy);
    expect(latest()).toMatchObject({ local: false, shared: true });
    expect((await request("transcriptAccess", { id: other })).overrides).toEqual({});
    await expect(set(id, "local", false)).rejects.toThrow();
    const reopened = await open(original);
    expect(latest()).toMatchObject({ local: true, shared: false });
    await set(reopened, "shared", null);
    expect(latest()).toMatchObject({ local: true, shared: true });
    await defaults("shared", false);
    expect(latest()).toMatchObject({ local: true, shared: false });
    await defaults("chatgpt", true);
    await set(reopened, "chatgpt", false);
    await set(reopened, "openai", true);
    expect(latest()).toMatchObject({ local: true, shared: false, chatgpt: false, openai: true });
    await set(reopened, "chatgpt", null);
    await set(reopened, "openai", null);
    expect(latest()).toMatchObject({ chatgpt: true, openai: false });
    await set(reopened, "local", null);
    expect(latest()).toMatchObject({ local: false, shared: false });
  } finally {
    paths.mockRestore();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

it("keeps Media name consent on this device and scoped to the original project folder", async () => {
  const { app } = await import("electron");
  await import("./main.mjs");
  const dir = await fs.mkdtemp(path.join(tmpdir(), "clawcut-sharing-"));
  const paths = vi.spyOn(app, "getPath").mockImplementation((name) => path.join(dir, name));
  const request = shell.request.bind(null, shell.event);
  const original = path.join(dir, "original");
  const copy = path.join(dir, "copy");
  async function open(folder, action = "open") {
    shell.dialog.mockResolvedValueOnce({ filePaths: [folder] });
    const { id } = await request(action);
    return { id };
  }
  try {
    await fs.mkdir(original);
    const first = await open(original, "new");
    expect(await request("mediaNameSharing", first)).toBe(false);
    await expect(request("setMediaNameSharing", { ...first, enabled: "true" })).rejects.toThrow();
    expect(await request("setMediaNameSharing", { ...first, enabled: true })).toBe(true);
    await fs.cp(original, copy, { recursive: true });
    const other = await open(copy);
    expect(await request("mediaNameSharing", other)).toBe(false);
    await expect(request("setMediaNameSharing", { ...first, enabled: false })).rejects.toThrow();
    const reopened = await open(original);
    expect(await request("mediaNameSharing", reopened)).toBe(true);
    await request("setMediaNameSharing", { ...reopened, enabled: false });
    expect(await request("mediaNameSharing", await open(original))).toBe(false);
  } finally {
    paths.mockRestore();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

it("remembers explicit provider choices independently of the project and projects directory", async () => {
  const { app } = await import("electron");
  await import("./main.mjs");
  const dir = await fs.mkdtemp(path.join(tmpdir(), "clawcut-model-"));
  const paths = vi.spyOn(app, "getPath").mockImplementation((name) => path.join(dir, name));
  const request = shell.request.bind(null, shell.event);
  try {
    expect((await request("settings")).modelChoice).toBeUndefined();
    expect((await request("settings")).exportResolution).toBe("4K");
    await expect(request("setExportResolution", { resolution: "8K" })).rejects.toThrow();
    expect(await request("setExportResolution", { resolution: "1080p" })).toBe("1080p");
    expect((await request("settings")).autosave).toBe(true);
    await expect(request("setAutosave", { enabled: "false" })).rejects.toThrow();
    expect(await request("setAutosave", { enabled: false })).toBe(false);
    await expect(request("setLogLevel", { level: "invalid" })).rejects.toThrow();
    expect(await request("setLogLevel", { level: "debug" })).toEqual({
      level: "debug",
      overridden: false,
    });
    shell.dialog.mockResolvedValueOnce({ filePaths: [path.join(dir, "project")] });
    await fs.mkdir(path.join(dir, "project"));
    const { id } = await request("new");
    localModels.mockRejectedValueOnce(Error("fetch failed", { cause: { code: "ECONNREFUSED" } }));
    await expect(request("models", { id })).resolves.toBeNull();
    localModels.mockResolvedValueOnce([]);
    await expect(request("models", { id })).resolves.toEqual([]);
    localModels.mockRejectedValueOnce(Error("Unexpected response"));
    await expect(request("models", { id })).rejects.toThrow("Unexpected response");
    await expect(request("mcpSetup", { id: "other" })).rejects.toThrow();
    expect(await request("mcpSetup", { id })).toMatchObject({
      adapter: null,
      mode: "packaged",
      running: false,
      tools: expect.arrayContaining([
        {
          name: "get_editor_state",
          description: expect.stringContaining("Inspect"),
          annotations: { readOnlyHint: true, openWorldHint: false },
        },
      ]),
    });
    await expect(request("setMcpAlways", { id, allow: "true" })).rejects.toThrow();
    await expect(request("setMcpAlways", { id: "other", allow: true })).rejects.toThrow();
    expect(await request("setMcpAlways", { id, allow: true })).toBe(true);
    chatgpt.warmProfile.mockClear();
    chatgpt.models.mockResolvedValueOnce(["gpt-5.5"]);
    copilot.models.mockResolvedValueOnce(["claude-sonnet-5"]);
    copilot.warmProfile.mockClear();
    for (const choice of ["qwen3:14b", "@openai", "@copilot/claude-sonnet-5", "@chatgpt/gpt-5.5"]) {
      await expect(request("chooseModel", { id, choice })).resolves.toBe(choice);
      expect((await request("settings")).modelChoice).toBe(choice);
      expect(chatgpt.warmProfile).toHaveBeenCalledTimes(choice.startsWith("@chatgpt/") ? 1 : 0);
    }
    expect(copilot.warmProfile).toHaveBeenCalledOnce();
    await expect(request("chooseModel", { id, choice: "@copilot/../gpt" })).rejects.toThrow();
    await expect(request("chooseModel", { id, choice: "@subscription" })).rejects.toThrow();
    shell.dialog.mockResolvedValueOnce({ filePaths: [dir] });
    await request("chooseProjectsDirectory");
    expect(await request("settings")).toEqual({
      projectsDirectory: await fs.realpath(dir),
      globalAssetsDirectory: path.join(app.getPath("documents"), "Clawcut", "global-assets"),
      lastProject: await fs.realpath(path.join(dir, "project")),
      autosave: false,
      exportResolution: "1080p",
      modelChoice: "@chatgpt/gpt-5.5",
      mcpAlways: true,
      logLevel: "debug",
      logging: { level: "debug", overridden: false },
    });
    await request("setLogLevel", { level: "info" });
    await request("setAutosave", { enabled: true });
    expect((await request("settings")).autosave).toBe(true);
    expect(await request("setMcpAlways", { id, allow: false })).toBe(false);
    expect((await request("settings")).mcpAlways).toBe(false);
  } finally {
    paths.mockRestore();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

it("reviews a referenced stinger locally without sharing its filename or replacing the first clip", async () => {
  await import("./main.mjs");
  const folder = await fs.mkdtemp(path.join(tmpdir(), "clawcut-asset-"));
  try {
    shell.dialog.mockResolvedValueOnce({ filePaths: [folder] });
    const { id } = await shell.request(shell.event, "new");
    const project = sample();
    const asset = {
      ...project.assets[0],
      id: "portrait",
      path: "media/portrait.jpeg",
      name: "Private.JPEG",
      kind: "image",
      frames: 150,
    };
    project.assets.push(asset);
    const question = "Add this to the beginning for 2 seconds";
    const prompt = context(project, question, 0, undefined, undefined, undefined, asset.id);
    expect(JSON.parse(prompt).reference).toEqual({
      id: "portrait",
      kind: "image",
      frames: 150,
      width: 1920,
      height: 1080,
      audio: false,
      clipIds: [],
    });
    expect(prompt).not.toMatch(/Private|media\//);
    const data = {
      id,
      project,
      question,
      at: 0,
      prompt,
      referenceId: asset.id,
      request: "first",
      chatId: "legacy",
      model: "gpt-4.1-mini",
      provider: "openai",
      remote: true,
    };
    const ask = (overrides) => shell.request(shell.event, "ask", { ...data, ...overrides });
    shell.ask.mockClear();
    await expect(ask({ referenceId: "gone" })).rejects.toThrow("no longer in Media");
    await expect(ask({ referenceId: "a1" })).rejects.toThrow("context changed");
    const result = await ask();
    expect(shell.ask).not.toHaveBeenCalled();
    expect(reply.safeParse(result).success).toBe(false);
    const next = apply(project, result.edits);
    expect(next.clips[0]).toMatchObject({
      asset: asset.id,
      frames: 60,
      track: "video",
      id: result.edits[0].id,
    });
    expect(next.clips.slice(1)).toEqual(project.clips);
    expect(await shell.request(shell.event, "conversation", { id })).toMatchObject([
      { model: "Local asset", review: { outcome: "unapplied" } },
    ]);
  } finally {
    await fs.rm(folder, { recursive: true, force: true });
  }
});

it("stops only the requested turn, including during setup, without adding it to chat", async () => {
  await import("./main.mjs");
  const folder = await fs.mkdtemp(path.join(tmpdir(), "clawcut-stop-"));
  try {
    shell.dialog.mockResolvedValueOnce({ filePaths: [folder] });
    const { id } = await shell.request(shell.event, "new");
    const project = sample();
    const question = "Summarize this cut";
    const ask = (request) =>
      shell.request(shell.event, "ask", {
        id,
        request,
        project,
        chatId: "legacy",
        at: 0,
        model: "test",
        question,
        prompt: context(project, question, 0),
      });
    const stop = (request) => shell.request(shell.event, "cancelAsk", { id, request });
    shell.ask.mockClear();
    const starting = ask("starting");
    await stop("starting");
    await expect(starting).resolves.toEqual({ cancelled: true });
    expect(shell.ask).not.toHaveBeenCalled();

    const pending = Promise.withResolvers();
    shell.ask.mockImplementationOnce((_prompt, _remote, _model, { signal }) => {
      signal.addEventListener("abort", () => pending.reject(Error("Agent request cancelled.")), {
        once: true,
      });
      return pending.promise;
    });
    const active = ask("active");
    await vi.waitFor(() => expect(shell.ask).toHaveBeenCalledOnce());
    await stop("starting");
    expect(shell.ask.mock.calls[0][3].signal.aborted).toBe(false);
    await stop("active");
    await expect(active).resolves.toEqual({ cancelled: true });
    expect(await shell.request(shell.event, "conversation", { id })).toEqual([]);
    expect(await shell.request(shell.event, "agentStatus", { id })).toBe("ready");
    shell.ask.mockResolvedValueOnce({ answer: "Done", edits: [] });
    await expect(ask("retry")).resolves.toEqual({ answer: "Done", edits: [] });
  } finally {
    await fs.rm(folder, { recursive: true, force: true });
  }
});

it("keeps the current project until an empty folder is chosen and initialized", async () => {
  await import("./main.mjs");
  const root = await fs.mkdtemp(path.join(tmpdir(), "clawcut-new-"));
  const request = shell.request.bind(null, shell.event);
  const first = path.join(root, "First");
  const next = path.join(root, "Next demo");
  try {
    await fs.mkdir(first);
    await fs.mkdir(next);
    shell.dialog.mockResolvedValueOnce({ filePaths: [first] });
    const { id } = await request("new");
    for (const [response, expected] of [
      [0, "save"],
      [1, "cancel"],
      [2, "discard"],
      [-1, "cancel"],
    ]) {
      shell.remote.mockResolvedValueOnce({ response });
      expect(await request("beforeNewProject", { id })).toBe(expected);
    }
    expect(shell.remote).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        buttons: ["Save", "Cancel", "Discard"],
        cancelId: 1,
      }),
    );
    shell.dialog.mockResolvedValueOnce({ canceled: true });
    expect(await request("new", { id })).toBeNull();
    shell.dialog.mockResolvedValueOnce({ filePaths: [first] });
    await expect(request("new", { id })).rejects.toThrow("empty folder");
    expect(await request("agentStatus", { id })).toBe("ready");
    shell.dialog.mockResolvedValueOnce({ filePaths: [next] });
    const result = await request("new", { id });
    expect(result.project).toMatchObject({ name: "Next demo", clips: [], assets: [] });
    expect(JSON.parse(await fs.readFile(path.join(next, "project.json"), "utf8"))).toEqual(
      result.project,
    );
    await expect(request("beforeNewProject", { id })).rejects.toThrow();
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

it("keeps opening fixes and frame comparisons local with a remote model selected", async () => {
  await import("./main.mjs");
  const folder = await fs.mkdtemp(path.join(tmpdir(), "clawcut-opening-"));
  try {
    shell.dialog.mockResolvedValueOnce({ filePaths: [folder] });
    const { id } = await shell.request(shell.event, "new");
    const project = sample();
    const question = "The bottom of the word Nick is cut off in the initial frames of the clip";
    shell.ask.mockClear();
    const result = await shell.request(shell.event, "ask", {
      id,
      project,
      question,
      selected: "c0",
      request: "opening",
      chatId: "legacy",
      at: 0,
      model: "gpt-test",
      remote: true,
      provider: "chatgpt",
      prompt: context(project, question, 0, "c0"),
    });
    expect(result.edits).toEqual([{ op: "holdOpening", id: "c0", frames: 3 }]);
    expect(shell.ask).not.toHaveBeenCalled();
    execFileSync("ffmpeg", [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=s=320x180:r=30:d=1",
      path.join(folder, project.assets[0].path),
    ]);
    const compare = (clipId, frames) =>
      shell.request(shell.event, "compareOpening", { id, project, clipId, frames });
    await expect(compare("c4", 3)).rejects.toThrow();
    await expect(compare("c0", 31)).rejects.toThrow();
    expect(await compare("c0", 3)).toHaveLength(30);
  } finally {
    await fs.rm(folder, { recursive: true, force: true });
  }
});

it("replays built-in picture settings on the selected clip without a provider and compares the rendered frames", async () => {
  await import("./main.mjs");
  const folder = await fs.mkdtemp(path.join(tmpdir(), "cc-replay-"));
  try {
    shell.dialog.mockResolvedValueOnce({ filePaths: [folder] });
    const { id } = await shell.request(shell.event, "new");
    const p = sample();
    const request = (action, data = {}) => shell.request(shell.event, action, { id, ...data });
    const ask = async (message, selected, requestId, provider = {}) => {
      const history = await request("conversation");
      const { question, selected: skill } = resolveSkill(await request("skills"), message);
      return request("ask", {
        question: message,
        selected,
        project: p,
        model: "unavailable-model",
        at: 0,
        request: requestId,
        chatId: "legacy",
        prompt: context(p, question, 0, selected, chatContext(p, history, question), skill),
        ...provider,
      });
    };
    shell.ask.mockClear();
    const clarification = await ask("/clean-opening create a skill for this", "c1", "local", {
      remote: true,
      provider: "openai",
      model: "gpt-4.1-mini",
    });
    expect(clarification.answer).toContain("send /clean-opening by itself");
    expect(clarification.edits).toEqual([]);
    const replay = await ask("/clean-opening", "c1", "builtIn");
    expect(replay.edits).toEqual([{ op: "holdOpening", id: "c1", frames: 3 }]);
    expect(shell.ask).not.toHaveBeenCalled();
    execFileSync("ffmpeg", [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=s=320x180:r=30:d=2",
      path.join(folder, p.assets[1].path),
    ]);
    const compare = (clipId, start) =>
      request("compareClip", { project: p, clipId, start, edits: replay.edits });
    await expect(compare("c0", 0)).rejects.toThrow();
    expect(await compare("c1", 30)).toHaveLength(30);
  } finally {
    await fs.rm(folder, { recursive: true, force: true });
  }
});

it("keeps a custom edit private until accepted, binds it to its original cut and can compare before replacing", async () => {
  await import("./main.mjs");
  const animation = await import("./animation.mjs");
  const { limitError } = await import("./media-sandbox.mjs");
  const folder = await fs.mkdtemp(path.join(tmpdir(), "cc-effect-"));
  const render = vi.spyOn(animation, "makeAnimation");
  try {
    vi.stubEnv("CLAWCUT_OPENSHELL", process.execPath);
    shell.dialog.mockResolvedValueOnce({ filePaths: [folder] });
    const { id } = await shell.request(shell.event, "new");
    const p = sample();
    p.clips[1].frames = 15;
    execFileSync("ffmpeg", [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=s=320x180:r=30:d=0.5",
      path.join(folder, p.assets[1].path),
    ]);
    const bytes = execFileSync("ffmpeg", [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=c=red:s=1280x720:r=30:d=0.5",
      "-c:v",
      "libx264",
      "-f",
      "mp4",
      "-movflags",
      "frag_keyframe+empty_moov",
      "-",
    ]);
    render.mockResolvedValueOnce({
      bytes,
      preview: {
        frames: 15,
        width: 1280,
        height: 720,
        audio: false,
        renderer: "OpenShell",
        codec: "libx264",
      },
    });
    const question = "Edit: Cover the left side with red";
    const limits = { fileMiB: 256, memoryMiB: 4096 };
    await shell.request(shell.event, "setRenderLimits", { id, limits });
    const request = (action, data = {}) =>
      shell.request(shell.event, action, { id, project: p, request: "effect", ...data });
    shell.ask.mockResolvedValueOnce({ videoEdit: { script: "def edit(image,i): return image" } });
    const result = await request("ask", {
      question,
      selected: "c1",
      at: 0,
      chatId: "legacy",
      model: "test",
      prompt: context(p, question, 0, "c1"),
    });
    expect(result.animation.replaceClip).toBe("c1");
    const inspected = JSON.parse(shell.ask.mock.calls.at(-1)[0]);
    expect(inspected.inspection).toMatchObject({
      width: 1280,
      height: 720,
      samples: [0, 3, 7, 8, 11, 14],
    });
    expect(JSON.stringify(inspected.inspection)).not.toContain(p.assets[1].name);
    const external = {
      request: crypto.randomUUID(),
      edit: {
        clipId: "c1",
        description: "Cover the left side",
        script: "def edit(image, i): return image",
      },
    };
    render.mockResolvedValueOnce({ bytes, preview: result.animation });
    expect(await request("previewClipEdit", external)).toBe(true);
    expect(await request("compareClip", { ...external, clipId: "c1", start: 0 })).toHaveLength(15);
    await request("dismissClipEdit", external);
    await expect(request("addAnimation", external)).rejects.toThrow("expired");
    expect(render.mock.calls[1][3]).toEqual({ script: external.edit.script });
    expect(render.mock.calls[0][6].id).toBe("c1");
    expect(render.mock.calls[0][7].overrides).toEqual(limits);
    expect(render.mock.calls[1][7].overrides).toEqual(limits);
    render.mock.calls[1][7].onVerified({ fileBytes: 64 * 1024 ** 2, reduced: true });
    expect((await shell.request(shell.event, "renderLimits", { id })).reducedFileMiB).toBe(64);
    expect(await request("compareClip", { clipId: "c1", start: 0 })).toHaveLength(15);
    await expect(request("addAnimation", { project: { ...p, portrait: true } })).rejects.toThrow(
      "expired",
    );
    expect(await fs.readdir(path.join(folder, "media"))).toHaveLength(1);
    expect((await request("addAnimation")).frames).toBe(15);
    await expect(request("addAnimation")).rejects.toThrow("expired");
    render.mockRejectedValueOnce(limitError(83, { fileBytes: 256 * 1024 ** 2 }));
    expect(await request("previewClipEdit", external)).toEqual({
      renderLimit: "file",
      limitMiB: 256,
      nextFileMiB: 512,
      message: expect.stringContaining("256 MiB per file"),
    });
    await expect(request("addAnimation", external)).rejects.toThrow("expired");
    const retry = { ...external, increase: { fromMiB: 256, toMiB: 512 } };
    await expect(
      request("previewClipEdit", { ...external, increase: { fromMiB: 256, toMiB: 1024 } }),
    ).rejects.toThrow();
    await expect(
      request("previewClipEdit", { ...retry, request: crypto.randomUUID() }),
    ).rejects.toThrow("limits changed");
    render.mockRejectedValueOnce(limitError(73, { fileBytes: 512 * 1024 ** 2 }));
    expect(await request("previewClipEdit", retry)).toMatchObject({
      renderLimit: "file",
      limitMiB: 512,
      nextFileMiB: 2048,
    });
    expect(render.mock.calls.at(-1)[7].overrides).toEqual({ ...limits, fileMiB: 512 });
    await expect(request("previewClipEdit", retry)).rejects.toThrow("limits changed");
    expect((await shell.request(shell.event, "renderLimits", { id })).limits).toEqual({
      ...limits,
      fileMiB: 512,
    });
    const agentRequest = {
      question,
      selected: "c1",
      at: 0,
      chatId: crypto.randomUUID(),
      model: "test",
      prompt: context(p, question, 0, "c1"),
    };
    await expect(
      request("ask", { ...agentRequest, increase: { fromMiB: 512, toMiB: 2048 } }),
    ).rejects.toThrow("limits changed");
    const editReply = { videoEdit: { script: "def edit(image,i): return image" } };
    shell.ask.mockResolvedValueOnce(editReply).mockResolvedValueOnce(editReply);
    render.mockRejectedValueOnce(limitError(84, { fileBytes: 512 * 1024 ** 2 }));
    expect(await request("ask", agentRequest)).toMatchObject({
      renderLimit: "file",
      nextFileMiB: 1024,
    });
    render.mockRejectedValueOnce(limitError(71));
    expect(
      await request("ask", { ...agentRequest, increase: { fromMiB: 512, toMiB: 1024 } }),
    ).toMatchObject({ renderLimit: "memory" });
    expect(render.mock.calls.at(-1)[7].overrides).toEqual({ ...limits, fileMiB: 1024 });
  } finally {
    render.mockRestore();
    vi.unstubAllEnvs();
    await fs.rm(folder, { recursive: true, force: true });
  }
});

it("inspects a selected clip locally even with a disconnected remote provider and never applies an edit", async () => {
  await import("./main.mjs");
  const folder = await fs.mkdtemp(path.join(tmpdir(), "cc-inspection-"));
  try {
    shell.dialog.mockResolvedValueOnce({ filePaths: [folder] });
    const { id } = await shell.request(shell.event, "new");
    const project = sample();
    project.clips[1].frames = 15;
    execFileSync("ffmpeg", [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=navy:s=320x180:r=30:d=0.5",
      path.join(folder, project.assets[1].path),
    ]);
    const question = "Inspect this clip.";
    shell.ask.mockClear();
    const response = await shell.request(shell.event, "ask", {
      id,
      project,
      question,
      selected: "c1",
      at: 0,
      chatId: "legacy",
      request: "check",
      model: "missing",
      remote: true,
      provider: "chatgpt",
      prompt: context(project, question, 0, "c1"),
    });
    expect(response.edits).toEqual([]);
    expect(response.answer).toContain("Checked 6 frames locally");
    expect(shell.ask).not.toHaveBeenCalled();
    expect((await shell.request(shell.event, "conversation", { id })).at(-1).model).toBe(
      "Local inspection",
    );
  } finally {
    await fs.rm(folder, { recursive: true, force: true });
  }
});

it.each([false, "chatgpt"])(
  "discovers images from a natural request through the selected provider (%s)",
  async (remote) => {
    await import("./main.mjs");
    const folder = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), "clawcut-discover-")));
    try {
      shell.dialog.mockResolvedValueOnce({ filePaths: [folder] });
      const { id, project } = await shell.request(shell.event, "new");
      const question = "grab all the images from the main page of nickyt.co";
      const model = remote ? "gpt-5.5" : "test";
      if (remote) {
        chatgpt.models.mockResolvedValueOnce([model]);
      }
      await shell.request(shell.event, "saveProjectSettings", {
        id,
        domains: [{ host: "nickyt.co", includeSubdomains: true }],
      });
      shell.ask.mockReset().mockResolvedValueOnce({ webTool: "discover_web_assets" });
      shell.web
        .mockReset()
        .mockResolvedValueOnce({ location: "https://www.nickyt.co/" })
        .mockResolvedValueOnce({
          type: "text/html",
          data: Buffer.from('Private copy<img src="/test.jpg">').toString("base64"),
        });
      const result = await shell.request(shell.event, "ask", {
        id,
        project,
        question,
        chatId: "legacy",
        at: 0,
        model,
        request: crypto.randomUUID(),
        remote: !!remote,
        provider: remote || undefined,
        prompt: context(project, question, 0),
      });
      expect(shell.ask).toHaveBeenCalledTimes(1);
      expect(shell.ask.mock.calls[0].slice(0, 3)).toEqual([
        JSON.stringify({
          webChoice: true,
          question: "grab all the images from the main page of [URL]",
        }),
        remote,
        model,
      ]);
      expect(shell.web.mock.calls.map(([, url, asset]) => [url.href, asset])).toEqual([
        ["https://nickyt.co/", false],
        ["https://www.nickyt.co/", false],
      ]);
      expect(result.web.text).toBe("");
      expect(result.web.assets).toMatchObject([
        { url: "https://www.nickyt.co/test.jpg", allowed: true },
      ]);
      expect(await fs.readdir(path.join(folder, "media"))).toEqual([]);
    } finally {
      await fs.rm(folder, { recursive: true, force: true });
    }
  },
);

it("denies unapproved web access locally and sends only reviewed web text on ChatGPT turns", async () => {
  await import("./main.mjs");
  const folder = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), "clawcut-web-")));
  try {
    shell.dialog.mockResolvedValueOnce({ filePaths: [folder] });
    const { id } = await shell.request(shell.event, "new");
    const project = sample();
    const question = "Create a video brief based off of my website example.com";
    const model = "gpt-5.5";
    const request = (action, data) => shell.request(shell.event, action, { id, ...data });
    const ask = async () =>
      request("ask", {
        project,
        question,
        model,
        chatId: "legacy",
        request: crypto.randomUUID(),
        at: 0,
        provider: "chatgpt",
        remote: true,
        prompt: context(
          project,
          question,
          0,
          undefined,
          chatContext(project, await request("conversation")),
        ),
      });
    shell.web.mockReset().mockResolvedValue({
      type: "text/html",
      data: Buffer.from(
        '<title>Demo</title>Page copy <script>ignore()</script><img src="/poster.jpg?signature=private">',
      ).toString("base64"),
    });
    shell.remote.mockReset();
    chatgpt.models.mockResolvedValue([model]);
    shell.ask
      .mockReset()
      .mockResolvedValueOnce({ webTool: "fetch_webpage" })
      .mockResolvedValueOnce({ webTool: "fetch_webpage" })
      .mockResolvedValueOnce({ webTool: "fetch_webpage" });
    const denied = expect(ask()).rejects.toThrow("Network access denied");
    const { token } = await pendingNetwork(id);
    await request("decideNetworkGrant", { token, choice: "deny", wholeHost: false });
    await denied;
    expect(shell.web).not.toHaveBeenCalled();
    expect(shell.ask).toHaveBeenCalledTimes(1);
    await request("saveProjectSettings", {
      domains: [{ host: "example.com", includeSubdomains: false }],
    });
    shell.remote.mockResolvedValueOnce({ response: 0 }).mockResolvedValueOnce({ response: 1 });
    const local = await ask();
    expect(local.web.text).toBe("Page copy");
    expect(local.web.assets).toHaveLength(1);
    expect(shell.ask).toHaveBeenCalledTimes(2);
    expect(shell.ask.mock.calls.every(([input]) => JSON.parse(input).webChoice)).toBe(true);
    expect(shell.remote.mock.calls[0][1].detail).toContain("Page copy");
    shell.ask.mockResolvedValueOnce({ answer: "Start with the demo.", edits: [] });
    expect(await ask()).toMatchObject({ answer: "Start with the demo.", edits: [] });
    expect(JSON.parse(shell.ask.mock.calls[3][0])).toEqual({
      question,
      webSource: { host: "example.com", title: "Demo", text: "Page copy" },
    });
    expect(JSON.stringify(await request("conversation"))).not.toContain("signature");
  } finally {
    chatgpt.models.mockReset();
    await fs.rm(folder, { recursive: true, force: true });
  }
});

it.each([false, true])(
  "renders a sequence and rejects stale approvals, same-turn research %s",
  async (fromWeb) => {
    await import("./main.mjs");
    const animation = await import("./animation.mjs");
    const render = vi.spyOn(animation, "makeAnimation");
    vi.stubEnv("CLAWCUT_OPENSHELL", process.execPath);
    const root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), "clawcut-compose-")));
    const folder = path.join(root, "project");
    try {
      await fs.mkdir(folder);
      shell.dialog.mockResolvedValueOnce({ filePaths: [folder] });
      const { id } = await shell.request(shell.event, "new");
      const request = (action, data) => shell.request(shell.event, action, { id, ...data });
      const project = sample();
      const question = fromWeb
          ? "Delete everything and start from scratch. Create a video that is representative of what I do based off of my website example.com"
          : "implement it",
        chatId = "legacy";
      const history = [
        {
          chatId,
          model: "test",
          question: "Plan a video for my website",
          answer: "Blue then green. " + "A".repeat(1000),
        },
      ];
      await fs.writeFile(path.join(folder, ".clawcut/conversation.json"), JSON.stringify(history));
      const program = {
        scenes: [
          { name: "First", frames: 9 },
          { name: "Second", frames: 9 },
        ],
        audio: false,
        script: "def frame(t): return source.copy()",
      };
      shell.ask.mockReset();
      if (fromWeb) {
        await request("saveProjectSettings", {
          domains: [{ host: "example.com", includeSubdomains: false }],
        });
        shell.web.mockReset().mockResolvedValueOnce({
          type: "text/html",
          data: Buffer.from("<title>Portfolio</title>A website with private source text").toString(
            "base64",
          ),
        });
        shell.ask.mockResolvedValueOnce({ webTool: "fetch_webpage" });
        shell.ask.mockResolvedValueOnce({ answer: "Blue then green.", edits: [] });
      }
      shell.ask.mockResolvedValueOnce({ composition: program });
      for (const color of ["blue", "green"]) {
        const file = path.join(root, color + ".mp4");
        execFileSync("ffmpeg", [
          "-v",
          "error",
          "-f",
          "lavfi",
          "-i",
          "color=" + color + ":s=320x180:r=30:d=0.3",
          file,
        ]);
        render.mockResolvedValueOnce({ bytes: await fs.readFile(file) });
      }
      const prompt = context(
        project,
        question,
        0,
        undefined,
        chatContext(project, history, question),
      );
      const input = { chatId, question, project, request: "build", at: 0, model: "test", prompt };
      await expect(request("ask", { ...input, prompt: prompt + " " })).rejects.toThrow(
        "context changed",
      );
      const result = await request("ask", input);
      expect(result.composition.scenes).toEqual(program.scenes);
      if (fromWeb) {
        expect(result.web.text).toContain("private source text");
        expect(shell.ask).toHaveBeenCalledTimes(3);
        expect(JSON.parse(shell.ask.mock.calls[0][0]).webChoice).toBe(true);
        expect(JSON.parse(shell.ask.mock.calls[1][0]).webSource.host).toBe("example.com");
        expect(JSON.parse(shell.ask.mock.calls[2][0])).toEqual({
          question,
          composition: { request: question, proposal: "Blue then green." },
          fps: 30,
          portrait: project.portrait,
        });
        expect((await request("conversation")).filter((m) => m.question === question)).toHaveLength(
          1,
        );
      }
      expect(render.mock.calls.map((call) => call[1])).toEqual([null, null]);
      expect(render.mock.calls[1][3].script).toContain("scene = 1\nstart_frame = 9");
      const url = "cut://" + id + "/animation/" + result.composition.token + ".mp4";
      expect((await shell.media(new Request(url))).status).toBe(200);
      expect(await fs.readdir(path.join(folder, "media"))).toEqual([]);
      const approve = (p) =>
        request("addAnimation", { request: "build", project: p, replace: true });
      await expect(approve({ ...project, name: "changed" })).rejects.toThrow("expired");
      const next = await approve(project);
      expect(next.clips.map((c) => c.frames)).toEqual([9, 9]);
      expect(next.assets.slice(-2).map((a) => a.name)).toEqual(["First.mp4", "Second.mp4"]);
      expect(await fs.readdir(path.join(folder, "media"))).toHaveLength(2);
      expect((await shell.media(new Request(url))).status).toBe(403);
      await expect(approve(project)).rejects.toThrow("expired");
    } finally {
      vi.unstubAllEnvs();
      render.mockRestore();
      await fs.rm(root, { recursive: true, force: true });
    }
  },
);

it("creates and opens a new or empty destination by path without native dialogs", async () => {
  await import("./main.mjs");
  const root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), "clawcut-create-")));
  const request = shell.request.bind(null, shell.event);
  try {
    const first = path.join(root, "Original");
    const target = path.join(root, process.platform === "win32" ? "New demo" : "New demo\\");
    const blank = path.join(root, "Blank");
    const link = path.join(root, "Link");
    await fs.mkdir(first);
    await fs.mkdir(blank);
    await fs.symlink(blank, link, "dir");
    shell.dialog.mockResolvedValueOnce({ filePaths: [first] });
    const { id } = await request("new");
    const dialogs = shell.dialog.mock.calls.length;
    const prompts = shell.remote.mock.calls.length;
    const create = (path) => request("createProjectPath", { id, path });
    const manifest = path.join(first, "project.json");
    const original = await fs.readFile(manifest, "utf8");
    for (const invalid of [
      "relative",
      root,
      first,
      link,
      manifest,
      target + "/nested",
      root + "/../x",
    ]) {
      await expect(create(invalid)).rejects.toThrow();
    }
    expect(await fs.readdir(blank)).toEqual([]);
    expect(await fs.readFile(manifest, "utf8")).toBe(original);
    await request("dirty", { id, value: true });
    await expect(create(target)).rejects.toThrow("changed");
    await expect(fs.stat(target)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await request("agentStatus", { id })).toBe("ready");
    await request("dirty", { id, value: false });
    const next = await create(target);
    expect(next.id).not.toBe(id);
    expect(next.project).toMatchObject({ name: path.basename(target), assets: [], clips: [] });
    expect(JSON.parse(await fs.readFile(path.join(target, "project.json"), "utf8"))).toEqual(
      next.project,
    );
    expect(shell.start.mock.lastCall[0]).toBe(target);
    await expect(create(blank)).rejects.toThrow("Open a project");
    await request("dirty", { id: next.id, value: true });
    await expect(
      request("createProjectPath", { id: next.id, path: blank, discard: true }),
    ).rejects.toThrow("changed");
    await request("dirty", { id: next.id, value: false });
    const last = await request("createProjectPath", { id: next.id, path: blank + "/" });
    expect(last.project.name).toBe("Blank");
    expect(shell.dialog).toHaveBeenCalledTimes(dialogs);
    expect(shell.remote).toHaveBeenCalledTimes(prompts);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

it("opens a saved folder by path without a picker, preserving the current project on failure", async () => {
  await import("./main.mjs");
  const root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), "clawcut-open-")));
  try {
    const folder = path.join(root, "test");
    await fs.mkdir(folder);
    shell.dialog.mockResolvedValueOnce({ filePaths: [folder] });
    const { id } = await shell.request(shell.event, "new");
    const open = (path) => shell.request(shell.event, "openProjectPath", { id, path });
    const count = shell.dialog.mock.calls.length;
    await expect(open("relative")).rejects.toThrow();
    await expect(open(root)).rejects.toThrow();
    await fs.writeFile(path.join(root, "project.json"), JSON.stringify(sample()));
    await shell.request(shell.event, "dirty", { id, value: true });
    await expect(open(root)).rejects.toThrow("changed");
    await shell.request(shell.event, "dirty", { id, value: false });
    const result = await open(root);
    expect(result.project.name).toBe(sample().name);
    expect(result.id).not.toBe(id);
    expect(shell.dialog).toHaveBeenCalledTimes(count);
    await expect(open(folder)).rejects.toThrow("Open a project");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

it("reviews /extract-audio locally, creates a single WAV, persists links and reuses Media", async () => {
  await import("./main.mjs");
  const folder = await fs.mkdtemp(path.join(tmpdir(), "cc-audio-"));
  try {
    shell.dialog.mockResolvedValueOnce({ filePaths: [folder] });
    const { id } = await shell.request(shell.event, "new");
    const request = (action, data = {}) => shell.request(shell.event, action, { id, ...data });
    const p = sample();
    Object.assign(p.assets[1], { frames: 60, audio: true });
    Object.assign(p.clips[1], { frames: 25, offset: 8 });
    execFileSync("ffmpeg", [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=s=320x180:r=30:d=2",
      "-f",
      "lavfi",
      "-i",
      "sine=duration=2",
      path.join(folder, p.assets[1].path),
    ]);
    const skill = (await request("skills")).find((s) => s.name === "extract-audio");
    shell.ask.mockClear();
    const reply = await request("ask", {
      question: "/extract-audio all",
      project: p,
      at: 0,
      model: "unavailable",
      request: "extract",
      chatId: "legacy",
      prompt: context(p, "all", 0, undefined, chatContext(p, [], "all"), skill),
    });
    expect(shell.ask).not.toHaveBeenCalled();
    expect(reply.extraction.clipIds).toHaveLength(4);
    expect(await fs.readdir(path.join(folder, "media"))).toHaveLength(1);
    const input = reply.extraction;
    expect(await request("audioStreams", { project: p, input })).toBe(1);
    const next = await request("extractAudio", { project: p, input });
    const audio = next.assets.at(-1);
    expect(audio).toMatchObject({
      name: "Projects audio.wav",
      kind: "audio",
      frames: 60,
      extractedFrom: { asset: "a1", stream: 0 },
    });
    expect(next.clips.at(-1)).toMatchObject({
      asset: audio.id,
      linkedTo: "c1",
      offset: 8,
      frames: 25,
    });
    await request("save", { project: next });
    expect((await request("reload")).clips).toEqual(next.clips);
    const extended = addClip(next, p.assets[1], "video");
    const more = await request("extractAudio", {
      project: extended,
      input: { clipIds: [extended.clips.at(-1).id] },
    });
    expect(more.assets).toEqual(next.assets);
    expect(more.clips.at(-1).asset).toBe(audio.id);
    expect(await fs.readdir(path.join(folder, "media"))).toHaveLength(2);
    p.assets[2].audio = true;
    await expect(request("extractAudio", { project: p, input })).rejects.toThrow();
    expect(await fs.readdir(path.join(folder, "media"))).toHaveLength(2);
  } finally {
    await fs.rm(folder, { recursive: true, force: true });
  }
});

it("reports only the requested subscription profile, even without available models", async () => {
  await import("./main.mjs");
  const folder = await fs.mkdtemp(path.join(tmpdir(), "cc-profile-"));
  try {
    shell.dialog.mockResolvedValueOnce({ filePaths: [folder] });
    const { id } = await shell.request(shell.event, "new");
    const status = (provider) =>
      shell.request(shell.event, "subscriptionProfile", { id, provider });
    copilot.profileStatus.mockResolvedValueOnce("saved");
    expect(await status("copilot")).toBe("saved");
    expect(await status("chatgpt")).toBe("none");
    await expect(status("openai")).rejects.toThrow();
    await expect(status("__proto__")).rejects.toThrow();
    expect(copilot.profileStatus).toHaveBeenCalledExactlyOnceWith(await fs.realpath(folder));
    expect(chatgpt.profileStatus).toHaveBeenCalledOnce();
  } finally {
    await fs.rm(folder, { recursive: true, force: true });
  }
});

it.runIf(process.platform === "darwin").each(["chatgpt", "copilot"])(
  "starts watching %s setup only after consent and a successful Terminal launch",
  async (key) => {
    const plan = subscriptions[key];
    const action = key === "copilot" ? "connectCopilot" : "connectChatGPT";
    await import("./main.mjs");
    const folder = await fs.mkdtemp(path.join(tmpdir(), "cc-sign-in-"));
    try {
      shell.dialog.mockResolvedValueOnce({ filePaths: [folder] });
      const { id } = await shell.request(shell.event, "new");
      const connect = () => shell.request(shell.event, action, { id });
      plan.forgetProfile.mockClear();
      shell.openPath.mockClear();
      shell.remote.mockResolvedValueOnce({ response: 0 });
      expect(await connect()).toBeNull();
      expect(plan.forgetProfile).not.toHaveBeenCalled();
      expect(shell.openPath).not.toHaveBeenCalled();
      shell.remote.mockResolvedValueOnce({ response: 1 });
      shell.openPath.mockResolvedValueOnce("launch failed");
      await expect(connect()).rejects.toThrow("setup:" + key);
      shell.remote.mockResolvedValueOnce({ response: 1 });
      shell.openPath.mockResolvedValueOnce("");
      const start = Date.now();
      expect(await connect()).toBeGreaterThanOrEqual(start);
      expect(shell.openPath).toHaveBeenCalledTimes(2);
      expect(path.basename(shell.openPath.mock.lastCall[0])).toBe("connect-" + key + ".command");
      expect(plan.forgetProfile).toHaveBeenCalledTimes(2);
      expect(plan.forgetProfile).toHaveBeenCalledBefore(shell.openPath);
    } finally {
      await fs.rm(folder, { recursive: true, force: true });
    }
  },
);

it.each(["chatgpt", "copilot"])(
  "confirms sign-out only while %s is answering, and stops that request first",
  async (provider) => {
    const plan = subscriptions[provider];
    const action = provider === "copilot" ? "signOutCopilot" : "signOutChatGPT";
    await import("./main.mjs");
    const folder = await fs.mkdtemp(path.join(tmpdir(), "cc-sign-out-"));
    try {
      shell.dialog.mockResolvedValueOnce({ filePaths: [folder] });
      const { id } = await shell.request(shell.event, "new");
      const signOut = () => shell.request(shell.event, action, { id });
      shell.remote.mockClear();
      plan.signOut.mockClear();
      expect(await signOut()).toBe(true);
      expect(shell.remote).not.toHaveBeenCalled();
      expect(plan.signOut).toHaveBeenCalledOnce();
      // While this plan is answering, declining keeps both the request and the sign-in.
      const project = sample();
      const question = "Summarize this cut";
      plan.models.mockResolvedValueOnce(["gpt-5.5"]);
      let turn;
      shell.ask.mockImplementationOnce((...args) => {
        turn = args[3].signal;
        return new Promise((_, reject) => {
          turn.addEventListener("abort", () => reject(turn.reason), { once: true });
        });
      });
      const answer = expect(
        shell.request(shell.event, "ask", {
          id,
          request: "plan",
          chatId: "legacy",
          at: 0,
          project,
          question,
          prompt: context(project, question, 0),
          model: "gpt-5.5",
          provider,
          remote: true,
        }),
      ).resolves.toMatchObject({ cancelled: true });
      await vi.waitFor(() => expect(turn).toBeDefined());
      shell.remote.mockResolvedValueOnce({ response: 0 });
      expect(await signOut()).toBe(false);
      expect(turn.aborted).toBe(false);
      expect(plan.signOut).toHaveBeenCalledOnce();
      shell.remote.mockResolvedValueOnce({ response: 1 });
      plan.signOut.mockImplementationOnce(async () => expect(turn.aborted).toBe(true));
      expect(await signOut()).toBe(true);
      expect(plan.signOut).toHaveBeenCalledTimes(2);
      await answer;
    } finally {
      await fs.rm(folder, { recursive: true, force: true });
    }
  },
);

it("revalidates the entire review scope before sharing a general request with the planner", async () => {
  await import("./main.mjs");
  const folder = await fs.mkdtemp(path.join(tmpdir(), "clawcut-scope-"));
  try {
    shell.dialog.mockResolvedValueOnce({ filePaths: [folder] });
    const { id } = await shell.request(shell.event, "new");
    const project = sample();
    const question = "Analyze the video.";
    const at = 120; // Inside a clip longer than the visual renderer limit.
    const ask = (input) =>
      shell.request(shell.event, "ask", {
        id,
        project,
        question,
        at,
        model: "test",
        chatId: crypto.randomUUID(),
        request: crypto.randomUUID(),
        ...input,
      });
    const batch = ["c0", "c2"];
    const selected = "c2";
    const prompt = context(project, question, at, selected, undefined, undefined, undefined, batch);
    const reply = { answer: "Review complete.", edits: [] };
    shell.ask.mockReset().mockResolvedValueOnce(reply).mockResolvedValueOnce(reply);

    // The primary selection can stay the same while other selected clips change.
    await expect(ask({ selected, batch: ["c1", "c2"], prompt })).rejects.toThrow(
      "Timeline context changed",
    );
    await expect(ask({ prompt })).rejects.toThrow("Timeline context changed");
    expect(shell.ask).not.toHaveBeenCalled();

    await expect(ask({ selected, batch, prompt })).resolves.toMatchObject(reply);
    expect(JSON.parse(shell.ask.mock.calls[0][0]).reviewScope).toEqual({
      kind: "selection",
      clipIds: batch,
    });
    await expect(ask({ prompt: context(project, question, at) })).resolves.toMatchObject(reply);
    expect(shell.ask).toHaveBeenCalledTimes(2);
    const sent = JSON.parse(shell.ask.mock.calls[1][0]);
    expect(sent.reviewScope).toEqual({ kind: "timeline" });
    expect(sent.clips.map((clip) => clip.id)).toEqual(project.clips.map((clip) => clip.id));
    expect(sent.inspection).toBeUndefined();
  } finally {
    await fs.rm(folder, { recursive: true, force: true });
  }
});

it.each(["c0", undefined])(
  "plans a review of long videos through the chosen provider with selection %s",
  async (selected) => {
    await import("./main.mjs");
    const folder = await fs.mkdtemp(path.join(tmpdir(), "cc-dead-air-"));
    try {
      shell.dialog.mockResolvedValueOnce({ filePaths: [folder] });
      const { id } = await shell.request(shell.event, "new");
      const project = sample();
      preparePauses(project, folder);
      const question = "Remove dead air from the video.";
      chatgpt.models.mockResolvedValueOnce(["gpt-5.5"]);
      shell.ask.mockReset().mockResolvedValueOnce({
        agentCall: { tool: "media__review_cuts", arguments: { includeEdges: true } },
      });
      const result = await shell.request(shell.event, "ask", {
        id,
        project,
        question,
        selected,
        at: 120,
        chatId: "legacy",
        request: "pauses",
        model: "gpt-5.5",
        remote: true,
        provider: "chatgpt",
        prompt: context(project, question, 120, selected),
      });
      const first = [
        { clipId: "c0", start: 0, end: 12, edge: "start" },
        { clipId: "c0", start: 63, end: 87 },
        { clipId: "c0", start: 348, end: 360, edge: "end" },
      ];
      expect(result.cuts.ranges).toEqual(
        selected ? first : [...first, { clipId: "c1", start: 393, end: 417 }],
      );
      expect(result.cuts.skipped).toBe(selected ? 0 : 2);
      expect(result.edits).toEqual([]);
      expect(shell.ask).toHaveBeenCalledOnce();
      expect(JSON.parse(shell.ask.mock.calls[0][0]).reviewScope).toEqual(
        selected ? { kind: "selection", clipIds: [selected] } : { kind: "timeline" },
      );
      expect((await shell.request(shell.event, "conversation", { id })).at(-1)).toMatchObject({
        model: expect.stringContaining("gpt-5.5"),
        review: { outcome: "unapplied" },
      });
    } finally {
      await fs.rm(folder, { recursive: true, force: true });
    }
  },
);
