import fs from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { expect, it, vi } from "vite-plus/test";
import { addClip } from "../out/model.js";

// Exercise the desktop broker with real folders and media, replacing only Electron.
const shell = vi.hoisted(() => ({
  event: { senderFrame: { url: "" } },
  dialog: vi.fn(),
  confirm: vi.fn(),
  exit: vi.fn(),
  request: undefined,
}));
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
    webContents = {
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
  dialog: { showOpenDialog: shell.dialog, showMessageBoxSync: shell.confirm },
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
    const assets = await request("import", { id });
    const project = addClip({ ...initial, assets }, assets[0], "video");
    await request("save", { id, project });
    const preview = await request("preview", { id, project });
    expect((await fs.stat(path.join(folder, ".clawcut/tmp", preview))).size).toBeGreaterThan(0);
    const reopened = await request("open");
    expect(reopened.project).toEqual(project);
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
    restart("restart");
    expect(shell.exit).not.toHaveBeenCalled();
    restart("restart");
    expect(shell.exit).toHaveBeenCalledWith(75);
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
