import fs from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { expect, it, vi } from "vite-plus/test";
import { addClip, apply, chatContext, context } from "../out/model.js";
import { sample } from "../src/sample";

// Exercise the desktop broker with real folders and media, replacing Electron and the sandbox.
const shell = vi.hoisted(() => ({
  event: { senderFrame: { url: "" } },
  dialog: vi.fn(),
  confirm: vi.fn(),
  send: vi.fn(),
  remote: vi.fn(),
  exit: vi.fn(),
  ask: vi.fn(),
  start: vi.fn(() => ({ status: () => "ready", ask: shell.ask, close: vi.fn(async () => {}) })),
  request: undefined,
}));
vi.mock("./openclaw.mjs", () => ({ createProjectAgent: shell.start, localModels: vi.fn() }));
vi.mock("electron", () => ({
  app: {
    isPackaged: true,
    whenReady: () => Promise.resolve(),
    on: vi.fn(),
    exit: shell.exit,
    getPath: (name) => path.join(tmpdir(), "clawcut-test-" + name),
    setName: vi.fn(),
  },
  Menu: { setApplicationMenu: vi.fn(), buildFromTemplate: vi.fn() },
  BrowserWindow: class {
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
      shell.event.senderFrame.url = url;
    }
  },
  dialog: {
    showOpenDialog: shell.dialog,
    showMessageBoxSync: shell.confirm,
    showMessageBox: shell.remote,
  },
  ipcMain: {
    handle: (_, callback) => {
      shell.request = callback;
    },
  },
  net: {},
  shell: {},
  protocol: { registerSchemesAsPrivileged: vi.fn(), handle: vi.fn() },
}));

it("creates a folder, imports media, saves, previews and detects conflicting external edits", async () => {
  vi.stubEnv("CLAWCUT_DEV_PORT", "5173");
  await import("./main.mjs");
  vi.unstubAllEnvs();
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
    const request = (action, data) => shell.request(shell.event, action, data);
    shell.dialog
      .mockResolvedValueOnce({ filePaths: [folder] })
      .mockResolvedValueOnce({ filePaths: [take] })
      .mockResolvedValueOnce({ filePaths: [folder] });
    const { id, project: initial } = await request("new");
    expect(initial.name).toBe("Demo");
    expect(shell.start).toHaveBeenCalledWith(await fs.realpath(folder), expect.anything());
    const agent = shell.start.mock.results.at(-1).value;
    expect(await request("agentStatus", { id })).toBe("ready");
    const assets = await request("import", { id });
    const project = addClip({ ...initial, assets }, assets[0], "video");
    await request("save", { id, project });
    const preview = await request("preview", { id, project });
    expect((await fs.stat(path.join(folder, ".clawcut/tmp", preview))).size).toBeGreaterThan(0);
    expect(shell.start).toHaveBeenCalledOnce();
    expect(agent.close).not.toHaveBeenCalled();
    const reopened = await request("open");
    expect(agent.close).toHaveBeenCalledOnce();
    expect(shell.start).toHaveBeenCalledTimes(2);
    expect(reopened.project).toEqual(project);
    await expect(request("projectLogs", { id })).rejects.toThrow();
    const { entries } = await request("projectLogs", { id: reopened.id });
    expect(entries.map((item) => item.event)).toEqual(["project.opened"]);
    expect(JSON.stringify(entries)).not.toContain(folder);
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

it("routes duration requests to local review and keeps model and confirmation fallbacks", async () => {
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
      conversation: true,
      prompt: context(current, correction, 0, undefined, memory),
    });
    expect(second.edits).toEqual([{ op: "trim", id: "c0", offset: 0, frames: 23 }]);
    expect(ask).not.toHaveBeenCalled();

    shell.remote.mockResolvedValueOnce({ response: 0 });
    await expect(request("ask", { ...data, remote: true })).rejects.toThrow("Request cancelled");
    expect(shell.remote).toHaveBeenCalledOnce();
    expect(ask).not.toHaveBeenCalled();
    await request("ask", {
      ...data,
      request: "three",
      project: current,
      question: correction,
      prompt: context(current, correction, 0),
    });
    expect(ask).toHaveBeenCalledOnce();
    const logs = await request("projectLogs");
    expect(JSON.stringify(logs)).not.toContain(question);
    expect(logs.entries).toContainEqual(
      expect.objectContaining({ event: "media.succeeded", durationMs: expect.any(Number) }),
    );
  } finally {
    ask.mockRestore();
    await fs.rm(folder, { recursive: true, force: true });
  }
});

it("limits dev IPC to the active Vite page and asks before a restart discards edits", async () => {
  vi.resetModules();
  const { app } = await import("electron");
  const folder = await fs.mkdtemp(path.join(tmpdir(), "clawcut-dev-"));
  const listeners = new Set(process.listeners("message"));
  app.isPackaged = false;
  vi.stubEnv("CLAWCUT_DEV_PORT", "5188");
  try {
    await import("./main.mjs");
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
