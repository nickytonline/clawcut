import { act } from "react";
import { createRoot } from "react-dom/client";
import {
  defaultScheduler,
  notifyManager,
  onlineManager,
  QueryClientProvider,
} from "@tanstack/react-query";
import { createDesktopQueryClient } from "../src/desktop-query";
import { expect, vi, onTestFinished } from "vite-plus/test";
import fs from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { python } from "./python.mjs";
import { inspectUpload, writeUpload } from "./editor-uploads.mjs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Editor } from "../src/Editor";
import { empty, modelName, findPausesIntent, compile, pauseTargets } from "../src/model";
import { placeAudio, planAudio } from "../src/audio";
import { sample } from "../src/sample";
import { editorBridge, listenEditor } from "./editor-mcp.mjs";

import { createProjectAgent } from "./openclaw.mjs";
import { scanPauses } from "./review-cuts.mjs";
import { openingRepair } from "./opening-hold.mjs";
import { projectLog } from "./project-log.mjs";
import { correctedSpeech, dialogueWords } from "./transcript-view.mjs";

import { testClient, nativeAdapter as adapter } from "../tests/mcp-client.mjs";

export const toolbar = 'header button[title="Connect an agent or manage local MCP access"]';
export const title = { op: "card", text: "Demo", frames: 90, position: "start" };
export const live = process.env.CLAWCUT_LIVE_EDITOR_MCP === "1";
const model = modelName.parse((live && process.env.CLAWCUT_EVAL_MODEL) || "qwen3:14b");

const scanFixture = (project, ids, includeEdges) =>
  scanPauses(
    project,
    ids,
    async () => ({
      ranges: [
        { start: 40, end: 70 },
        { start: 130, end: 165 },
      ],
    }),
    includeEdges,
  );

// Only the native window/IPC and unrelated desktop services are simulated.
// The real SDK client spawns the adapter and talks to the React editor.
export async function openEditor({ withAgent = false, mount = true, elicit, scan, dialogue } = {}) {
  const home = await fs.mkdtemp(path.join(tmpdir(), "mcp-"));
  const project = sample();
  let speechProject = project;
  let speechOverrides = {};
  project.assets[1].audio = true;
  await fs.writeFile(path.join(home, "project.json"), JSON.stringify(project));
  const log = projectLog(randomUUID());
  const agent = withAgent ? createProjectAgent(home, log) : undefined;
  let session, receive, command, uploadWrite, delivered;
  let onSpeech;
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
    (packet) => {
      receive(packet);
      // A form may read the timeline internally before delivering the actual command.
      if (packet.call.name !== "get_editor_state") {
        delivered?.resolve();
      }
    },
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
    scan ??
      ((_session, project, ids, _signal, includeEdges) => scanFixture(project, ids, includeEdges)),
  );
  const stop = await listenEditor((...args) => bridge.call(...args), home);
  const client = new Client(
    { name: "test", version: "1" },
    elicit ? { capabilities: { elicitation: { form: {} } } } : {},
  );
  if (elicit) {
    client.setRequestHandler(ElicitRequestSchema, elicit);
  }
  const originalModal = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "showModal");
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("desktop", {
    onTranscript: dialogue
      ? (fn) => {
          onSpeech = fn;
          return () => {
            onSpeech = undefined;
          };
        }
      : undefined,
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
        case "transcriptControl": {
          if (data.event.type !== "SYNC") {
            return;
          }
          speechProject = data.event.project;
          const status = {
            status: "complete",
            version: 1,
            done: 1080,
            total: 1080,
            paused: false,
            local: true,
            shared: dialogue.shared,
            ready: 1,
            sources: 1,
            ...speechOverrides,
            revision: data.event.revision,
          };
          session.speech = { status: () => status };
          onSpeech({ id: session.id, status });
          return;
        }
        case "transcriptPage": {
          const cache = new Map(
            [...Map.groupBy(dialogue.words, (w) => w.asset)].map(([asset, words]) => [
              asset,
              {
                chunks: new Map([
                  [0, words.map((w) => ({ text: w.text, start: w.startMs, end: w.endMs }))],
                ]),
              },
            ]),
          );
          return {
            revision: data.revision,
            version: 1,
            words: dialogueWords(
              correctedSpeech(compile(speechProject), speechProject.corrections),
              cache,
            ),
          };
        }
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
            project: JSON.parse(readFileSync(path.join(home, "project.json"), "utf8")),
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
          expect(() => bridge.takeUpload(session, data.request, data.revision)).toThrow("expired");
          uploadWrite = writeUpload(session, image, path.join, () => true);
          return uploadWrite;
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
        case "reviewPauses":
          return scanFixture(data.project, data.clipIds, data.includeEdges);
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
        case "ask": {
          const pauses = findPausesIntent(data.question);
          if (pauses) {
            const { scope } = pauses;
            const ids = pauseTargets(
              compile(data.project).clips,
              data.selected,
              data.batch,
              scope,
              data.at,
            );
            const cuts = await scanFixture(data.project, ids, false);
            return { answer: "Review the pauses.", edits: [], cuts };
          }
          if (data.question === "Fix the clipped opening of the first clip") {
            return openingRepair(data.project, data.question, data.selected, data.at);
          }
          return agent.ask(data.prompt, false, model, {
            ...data,
            editorRevision: data.revision,
            signal: AbortSignal.timeout(150_000),
          });
        }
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
  // Deliver IPC cache notifications inside the same React act scope as the command.
  notifyManager.setScheduler(queueMicrotask);
  const call = async (name, args = {}) => {
    // A write can require a React commit before the SDK gets its reply.
    // Flush when the packet arrives, or finish immediately for a protocol rejection.
    delivered = Promise.withResolvers();
    const request = client.callTool({ name, arguments: args });
    await act(async () => {
      await Promise.race([request, delivered.promise]);
    });
    if (uploadWrite) {
      await finishUpload();
    }
    return request;
  };
  async function finishUpload() {
    await act(async () => {
      await uploadWrite;
    });
    uploadWrite = undefined;
  }
  async function approveUpload() {
    await act(async () => document.querySelector("dialog .primary").click());
    expect(uploadWrite).toBeDefined();
    await finishUpload();
  }
  const read = async () => {
    const result = await call("get_editor_state");
    expect(result.isError).toBeFalsy();
    return JSON.parse(result.content[0].text);
  };
  const propose = (revision, edits = [title]) => call("propose_edits", { revision, edits });
  const send = async (action) => act(async () => command(action));

  onTestFinished(async () => {
    delete document.documentElement.dataset.theme;
    localStorage.removeItem("clawcut.appearance");
    await client.close();
    await stop();
    await act(async () => root.unmount());
    container.remove();
    cache.clear();
    notifyManager.setScheduler(defaultScheduler);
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
  });
  await client.connect(
    new StdioClientTransport({
      ...testClient,
      env: { HOME: home },
    }),
  );
  const { tools } = await client.listTools();
  const advertisedTools = tools.map(({ name, description, annotations }) => ({
    name,
    description,
    annotations,
  }));

  if (mount) {
    await act(async () =>
      root.render(
        <QueryClientProvider client={cache}>
          <Editor />
        </QueryClientProvider>,
      ),
    );
    await vi.waitFor(() => {
      expect(receive).toBeTypeOf("function");
      expect(document.querySelector(toolbar)?.disabled).toBe(false);
    });
  }

  const seek = async () =>
    call("request_action", { revision: (await read()).revision, action: "seek", frame: 42 });
  return {
    call,
    read,
    propose,
    send,
    seek,
    instructions: client.getInstructions(),
    tools,
    approveUpload,
    home,
    project,
    log,
    exported,
    picker,
    remember,
    allowDomain,
    web,
    beforeNew,
    saveAccess,
    save,
    newFolder,
    createAt,
    sessionId: () => session.id,
    updateSpeech: (change) => {
      speechOverrides = { ...speechOverrides, ...change };
      const status = { ...session.speech.status(), ...change };
      session.speech = { status: () => status };
      onSpeech({ id: session.id, status });
    },
    alwaysAllowed: () => mcpAlways,
  };
}
