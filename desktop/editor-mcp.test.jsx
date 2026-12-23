// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { onlineManager, QueryClientProvider } from "@tanstack/react-query";
import { createDesktopQueryClient } from "../src/desktop-query";
import { it, expect, vi } from "vite-plus/test";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { python } from "./python.mjs";
import { inspectUpload, writeUpload } from "./editor-uploads.mjs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Editor } from "../src/Editor";
import { empty, modelName } from "../src/model";
import { placeAudio, planAudio } from "../src/audio";
import { sample } from "../src/sample";
import { editorBridge, listenEditor } from "./editor-mcp.mjs";

import { setTimeout as delay } from "node:timers/promises";
import { createProjectAgent } from "./openclaw.mjs";
import { openingRepair } from "./opening-hold.mjs";
import { projectLog } from "./project-log.mjs";

import { testClient, nativeAdapter as adapter } from "../tests/mcp-client.mjs";

const title = { op: "card", text: "Demo", frames: 90, position: "start" };
const live = process.env.CLAWCUT_LIVE_EDITOR_MCP === "1";
const model = modelName.parse((live && process.env.CLAWCUT_EVAL_MODEL) || "qwen3:14b");

const pending = (result) =>
  expect(JSON.parse(result.content[0].text)).toEqual({ status: "pending_review" });
const click = async (selector) => act(async () => document.querySelector(selector).click());
const mcpTab = async (name) =>
  act(async () => {
    Array.from(document.querySelectorAll(".mcp-setup [role=tab]"))
      .find((t) => t.textContent.trim() === name)
      .click();
  });
const settle = async () =>
  act(async () => {
    await delay(25);
  });

// Only the native window/IPC and unrelated desktop services are simulated.
// The real SDK client spawns the adapter and talks to the React editor.
it(
  "edits and exports offline over stdio and rejects stale revisions after undo and project switches",
  async () => {
    const home = await fs.mkdtemp(path.join(tmpdir(), "mcp-"));
    const project = sample();
    project.assets[1].audio = true;
    await fs.writeFile(path.join(home, "project.json"), JSON.stringify(project));
    const log = projectLog(randomUUID());
    const agent = live ? createProjectAgent(home, log) : undefined;
    let session, receive, command, advertisedTools;
    let mcpAlways = false;
    await fs.mkdir(path.join(home, "media"));
    await fs.mkdir(path.join(home, ".clawcut", "tmp"), { recursive: true });
    const picker = vi.fn();
    const exported = vi.fn();
    const remember = vi.fn();
    const allowDomain = vi.fn(() => "applied");
    const beforeNew = vi.fn();
    const saveAccess = vi.fn(async (allow) => allow);
    const save = vi.fn();
    const newFolder = vi.fn();
    const createAt = vi.fn();
    const web = vi.fn();
    const bridge = editorBridge(
      () => session,
      (packet) => receive(packet),
      (s, data, signal, extension) =>
        inspectUpload(
          s,
          data,
          signal,
          extension,
          (s, job) =>
            JSON.parse(
              execFileSync(python, ["-B", "backend/media.py", s.root], {
                input: JSON.stringify(job),
                encoding: "utf8",
              }),
            ),
          path.join,
        ),
      web,
    );
    const stop = await listenEditor((...args) => bridge.call(...args), home);
    const client = new Client({ name: "test", version: "1" });
    const originalModal = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "showModal");
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("desktop", {
      onEditorCall(fn) {
        receive = fn;
        return () => {
          receive = undefined;
        };
      },
      listen(fn) {
        command = fn;
        return () => {
          command = undefined;
        };
      },
      async invoke(action, data) {
        switch (action) {
          case "mcpSetup":
            return {
              adapter,
              mode: "development",
              running: true,
              tools: advertisedTools,
            };
          case "projectSettings":
            return { folder: home, globalAssetsDirectory: home, domains: [], approved: true };
          case "openProjectPath":
          case "bootstrap":
          case "open": {
            if (action === "openProjectPath") {
              expect(data.path).toBe(home);
            }
            const previous = session;
            session = {
              log,
              root: home,
              id: randomUUID(),
              project: JSON.parse(await fs.readFile(path.join(home, "project.json"), "utf8")),
            };
            if (previous) {
              bridge.retire(previous, session, data?.request);
            }
            return session;
          }
          case "allowDomain":
            return allowDomain(data.rule);
          case "beforeNewProject":
            return beforeNew();
          case "save":
            return save(data.project);
          case "createProjectPath":
          case "new": {
            const name = action === "new" ? newFolder() : createAt(data.path);
            if (!name) {
              return null;
            }
            const previous = session;
            session = { id: randomUUID(), root: home, log, project: empty(name) };
            if (previous) {
              bridge.retire(previous, session, data?.request);
            }
            return session;
          }
          case "dismissMcpUpload":
            bridge.clearUpload(session, data.request);
            return;
          case "addMcpUpload": {
            const image = bridge.takeUpload(session, data.request, data.revision);
            expect(() => bridge.takeUpload(session, data.request, data.revision)).toThrow(
              "expired",
            );
            return writeUpload(session, image, path.join, () => true);
          }
          case "setMcpAlways":
            mcpAlways = await saveAccess(data.allow);
            return mcpAlways;
          case "editorResult":
            expect(data.id).toBe(session.id);
            bridge.reply(session, data.request, data.value);
            return;
          case "extractAudio": {
            const plan = planAudio(data.project, data.input);
            return placeAudio(data.project, plan, [
              {
                ...project.assets[4],
                id: "wav",
                path: "media/wav.wav",
                name: "Projects audio.wav",
                extractedFrom: { asset: "a1", stream: 0 },
              },
            ]);
          }
          case "dismissMcpExport":
            bridge.clearExport(session, data.request);
            return;
          case "setExportResolution":
            remember(data.resolution);
            return data.resolution;
          case "export":
            if (data.mcp) {
              const { request, revision } = data.mcp;
              const target = bridge.takeExport(session, request, revision);
              expect(() => bridge.takeExport(session, request, revision)).toThrow("expired");
              exported(target, data.options);
              return {
                version: "v001",
                created: "now",
                checks: [],
                beats: [],
                project: data.project,
                filename: "Demo.mp4",
                sidecars: { formats: data.options.formats, source: data.options.source },
              };
            }
            picker(action, data);
            return null;
          case "import":
            picker(action, data);
            return action === "import" ? [] : null;
          case "settings":
            // Exercise explicit Save and project switching with a dirty cut.
            return {
              modelChoice: model,
              mcpAlways,
              autosave: false,
              exportResolution: "4K",
              projectsDirectory: "/demo",
              globalAssetsDirectory: "/demo/global",
              logging: { level: "info", overridden: false },
            };
          case "models":
            return [model];
          case "agentStatus":
            return agent?.status() ?? "ready";
          case "previewComposition":
            return { token: randomUUID(), scenes: data.edit.scenes, audio: false };
          case "previewClipEdit":
            expect(data.edit.clipId).toBe("c1");
            return true;
          case "addAnimation":
            return {
              ...project.assets[1],
              id: "rendered",
              path: "media/rendered.mp4",
              name: "Edited.mp4",
            };
          case "compareClip":
          case "compareOpening":
            return ["YQ==", "Yg=="];
          case "ask":
            if (data.question === "Fix the clipped opening of the first clip") {
              return openingRepair(data.project, data.question, data.selected, data.at);
            }
            return agent.ask(data.prompt, false, model, {
              ...data,
              editorRevision: data.revision,
              signal: AbortSignal.timeout(150_000),
            });
          case "changed":
            return false;
          default:
            return [];
        }
      },
    });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const cache = createDesktopQueryClient();
    cache.setQueryDefaults([], { retry: false });
    // Exercise the local stdio client and renderer with browser connectivity off.
    const wasOnline = onlineManager.isOnline();
    onlineManager.setOnline(false);
    const call = async (name, args = {}) => {
      // The renderer acknowledges edits and switches after React commits.
      // Keep flushing React while the SDK is waiting for that reply.
      const request = client.callTool({ name, arguments: args });
      let result;
      while (!result) {
        await act(async () => {
          result = await Promise.race([request, delay(5)]);
        });
      }
      return result;
    };
    const read = async () => {
      const result = await call("get_editor_state");
      expect(result.isError).toBeFalsy();
      return JSON.parse(result.content[0].text);
    };
    const propose = (revision, edits = [title]) => call("propose_edits", { revision, edits });
    const send = async (action) => act(async () => command(action));
    try {
      await client.connect(
        new StdioClientTransport({
          ...testClient,
          env: { HOME: home },
        }),
      );
      const { tools } = await client.listTools();
      advertisedTools = tools.map(({ name, description, annotations }) => ({
        name,
        description,
        annotations,
      }));
      const reads = new Set([
        "get_editor_state",
        "discover_web_assets",
        "fetch_webpage",
        "web_search",
      ]);
      for (const { name, annotations } of tools) {
        expect(annotations.readOnlyHint, name).toBe(reads.has(name));
        expect(annotations.openWorldHint, name).toBe(
          name.includes("web") || name === "allow_domain",
        );
        if (!annotations.readOnlyHint) {
          expect(annotations.destructiveHint, name).toBe(
            ![
              "import_image",
              "import_media",
              "import_web_asset",
              "allow_domain",
              "create_project",
              "open_project",
            ].includes(name),
          );
          expect(annotations.idempotentHint, name).toBe(
            ["allow_domain", "set_theme", "clear_annotations"].includes(name),
          );
        }
      }
      expect(tools.map((t) => t.name)).toEqual([
        "get_editor_state",
        "extract_audio",
        "propose_edits",
        "request_action",
        "propose_skill",
        "propose_clip_edit",
        "propose_composition",
        "import_image",
        "import_media",
        "export_video",
        "set_theme",
        "clear_annotations",
        "open_project",
        "create_project",
        "allow_domain",
        "fetch_webpage",
        "discover_web_assets",
        "import_web_asset",
        "web_search",
      ]);
      expect(tools[1].inputSchema.required).toContain("revision");
      const creation = tools.find((tool) => tool.name === "create_project").inputSchema;
      expect(creation.required).toEqual(expect.arrayContaining(["revision", "path"]));
      expect(creation.properties.path.type).toBe("string");
      expect((await call("get_editor_state")).content[0].text).toContain("Open a project");
      await act(async () =>
        root.render(
          <QueryClientProvider client={cache}>
            <Editor />
          </QueryClientProvider>,
        ),
      );
      await vi.waitFor(async () => {
        await settle();
        expect(receive).toBeTypeOf("function");
      });
      await click(".welcome button[aria-haspopup=dialog]");
      await settle();
      expect(document.querySelector("dialog").textContent).toContain("Local MCP server running");
      await click('dialog img[src="./agents/codex-color.svg"]');
      expect(document.querySelector("dialog code").textContent).toBe(
        "codex mcp add clawcut -- '" + adapter.replaceAll("'", String.raw`'\''`) + "'",
      );
      await mcpTab("Tools");
      const rows = Array.from(document.querySelectorAll("dialog .mcp-tool"));
      expect(rows).toHaveLength(tools.length);
      expect(document.querySelector('dialog option[value="external"]').textContent).toBe(
        "External access",
      );
      for (const [index, tool] of tools.entries()) {
        const badge = rows[index].querySelector('summary [title*="openWorldHint"]');
        expect(!!badge).toBe(tool.annotations.openWorldHint);
        if (badge) {
          expect(badge.textContent).toContain("External access");
          expect(rows[index].querySelector("dl").textContent).toContain(badge.title);
        }
        expect(rows[index].textContent).toContain(tool.description);
        expect(rows[index].querySelector("summary").textContent).toContain(
          tool.annotations.readOnlyHint ? "Read only" : "Write",
        );
      }
      await mcpTab("Connect an agent");
      expect(document.querySelector("dialog code").textContent).toContain("codex mcp add");
      await act(async () =>
        Array.from(document.querySelectorAll("dialog button"))
          .find((button) => button.textContent.trim() === "Back to all agents")
          .click(),
      );
      expect(document.querySelectorAll("dialog .mcp-choice")).toHaveLength(12);
      await click('dialog button[aria-label="Close"]');
      await click('button[aria-label="Agent settings"]');
      const settings = 'dialog[aria-label="Agent Settings"]';
      const connect = settings + " .project-settings > div:last-child > button";
      await act(async () => {
        await vi.dynamicImportSettled();
      });
      await settle();
      expect(document.querySelector(connect)?.textContent).toContain("Connect an external agent");
      await click(settings + " [role=tab]:nth-child(4)");
      const settingsDialog = document.querySelector(settings);
      await click(connect);
      expect(document.querySelectorAll("dialog")).toHaveLength(1);
      expect(document.querySelector("dialog")).toBe(settingsDialog);
      await click('dialog img[src="./agents/cursor.svg"]');
      await mcpTab("Access");
      await click(".mcp-setup button[aria-pressed]:nth-child(2)");
      expect((await read()).direct).toBe(true);
      await mcpTab("Connect an agent");
      expect(document.querySelector(".mcp-setup code").textContent).toContain("mcpServers");
      await mcpTab("Access");
      await click(".mcp-setup button[aria-pressed]:first-child");
      await click(".mcp-settings > button");
      expect(document.activeElement).toBe(document.querySelector(connect));
      expect(
        document.querySelector(settings + " [role=tab][aria-selected=true]").textContent,
      ).toContain("File access");
      await click(settings + ' button[aria-label="Close"]');
      expect((await read()).direct).toBe(false);
      const initial = await read();
      expect(initial).toMatchObject({
        direct: false,
        unsaved: false,
        fps: 30,
        duration: 1080,
        playhead: 0,
        notes: project.notes,
        markers: project.markers,
      });
      expect(JSON.stringify(initial)).not.toMatch(/media\/|peaks|"path"|credentials/);
      expect(initial.assets[0].name).toBe(project.assets[0].name);
      const schema = tools.find((tool) => tool.name === "export_video").inputSchema;
      expect(schema.required).toEqual(["revision"]);
      expect(schema.properties.resolution.enum).toEqual(["1080p", "1440p", "4K"]);
      expect(schema.properties.formats.items.enum).toEqual(["srt", "vtt", "txt"]);
      expect(initial.exportDefaults).toEqual({
        resolution: "4K",
        formats: [],
        source: "audio",
        rememberResolution: false,
      });
      expect(initial.captionSources).toEqual({ audio: true, markers: false });
      const exportVideo = async (options) =>
        call("export_video", { revision: (await read()).revision, ...options });
      for (const args of [
        { path: "relative" },
        { path: "/tmp/../out" },
        { resolution: "8K" },
        { formats: ["srt", "srt"] },
        { formats: ["pdf"] },
        { overwrite: true },
        { rememberResolution: true },
      ]) {
        await expect(exportVideo(args)).rejects.toThrow("Invalid editor tool");
      }
      expect((await exportVideo({ formats: ["txt"], source: "markers" })).isError).toBe(true);
      const reviewExport = {
        path: "~/Movies/Demo.mp4",
        formats: ["srt", "txt"],
        resolution: "1440p",
      };
      pending(await exportVideo(reviewExport));
      expect(document.querySelector("dialog").textContent).toContain("~/Movies/Demo.mp4");
      expect(document.querySelector("dialog").textContent).toContain("SRT, TXT");
      expect(document.querySelector("dialog").textContent).toContain("1440p");
      await click("dialog .soft");
      expect(exported).not.toHaveBeenCalled();
      pending(await exportVideo(reviewExport));
      await click("dialog .primary");
      await settle();
      expect(exported).toHaveBeenCalledExactlyOnceWith("~/Movies/Demo.mp4", {
        resolution: "1440p",
        formats: ["srt", "txt"],
        source: "audio",
      });
      expect(picker).not.toHaveBeenCalled();
      expect(remember).not.toHaveBeenCalled();
      expect(await read()).toEqual(initial);
      expect(initial.theme).toBe("light");
      const theme = async (value) =>
        call("set_theme", { revision: (await read()).revision, theme: value });
      await expect(theme("auto")).rejects.toThrow("Invalid editor tool");
      pending(await theme("dark"));
      expect(document.querySelector("dialog").textContent).toContain("all projects on this device");
      expect(await read()).toEqual(initial);
      await click("dialog .soft");
      expect(await read()).toEqual(initial);
      pending(await theme("system"));
      await click("dialog .primary");
      expect(await read()).toEqual({ ...initial, theme: "system" });
      pending(await theme("light"));
      await click("dialog .primary");
      const allow = async (entry) =>
        call("allow_domain", { revision: (await read()).revision, ...entry });
      for (const entry of [
        { host: "*.example.com" },
        { host: "https://example.com" },
        { host: "co.uk", includeSubdomains: true },
        { host: "example.com", allow: true },
      ]) {
        await expect(allow(entry)).rejects.toThrow("Invalid editor tool");
      }
      pending(await allow({ host: "example.com", includeSubdomains: true }));
      expect(document.querySelector("dialog").textContent).toContain("all its subdomains");
      await click("dialog .soft");
      expect(allowDomain).not.toHaveBeenCalled();
      pending(await allow({ host: "example.com" }));
      await click("dialog .primary");
      expect(allowDomain).toHaveBeenCalledExactlyOnceWith({
        host: "example.com",
        includeSubdomains: false,
      });
      const create = async (path) =>
        call("create_project", { revision: (await read()).revision, path });
      for (const injected of [
        {},
        { path: "relative" },
        { path: "/tmp/../other" },
        { path: "/tmp/other", discard: true },
        { path: "~/bad\nname" },
        { name: "other" },
        { discard: true },
        { allow: true },
      ]) {
        await expect(
          call("create_project", { revision: initial.revision, ...injected }),
        ).rejects.toThrow("Invalid editor tool");
      }
      expect(document.querySelector("dialog")).toBeNull();
      expect(newFolder).not.toHaveBeenCalled();
      expect(await read()).toEqual(initial);
      expect((await propose(randomUUID())).isError).toBe(true);
      pending(await propose(initial.revision));
      expect(document.querySelector("dialog").textContent).toContain("Demo");
      expect(await read()).toEqual(initial);
      expect((await propose(initial.revision)).isError).toBe(true);
      await click("dialog .soft");
      expect(await read()).toEqual(initial);
      const edits = [title, { op: "fade", id: "c1", fade: true }];
      pending(await propose(initial.revision, edits));
      await click("dialog .primary");
      const changed = await read();
      expect(changed.unsaved).toBe(true);
      expect(changed.clips[0]).toMatchObject({ card: "Demo", frames: 90 });
      expect(changed.clips[1].start).toBe(90);
      expect(changed.clips[2].fade).toBe(true);
      expect(changed.clips.at(-1).start).toBe(0);
      expect(JSON.parse(await fs.readFile(path.join(home, "project.json"), "utf8"))).toEqual(
        project,
      );
      await send("undo");
      expect((await propose(changed.revision)).isError).toBe(true);
      const undone = await read();
      expect(undone.clips).toEqual(initial.clips);
      expect(undone.revision).not.toBe(initial.revision);
      pending(await propose(undone.revision));
      await send("redo");
      await send("undo");
      expect(document.querySelector("dialog .primary").disabled).toBe(true);
      await click("dialog .soft");
      expect(
        (await propose((await read()).revision, [title, { op: "split", id: "missing", at: 10 }]))
          .isError,
      ).toBe(true);
      expect((await read()).clips).toEqual(initial.clips);
      pending(
        await propose((await read()).revision, [{ op: "layout", id: "c0", layout: "inset" }]),
      );
      await vi.waitFor(async () => {
        await settle();
        expect(document.querySelector("dialog .opening-comparison img")).toBeTruthy();
      });
      expect(document.querySelector("dialog").textContent).toContain("Layout · inset");
      await click("dialog .primary");
      expect((await read()).clips[0].layout).toEqual("inset");
      await send("undo");
      const hold = { op: "holdOpening", id: "c0", frames: 3 };
      pending(await propose((await read()).revision, [hold]));
      await vi.waitFor(async () => {
        await settle();
        expect(document.querySelector("dialog .opening-comparison img")).toBeTruthy();
      });
      await click('dialog [aria-label="Next comparison frame"]');
      expect(document.querySelector("dialog output").textContent).toBe("00:00:00:01");
      await click("dialog .primary");
      expect((await read()).clips[0].openingHold).toBe(3);
      await send("undo");
      expect((await read()).clips).toEqual(initial.clips);
      const box = document.querySelector(".agent textarea");
      await act(async () => {
        box.setRangeText("Fix the clipped opening of the first clip");
        box.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await click(".agent .send");
      await vi.waitFor(async () => {
        await settle();
        expect(document.querySelector('dialog[aria-label="Compare opening"] img')).toBeTruthy();
      });
      await click("dialog .soft");
      expect((await read()).clips).toEqual(initial.clips);
      expect(document.querySelector("dialog")).toBeNull();
      await click(".proposal .primary");
      await click("dialog .primary");
      expect((await read()).clips[0].openingHold).toBe(3);
      await send("undo");
      expect((await read()).clips).toEqual(initial.clips);
      const seek = async () =>
        call("request_action", { revision: (await read()).revision, action: "seek", frame: 42 });
      pending(await seek());
      expect((await read()).playhead).toBe(0);
      await click("dialog .primary");
      expect((await read()).playhead).toBe(42);
      for (const action of ["import", "export"]) {
        pending(await call("request_action", { revision: (await read()).revision, action }));
        expect(picker).not.toHaveBeenCalled();
        await click("dialog .soft");
        expect(picker).not.toHaveBeenCalled();
        pending(await call("request_action", { revision: (await read()).revision, action }));
        await click("dialog .primary");
        await settle();
        if (action === "export") {
          expect(picker).not.toHaveBeenCalled();
          await click('dialog[aria-label="Export video"] button[type="submit"]');
          await settle();
        }
        expect(picker).toHaveBeenCalledExactlyOnceWith(
          action,
          expect.objectContaining({ id: session.id }),
        );
        picker.mockClear();
      }
      pending(await call("clear_annotations", { revision: (await read()).revision }));
      expect((await read()).notes).toEqual(initial.notes);
      await click("dialog .primary");
      expect(await read()).toMatchObject({
        notes: [],
        markers: [],
        clips: initial.clips,
        assets: initial.assets,
      });
      await send("undo");
      expect(await read()).toMatchObject({ notes: initial.notes, markers: initial.markers });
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
      const url = "https://example.com/demo.png";
      for (const name of ["web_search", "fetch_webpage", "discover_web_assets"]) {
        const args =
          name === "web_search" ? { query: "video demos" } : { url: "https://example.com/" };
        web.mockResolvedValueOnce({ untrusted: true, links: [], assets: [] });
        const result = await call(name, { revision: (await read()).revision, ...args });
        expect(JSON.parse(result.content[0].text)).toMatchObject({ untrusted: true });
        expect(web.mock.calls.at(-1)[1]).toEqual({ name, arguments: args });
      }
      web.mockResolvedValueOnce({ name: "poster.png", data: png.toString("base64") });
      pending(await call("import_web_asset", { revision: (await read()).revision, url }));
      expect(document.querySelector("dialog figcaption").textContent).toContain("poster.png");
      expect(await fs.readdir(path.join(home, "media"))).toEqual([]);
      await click("dialog .soft");
      const upload = async (data = png.toString("base64"), name = "Demo.jpg") =>
        call("import_image", { revision: (await read()).revision, name, data });
      for (const [data, name] of [
        ["YQ==", "../test.jpg"],
        ["YQ==", "https://test.com"],
        ["YQ==!", "test"],
        ["YR==", "test"],
      ]) {
        await expect(upload(data, name)).rejects.toThrow("Invalid editor tool");
      }
      expect((await upload("bm90IGFuIGltYWdl")).isError).toBe(true);
      pending(await upload());
      expect(document.querySelector("dialog figcaption").textContent).toContain("Demo.png");
      expect(document.querySelector("dialog img").src).toMatch(/^data:image\/jpeg;base64,/);
      expect(await fs.readdir(path.join(home, "media"))).toEqual([]);
      expect((await upload()).isError).toBe(true);
      await click("dialog .soft");
      pending(await upload());
      await send("redo");
      expect(document.querySelector("dialog .primary").disabled).toBe(true);
      await click("dialog .soft");
      await send("undo");
      expect(await fs.readdir(path.join(home, "media"))).toEqual([]);
      pending(await upload());
      await click("dialog .primary");
      await vi.waitFor(async () => {
        await settle();
        expect((await read()).assets.at(-1).name).toBe("Demo.png");
      });
      const imported = (await read()).assets.at(-1);
      expect(await fs.readFile(path.join(home, "media", imported.id + ".png"))).toEqual(png);
      await send("undo");
      expect((await read()).assets).toEqual(initial.assets);
      const wav = execFileSync("ffmpeg", [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "sine=duration=1",
        "-f",
        "wav",
        "pipe:1",
      ]);
      const filename = "Nick’s take (2).WAV";
      const audio = async (name = filename) =>
        call("import_media", {
          revision: (await read()).revision,
          name,
          data: wav.toString("base64"),
        });
      for (const invalid of [
        "../test.wav",
        "file:///test.wav",
        String.raw`folder\name.wav`,
        "name.txt",
      ]) {
        await expect(audio(invalid)).rejects.toThrow("Invalid editor tool");
      }
      expect((await audio("wrong.mp4")).isError).toBe(true);
      pending(await audio());
      expect(document.querySelector("dialog figcaption").textContent).toContain(filename);
      expect(document.querySelector("dialog img")).toBeNull();
      await click("dialog .soft");
      expect((await read()).assets).toEqual(initial.assets);
      expect(await fs.readdir(path.join(home, ".clawcut", "tmp"))).toEqual([]);
      const videoPath = path.join(home, "demo.mp4");
      execFileSync("ffmpeg", [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=s=64x32:r=30:d=1",
        videoPath,
      ]);
      pending(
        await call("import_media", {
          revision: (await read()).revision,
          name: "Demo.MP4",
          data: await fs.readFile(videoPath, "base64"),
        }),
      );
      expect(document.querySelector("dialog figcaption").textContent).toContain("Demo.MP4");
      expect(document.querySelector("dialog img").src).toMatch(/^data:image\/jpeg;base64,/);
      await click("dialog .primary");
      await vi.waitFor(async () => {
        await settle();
        expect((await read()).assets.at(-1)).toMatchObject({
          kind: "video",
          name: "Demo.MP4",
          frames: 30,
        });
      });
      await send("undo");
      // Only the editor can grant direct control. The same revision, validation
      // and undo rules apply, even for two calls without a React render delay.
      pending(await seek());
      await click("dialog .soft.w-full");
      expect((await read()).direct).toBe(true);
      // Even direct clients cannot execute a program or replace the source without review.
      const sequenceRevision = (await read()).revision;
      const compose = (offset) =>
        call("propose_composition", {
          revision: sequenceRevision,
          script: "def frame(t): return source",
          audio: false,
          scenes: [
            { name: "Opening", frames: 30 },
            { name: "Detail", frames: 120, assetId: "a1", offset },
          ],
        });
      expect((await compose(121)).isError).toBe(true);
      expect(document.querySelector("dialog")).toBeNull();
      expect((await read()).revision).toBe(sequenceRevision);
      pending(await compose(120));
      expect(document.querySelector("dialog").textContent).toContain("Blank canvas");
      expect(document.querySelector("dialog").textContent).toContain(
        "Projects.mov · frames 120–239 · no source audio",
      );
      expect(document.querySelector("dialog .primary").textContent).toBe("Render preview");
      expect(document.querySelector("dialog video")).toBeNull();
      await click("dialog .primary");
      await vi.waitFor(async () => {
        await settle();
        expect(document.querySelector("dialog video")?.src).toContain("/animation/");
      });
      expect(document.querySelector("dialog").textContent).toContain("Replace timeline");
      await click("dialog .row button.soft");
      expect((await read()).revision).toBe(sequenceRevision);
      const custom = async (clipId) =>
        call("propose_clip_edit", {
          revision: (await read()).revision,
          clipId,
          description: "Invert colors",
          script: "def edit(image, i): return Image.fromarray(255 - np.asarray(image))",
        });
      expect((await custom("c0")).isError).toBe(true);
      expect((await custom("c4")).isError).toBe(true);
      pending(await custom("c1"));
      expect(document.querySelector("dialog .primary").textContent).toBe("Render preview");
      await click("dialog .primary");
      await vi.waitFor(async () => {
        await settle();
        expect(document.querySelector("dialog .opening-comparison img")).toBeTruthy();
        expect(document.querySelector("dialog .primary").disabled).toBe(false);
      });
      expect((await read()).clips[1].asset).toBe("a1");
      await click("dialog .primary");
      expect((await read()).clips[1].asset).toBe("rendered");
      expect((await read()).direct).toBe(true);
      await send("undo");
      expect((await read()).clips).toEqual(initial.clips);
      const copies = [];
      for (let i = 0; i < 2; i++) {
        const result = JSON.parse((await audio()).content[0].text);
        const asset = (await read()).assets.at(-1);
        expect(result).toEqual({ status: "applied", name: filename, assetId: asset.id });
        expect(asset).toMatchObject({ kind: "audio", name: filename, frames: 30, audio: true });
        expect(asset).not.toHaveProperty("path");
        expect(await fs.readFile(path.join(home, "media", asset.id + ".wav"))).toEqual(wav);
        copies.push(asset.id);
      }
      expect(copies[0]).not.toEqual(copies[1]);
      await send("undo");
      await send("undo");
      expect((await read()).assets).toEqual(initial.assets);
      const large = Buffer.alloc(8 * 1024 * 1024);
      large.set(png);
      const accepted = JSON.parse((await upload(large.toString("base64"))).content[0].text);
      expect(accepted).toEqual({
        status: "applied",
        assetId: (await read()).assets.at(-1).id,
        name: "Demo.png",
      });
      expect((await fs.stat(path.join(home, "media", accepted.assetId + ".png"))).size).toBe(
        large.length,
      );
      await send("undo");
      expect(
        JSON.parse((await allow({ host: "example.com", includeSubdomains: true })).content[0].text),
      ).toEqual({ status: "applied" });
      expect(allowDomain).toHaveBeenLastCalledWith({
        host: "example.com",
        includeSubdomains: true,
      });
      const beforeDirect = await read();
      await call("request_action", {
        action: "select",
        clipId: "c1",
        revision: beforeDirect.revision,
      });
      expect(await read()).toMatchObject({ selected: "c1", revision: beforeDirect.revision });
      const batch = [
        title,
        { op: "split", id: "c0", at: 120 },
        { op: "place", asset: "a0", track: "video" },
      ];
      const directResult = await propose(beforeDirect.revision, batch);
      expect(JSON.parse(directResult.content[0].text)).toEqual({ status: "applied" });
      expect(document.querySelector("dialog")).toBeNull();
      const afterDirect = await read();
      expect(afterDirect.clips[0].card).toBe("Demo");
      expect(afterDirect.clips[1].frames).toBe(30);
      expect(afterDirect.clips).toHaveLength(initial.clips.length + 3);
      expect((await propose(beforeDirect.revision)).isError).toBe(true);
      const trimCard = () =>
        propose(afterDirect.revision, [
          { op: "trim", id: afterDirect.clips[0].id, offset: 0, frames: 60 },
        ]);
      const review = JSON.parse((await trimCard()).content[0].text);
      expect(review).toEqual({
        status: "pending_review",
        warning: expect.stringContaining("30 frames (1 s) shorter"),
      });
      expect(document.querySelector("dialog").textContent).toContain(review.warning);
      expect(review.warning).toContain("out of sync");
      await click("dialog .soft");
      expect((await read()).clips[0].frames).toBe(90);
      await trimCard();
      await click("dialog .primary");
      expect((await read()).clips[0].frames).toBe(60);
      expect((await read()).direct).toBe(true);
      await send("undo");
      const dispatched = await call("request_action", {
        revision: (await read()).revision,
        action: "undo",
      });
      expect(JSON.parse(dispatched.content[0].text)).toEqual({ status: "dispatched" });
      expect((await read()).clips).toEqual(initial.clips);
      expect(document.querySelector("dialog")).toBeNull();
      if (agent) {
        const ask = async (text) => {
          const completed = log.entries.filter((e) => e.event === "model.completed").length;
          const box = document.querySelector(".agent textarea");
          await act(async () => {
            box.setRangeText(text);
            box.dispatchEvent(new Event("input", { bubbles: true }));
          });
          await click(".agent .send");
          await vi.waitFor(
            async () => {
              await settle();
              expect(log.entries.filter((e) => e.event === "model.completed").length).toBe(
                completed + 1,
              );
            },
            { timeout: 145_000, interval: 250 },
          );
          // A model reply can arrive before the broker and React finish the turn.
          await vi.waitFor(
            async () => {
              await settle();
              expect(document.querySelector(".agent textarea")?.readOnly).toBe(false);
            },
            { timeout: 10_000 },
          );
        };
        await ask("Add a three-second opening title that says Demo");
        expect(log.entries.some((e) => e.operation === "media__propose_edits")).toBe(true);
        expect((await read()).clips).toEqual(initial.clips);
        await click(".proposal .primary");
        expect((await read()).clips[0]).toMatchObject({ card: "Demo", frames: 90 });
        await send("undo");
        await ask("What would happen if we added a second title?");
        expect(document.querySelector(".proposal")).toBeNull();
        expect((await read()).clips).toEqual(initial.clips);
      }
      const access = async (index) => {
        await click('header button[title="Connect an agent or manage local MCP access"]');
        await mcpTab("Access");
        await click("dialog button.mcp-choice[aria-pressed]:nth-child(" + index + ")");
        expect(
          document.querySelector(
            "dialog button.mcp-choice[aria-pressed=true]:nth-child(" + index + ")",
          ),
        ).toBeTruthy();
        await click('dialog button[aria-label="Close"]');
      };
      await access(1);
      expect((await read()).direct).toBe(false);
      const audioInput = { revision: (await read()).revision, clipIds: ["c1", "c2"] };
      const audioReview = await call("extract_audio", audioInput);
      expect(JSON.parse(audioReview.content[0].text)).toEqual({
        status: "pending_review",
        skipped: { silent: ["c2"], duplicates: [] },
      });
      expect(document.querySelector("dialog").textContent).toContain("Skipped 1");
      expect((await read()).clips).toEqual(initial.clips);
      await click("dialog .primary");
      const audioState = await read();
      expect(audioState.clips.at(-1)).toMatchObject({
        track: "clipAudio",
        linkedTo: "c1",
        start: 360,
      });
      expect(audioState.clips[1].muted).toBe(true);
      expect((await call("extract_audio", audioInput)).isError).toBe(true);
      await send("undo");
      expect((await read()).clips).toEqual(initial.clips);
      pending(await propose((await read()).revision));
      const prior = await read();
      await fs.writeFile(
        path.join(home, "project.json"),
        JSON.stringify({ ...project, name: "Second", portrait: true }),
      );
      await send("open");
      await vi.waitFor(async () => {
        await settle();
        expect(document.querySelector(".project").textContent).toContain("Second");
      });
      expect(document.querySelector("dialog")).toBeNull();
      expect((await propose(prior.revision)).isError).toBe(true);
      expect((await read()).portrait).toBe(true);
      await access(2);
      expect((await read()).direct).toBe(true);
      const beforeExport = await read();
      const cancelled = await exportVideo({ resolution: "1080p", rememberResolution: true });
      expect(JSON.parse(cancelled.content[0].text)).toEqual({ status: "cancelled" });
      expect(remember).not.toHaveBeenCalled();
      const directExport = await exportVideo({
        path: "~/Movies",
        resolution: "1080p",
        rememberResolution: true,
        formats: ["srt", "vtt", "txt"],
      });
      expect(JSON.parse(directExport.content[0].text)).toMatchObject({
        status: "exported",
        version: "v001",
        filename: "Demo.mp4",
        resolution: "1080p",
        remembered: true,
        formats: ["srt", "vtt", "txt"],
        captionError: false,
      });
      expect(remember).toHaveBeenCalledExactlyOnceWith("1080p");
      await settle();
      expect((await read()).revision).toBe(beforeExport.revision);
      await exportVideo({ path: "~/Movies" });
      expect(exported).toHaveBeenLastCalledWith("~/Movies", {
        formats: [],
        resolution: "1080p",
        source: "audio",
      });
      const beforeTheme = await read();
      expect(JSON.parse((await theme("dark")).content[0].text)).toEqual({ status: "applied" });
      expect(document.documentElement.dataset.theme).toBe("dark");
      expect(await read()).toEqual({ ...beforeTheme, theme: "dark" });
      await theme("light");
      const second = session.id;
      await send("open");
      await vi.waitFor(async () => {
        await settle();
        expect(session.id).not.toBe(second);
      });
      expect((await read()).direct).toBe(false);
      pending(await seek());
      await click("dialog .soft.w-full:last-of-type");
      expect(mcpAlways).toBe(true);
      await send("open");
      await settle();
      expect((await read()).direct).toBe(true);
      const write = Promise.withResolvers();
      saveAccess.mockReturnValueOnce(write.promise);
      await click('header button[title="Connect an agent or manage local MCP access"]');
      const dialog = document.querySelector('dialog[aria-label="Model Context Protocol"]');
      expect(dialog.querySelector('[role="tab"][aria-selected="true"]').textContent).toContain(
        "Access",
      );
      await click(".mcp-setup button[aria-pressed]:first-child");
      const cancel = new Event("cancel", { cancelable: true });
      await act(async () => {
        dialog.dispatchEvent(cancel);
      });
      expect(cancel.defaultPrevented).toBe(true);
      expect(dialog.querySelector('[aria-label="Close"]').disabled).toBe(true);
      const expectBusy = async () => {
        const current = await read();
        expect(current.direct).toBe(true);
        const result = await propose(current.revision);
        expect(result.isError).toBe(true);
        expect(result.content[0].text).toContain("Finish the current review");
      };
      await expectBusy();
      await act(async () => write.reject(Error("disk full")));
      await settle();
      expect(dialog.querySelector('[role="alert"]').textContent).toContain("previous setting");
      await expectBusy();
      await click(".mcp-setup button[aria-pressed]:first-child");
      expect(mcpAlways).toBe(false);
      await click('dialog button[aria-label="Close"]');
      expect((await read()).direct).toBe(false);
      await access(3);
      expect(mcpAlways).toBe(true);
      await access(2);
      expect(mcpAlways).toBe(false);

      // Direct access never decides what to do with unsaved changes.
      await propose((await read()).revision);
      const dirty = await read();
      expect(dirty.unsaved).toBe(true);
      const openFolder = (revision, folder = home) =>
        call("open_project", { revision, path: folder });
      const blocked = await openFolder(dirty.revision);
      expect(blocked.isError).toBe(true);
      expect(blocked.content[0].text).toContain("unsaved");
      expect(await read()).toEqual(dirty);
      const target = path.join(home, "Testing");
      const blockedCreate = await create(target);
      expect(blockedCreate.isError).toBe(true);
      expect(blockedCreate.content[0].text).toContain("unsaved");
      expect(document.querySelector("dialog")).toBeNull();
      expect(createAt).not.toHaveBeenCalled();
      expect(beforeNew).not.toHaveBeenCalled();
      expect(await read()).toEqual(dirty);
      beforeNew.mockReturnValueOnce("cancel");
      await send("new");
      await settle();
      expect(beforeNew).toHaveBeenCalledOnce();
      expect(newFolder).not.toHaveBeenCalled();
      expect(save).not.toHaveBeenCalled();
      expect(await read()).toEqual(dirty);
      beforeNew.mockReturnValueOnce("discard");
      await send("new");
      await settle();
      expect(newFolder).toHaveBeenCalledOnce();
      expect(save).not.toHaveBeenCalled();
      expect(await read()).toEqual(dirty);
      beforeNew.mockReturnValueOnce("save");
      save.mockRejectedValueOnce(Error("Project changed on disk"));
      await send("new");
      await settle();
      expect(save).toHaveBeenCalledOnce();
      expect(newFolder).toHaveBeenCalledOnce();
      expect(await read()).toEqual(dirty);
      beforeNew.mockReturnValueOnce("save");
      const writing = Promise.withResolvers();
      save.mockReturnValueOnce(writing.promise);
      await send("new");
      await settle();
      expect(newFolder).toHaveBeenCalledOnce();
      expect(save.mock.lastCall[0].clips[0].card).toBe("Demo");
      await act(async () => writing.resolve());
      expect(newFolder).toHaveBeenCalledTimes(2);
      expect(await read()).toEqual({ ...dirty, unsaved: false });
      await send("undo");
      const previous = await read();
      beforeNew.mockReturnValueOnce("discard");
      newFolder.mockReturnValueOnce("New demo");
      await send("new");
      await settle();
      expect(save).toHaveBeenCalledTimes(2);
      expect(document.querySelector(".project").textContent).toContain("New demo");
      expect(await read()).toMatchObject({
        direct: false,
        unsaved: false,
        assets: [],
        clips: [],
        duration: 0,
      });
      expect((await propose(previous.revision)).isError).toBe(true);
      const blank = await read();
      await expect(openFolder(blank.revision, "relative")).rejects.toThrow("Invalid editor tool");
      expect((await openFolder(previous.revision)).isError).toBe(true);
      expect(blank.direct).toBe(false);
      const opened = await openFolder((await read()).revision);
      expect(JSON.parse(opened.content[0].text)).toEqual({ status: "opened" });
      const current = await read();
      expect(current.revision).not.toBe(blank.revision);
      expect(current.unsaved).toBe(false);
      expect(current.name).toBe("Second");
      expect(current.direct).toBe(false);

      const pickerCount = newFolder.mock.calls.length;
      const promptCount = beforeNew.mock.calls.length;
      expect(document.querySelector("dialog")).toBeNull();
      expect(createAt).not.toHaveBeenCalled();
      createAt.mockReturnValueOnce("Testing");
      expect(JSON.parse((await create(target)).content[0].text)).toEqual({ status: "opened" });
      expect(document.querySelector("dialog")).toBeNull();
      expect(createAt).toHaveBeenCalledWith(target);
      expect(await read()).toMatchObject({ name: "Testing", unsaved: false, clips: [] });
      await access(2);
      const clean = await read();
      createAt.mockImplementationOnce(() => {
        throw Error("private destination");
      });
      const failed = await create(target);
      expect(failed.isError).toBe(true);
      expect(failed.content[0].text).toContain("new or empty folder");
      expect(failed.content[0].text).not.toContain("private destination");
      expect(await read()).toEqual(clean);
      createAt.mockReturnValueOnce("Fresh");
      const created = await create("~/Documents/Clawcut/Fresh");
      expect(JSON.parse(created.content[0].text)).toEqual({ status: "opened" });
      const fresh = await read();
      expect(fresh).toMatchObject({ name: "Fresh", direct: false, unsaved: false, clips: [] });
      expect(fresh.revision).not.toBe(clean.revision);
      expect(
        (await call("create_project", { revision: clean.revision, path: target })).isError,
      ).toBe(true);
      pending(await propose(fresh.revision));
      expect((await create(target)).isError).toBe(true);
      await click("dialog .primary");
      const edited = await read();
      expect(edited.unsaved).toBe(true);
      expect((await create(target)).isError).toBe(true);
      expect((await openFolder((await read()).revision)).isError).toBe(true);
      expect(await read()).toEqual(edited);
      expect(document.querySelector("dialog")).toBeNull();
      expect(createAt).toHaveBeenCalledTimes(3);
      expect(newFolder).toHaveBeenCalledTimes(pickerCount);
      expect(beforeNew).toHaveBeenCalledTimes(promptCount);
    } finally {
      delete document.documentElement.dataset.theme;
      localStorage.removeItem("clawcut.appearance");
      await client.close();
      stop();
      await act(async () => root.unmount());
      container.remove();
      cache.clear();
      onlineManager.setOnline(wasOnline);
      if (originalModal) {
        Object.defineProperty(HTMLDialogElement.prototype, "showModal", originalModal);
      } else {
        Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
      }
      pause.mockRestore();
      vi.unstubAllGlobals();
      await agent?.close();
      await fs.rm(home, { recursive: true, force: true });
    }
  },
  // The offline run includes real media probes and an 8 MiB upload over stdio.
  live ? 360_000 : 30_000,
);
