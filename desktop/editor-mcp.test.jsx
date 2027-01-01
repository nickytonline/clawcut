// @vitest-environment jsdom
import { act } from "react";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { it, expect, vi } from "vite-plus/test";
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { nativeAdapter as adapter } from "../tests/mcp-client.mjs";
import { publicState } from "./editor-mcp.mjs";
import { preparePauses, scanRecording } from "./pauses.fixture.mjs";
import { cutForm, PauseScanError } from "./review-cuts.mjs";
import { live, openEditor, title, toolbar } from "./editor-mcp.fixture";

function expectStale(result) {
  expect(result.isError).toBe(true);
  expect(result.content[0].text).toContain("Stale revision");
}

function expectReadRequired(result) {
  expect(result.isError).toBe(true);
  expect(result.content[0].text).toContain("Read the current editor state first");
}

const pending = (result) =>
  expect(JSON.parse(result.content[0].text)).toEqual({ status: "pending_review" });
const click = async (selector) => act(async () => document.querySelector(selector).click());
const transcriptAction = (text) =>
  act(async () =>
    Array.from(document.querySelectorAll(".script-actions button"))
      .find((b) => b.textContent === text)
      .click(),
  );
const press = (key, modifiers = {}) =>
  act(async () =>
    document.activeElement.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...modifiers }),
    ),
  );
const escapeDialog = async (selector) => {
  const dismiss = new Event("cancel", { cancelable: true });
  await act(async () => document.querySelector(selector).dispatchEvent(dismiss));
  expect(dismiss.defaultPrevented).toBe(true);
};
const mcpTab = async (name) =>
  act(async () => {
    Array.from(document.querySelectorAll(".mcp-setup [role=tab]"))
      .find((t) => t.textContent.trim() === name)
      .click();
  });

async function access(mode) {
  await click(toolbar);
  await mcpTab("Access");
  const choice = Array.from(
    document.querySelectorAll("dialog button.mcp-choice[aria-pressed]"),
  ).find((button) => button.querySelector("span").textContent === mode);
  expect(choice, mode).toBeDefined();
  await act(async () => choice.click());
  expect(choice.getAttribute("aria-pressed")).toBe("true");
  await click('dialog button[aria-label="Close"]');
}

function imageBytes() {
  return execFileSync("ffmpeg", [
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
}

it("publishes tool schemas and annotations before a project opens", async () => {
  const { call, tools } = await openEditor({ mount: false });
  const reads = new Set([
    "get_transcript",
    "get_editor_state",
    "discover_web_assets",
    "fetch_webpage",
    "web_search",
  ]);
  for (const { name, annotations } of tools) {
    expect(annotations.readOnlyHint, name).toBe(reads.has(name));
    expect(annotations.openWorldHint, name).toBe(name.includes("web") || name === "allow_domain");
    if (!annotations.readOnlyHint) {
      expect(annotations.destructiveHint, name).toBe(
        ![
          "seek_to_speech",
          "propose_sequence",
          "open_render_limits",
          "import_image",
          "import_media",
          "import_web_asset",
          "allow_domain",
          "create_project",
          "open_project",
        ].includes(name),
      );
      expect(annotations.idempotentHint, name).toBe(
        ["allow_domain", "set_theme", "clear_annotations", "seek_to_speech"].includes(name),
      );
    }
  }
  expect(tools.map((t) => t.name)).toEqual([
    "get_editor_state",
    "extract_audio",
    "propose_edits",
    "request_action",
    "propose_skill",
    "correct_transcript",
    "review_transcript",
    "review_cuts",
    "control_cut_review",
    "propose_clip_edit",
    "propose_sequence",
    "propose_composition",
    "open_render_limits",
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
    "get_transcript",
    "seek_to_speech",
  ]);
  expect(tools[1].inputSchema.required).toContain("revision");
  const creation = tools.find((tool) => tool.name === "create_project").inputSchema;
  expect(creation.required).toEqual(expect.arrayContaining(["revision", "path"]));
  expect(creation.properties.path.type).toBe("string");
  expect((await call("get_editor_state")).content[0].text).toContain("Open a project");
});

it("shows the live tool catalog and preserves the chosen connection guide", async () => {
  const { tools } = await openEditor();
  await click(".welcome button[aria-haspopup=dialog]");
  await vi.waitFor(() =>
    expect(document.querySelector("dialog")?.textContent).toContain("Local MCP server running"),
  );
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
});

it("returns from MCP access to the same Agent Settings tab and focus", async () => {
  const { read } = await openEditor();
  await click('button[aria-label="Agent settings"]');
  const settings = 'dialog[aria-label="Agent Settings"]';
  const connect = settings + " .project-settings > div:last-child > button";
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  await vi.waitFor(() =>
    expect(document.querySelector(connect)?.textContent).toContain("Connect an external agent"),
  );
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
});

it("reports the offline cut without paths, peaks or credentials", async () => {
  const { read, project } = await openEditor();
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
});

it("offers a chat fallback for clients without form support", async () => {
  const { call, tools } = await openEditor();
  const schema = tools.find((t) => t.name === "get_editor_state").inputSchema;
  expect(schema.properties.prepareVideo.properties.fps.enum).toEqual([30, 60]);
  const result = await call("get_editor_state", { prepareVideo: { fps: 30 } });
  expect(JSON.parse(result.content[0].text)).toMatchObject({
    status: "needs_confirmation",
    assetTarget: { fps: 30, question: expect.stringContaining("different resolution?") },
  });
});

it("elicits only missing choices and stops on decline or cancellation", async () => {
  const elicit = vi
    .fn()
    .mockResolvedValueOnce({ action: "accept", content: { fps: "30" } })
    .mockResolvedValueOnce({ action: "decline" })
    .mockResolvedValueOnce({ action: "cancel" });
  const { call, read, exported, remember } = await openEditor({ elicit });
  const prepare = async (prepareVideo) =>
    JSON.parse((await call("get_editor_state", { prepareVideo })).content[0].text);
  const initial = await read();
  expect(initial).not.toHaveProperty("timelineAssembly");
  expect(await prepare({ resolution: "1080p", fps: 60 })).toMatchObject({
    status: "confirmed",
    timelineAssembly: expect.stringContaining("propose_sequence"),
    assetTarget: { width: 1920, fps: 60 },
  });
  expect(elicit).not.toHaveBeenCalled();
  expect(await prepare({ resolution: "1440p" })).toMatchObject({
    status: "confirmed",
    assetTarget: { resolution: "1440p", height: 1440, fps: 30 },
  });
  expect(elicit.mock.calls[0][0].params.requestedSchema.required).toEqual(["fps"]);
  expect(await prepare({ fps: 60 })).toEqual({ status: "cancelled" });
  expect(elicit.mock.calls[1][0].params.requestedSchema.required).toEqual(["resolution"]);
  expect(await prepare({})).toEqual({ status: "cancelled" });
  expect(await read()).toEqual(initial);
  expect(exported).not.toHaveBeenCalled();
  expect(remember).not.toHaveBeenCalled();
});

it("uses the full format deadline and distinguishes SDK timeout from editor failure", async () => {
  const { call } = await openEditor({ elicit: vi.fn() });
  const prompt = vi.spyOn(Server.prototype, "elicitInput");
  try {
    prompt.mockRejectedValueOnce(new McpError(ErrorCode.RequestTimeout, "Request timed out"));
    const result = await call("get_editor_state", { prepareVideo: {} });
    const { timeout } = prompt.mock.calls[0][1];
    expect(timeout).toBeGreaterThan(290_000);
    expect(timeout).toBeLessThanOrEqual(300_000);
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("format prompt expired");
    prompt.mockRejectedValueOnce(new Error("Disconnected"));
    const failed = await call("get_editor_state", { prepareVideo: {} });
    expect(failed.content[0].text).toContain("Editor unavailable");
  } finally {
    prompt.mockRestore();
  }
});

it("prompts for the current asset format before creation without changing export defaults", async () => {
  const elicit = vi
    .fn()
    .mockResolvedValue({ action: "accept", content: { resolution: "4K", fps: "60" } });
  const { instructions, tools, read, send, project, call } = await openEditor({ elicit });
  for (const text of [instructions, tools.find((t) => t.name === "get_editor_state").description]) {
    expect(text).toContain("Always assemble editable timelines with propose_sequence");
    expect(text).toContain("/assemble-video");
    expect(text).toContain("Never write project.json");
    expect(text).toContain("before generating any assets");
    expect(text).toContain("Wait for their answer");
    expect(text).toContain("without asking again");
  }
  const initial = await read();
  expect(initial.fps).toBe(30);
  expect(initial.assetTarget).toEqual({
    source: "exportDefaults",
    resolution: "4K",
    width: 3840,
    height: 2160,
    fps: 60,
    question: expect.stringContaining("4K (3840 × 2160) and 60 fps"),
  });
  expect(
    publicState({
      revision: initial.revision,
      project,
      at: 0,
      direct: false,
      unsaved: false,
      theme: "light",
      preferredResolution: "4K",
      exportSettingsPending: true,
    }).assetTarget,
  ).toBeNull();
  await send("export");
  const [resolution, rate] = document.querySelectorAll('dialog[aria-label="Export video"] select');
  for (const [control, value] of [
    [resolution, "1440p"],
    [rate, "30"],
  ]) {
    await act(async () => {
      control.value = value;
      control.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }
  const draft = await read();
  expect(draft.assetTarget).toEqual({
    source: "exportDialog",
    resolution: "1440p",
    width: 2560,
    height: 1440,
    fps: 30,
    question: expect.stringContaining("1440p (2560 × 1440) and 30 fps"),
  });
  expect(draft.exportDefaults).toEqual(initial.exportDefaults);
  expect(elicit).not.toHaveBeenCalled();
  const confirmed = await call("get_editor_state", { prepareVideo: {} });
  expect(elicit.mock.calls[0][0].params.requestedSchema).toMatchObject({
    required: ["resolution", "fps"],
    properties: {
      resolution: { enum: ["1080p", "1440p", "4K"], default: "1440p" },
      fps: { enum: ["30", "60"], default: "30" },
    },
  });
  expect(JSON.parse(confirmed.content[0].text)).toMatchObject({
    status: "confirmed",
    timelineAssembly: expect.stringContaining("/assemble-video"),
    assetTarget: { source: "confirmed", resolution: "4K", width: 3840, height: 2160, fps: 60 },
  });
  expect(await read()).toEqual(draft);
  elicit.mockImplementationOnce(async () => {
    await click('dialog[aria-label="Export video"] button[aria-label="Close"]');
    return { action: "decline" };
  });
  const declined = await call("get_editor_state", { prepareVideo: {} });
  expect(JSON.parse(declined.content[0].text)).toEqual({ status: "cancelled" });
  expect((await read()).assetTarget).toEqual(initial.assetTarget);
});

it("validates export options and dispatches only the approved destination", async () => {
  const { call, read, tools, exported, picker, remember } = await openEditor();
  const initial = await read();
  const schema = tools.find((tool) => tool.name === "export_video").inputSchema;
  expect(schema.required).toEqual(["revision"]);
  expect(schema.properties.resolution.enum).toEqual(["1080p", "1440p", "4K"]);
  expect(schema.properties.formats.items.enum).toEqual(["srt", "vtt", "txt"]);
  expect(initial.exportDefaults).toEqual({
    fps: 60,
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
    { fps: 24 },
    { fps: "60" },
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
    fps: 30,
  };
  pending(await exportVideo(reviewExport));
  expect(document.querySelector("dialog").textContent).toContain("~/Movies/Demo.mp4");
  expect(document.querySelector("dialog").textContent).toContain("SRT, TXT");
  expect(document.querySelector("dialog").textContent).toContain("1440p · 30 fps");
  await click("dialog .soft");
  expect(exported).not.toHaveBeenCalled();
  pending(await exportVideo(reviewExport));
  await click("dialog .primary");
  await vi.waitFor(() => expect(exported).toHaveBeenCalledOnce());
  expect(exported).toHaveBeenCalledExactlyOnceWith("~/Movies/Demo.mp4", {
    resolution: "1440p",
    fps: 30,
    formats: ["srt", "txt"],
    source: "audio",
  });
  expect(picker).not.toHaveBeenCalled();
  expect(remember).not.toHaveBeenCalled();
  expect(await read()).toEqual(initial);
});

it("cancels a direct export or remembers its resolution only on success", async () => {
  const { call, read, exported, remember } = await openEditor();
  await access("This session");
  const exportVideo = async (options) =>
    call("export_video", { revision: (await read()).revision, ...options });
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
    fps: 60,
    remembered: true,
    formats: ["srt", "vtt", "txt"],
    captionError: false,
  });
  expect(remember).toHaveBeenCalledExactlyOnceWith("1080p");
  expect((await read()).exportDefaults.resolution).toBe("1080p");
  expect((await read()).assetTarget).toMatchObject({ width: 1920, height: 1080, fps: 60 });
  expect((await read()).revision).toBe(beforeExport.revision);
  await exportVideo({ path: "~/Movies" });
  expect(exported).toHaveBeenLastCalledWith("~/Movies", {
    formats: [],
    resolution: "1080p",
    fps: 60,
    source: "audio",
  });
});

it("reviews appearance changes and applies direct themes without editing the cut", async () => {
  const { call, read } = await openEditor();
  const initial = await read();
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
  await access("This session");
  const beforeTheme = await read();
  expect(JSON.parse((await theme("dark")).content[0].text)).toEqual({ status: "applied" });
  expect(document.documentElement.dataset.theme).toBe("dark");
  expect(await read()).toEqual({ ...beforeTheme, theme: "dark" });
  await theme("light");
});

it("reviews domain scope and honors direct subdomain approval", async () => {
  const { call, read, allowDomain } = await openEditor();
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
  await access("This session");
  expect(
    JSON.parse((await allow({ host: "example.com", includeSubdomains: true })).content[0].text),
  ).toEqual({ status: "applied" });
  expect(allowDomain).toHaveBeenLastCalledWith({
    host: "example.com",
    includeSubdomains: true,
  });
});

it("rejects invalid project paths and attempts to skip review", async () => {
  const { call, read, newFolder } = await openEditor();
  const initial = await read();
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
});

it("reviews a batch atomically and rejects stale revisions after undo and redo", async () => {
  const { read, propose, send, home, project } = await openEditor();
  const initial = await read();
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
  expect(JSON.parse(await fs.readFile(path.join(home, "project.json"), "utf8"))).toEqual(project);
  await send("undo");
  expectStale(await propose(changed.revision));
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
});

it("reviews a source-backed sequence even in direct mode and undoes it as a single edit", async () => {
  const { call, read, send } = await openEditor();
  await access("This session");
  const initial = await read();
  expect(initial.direct).toBe(true);
  const sequence = {
    revision: initial.revision,
    shots: [
      { card: "Introducing the tour", frames: 45 },
      { assetId: "a1", frames: 60, offset: 30, muted: true, beat: "Walkthrough" },
      { assetId: "a0", frames: 360 },
    ],
    voiceId: "a4",
    musicId: "a5",
  };
  pending(await call("propose_sequence", sequence));
  const dialog = document.querySelector("dialog");
  for (const label of [
    "Append 3 shots",
    "Introducing the tour",
    "Projects.mov",
    "Walkthrough",
    "Muted",
    "Voiceover.wav",
    "Daybreak.mp3",
  ]) {
    expect(dialog.textContent).toContain(label);
  }
  expect(await read()).toEqual(initial);
  await click("dialog .soft");
  expect(await read()).toEqual(initial);
  pending(await call("propose_sequence", sequence));
  await click("dialog .primary");
  const applied = await read();
  expect(applied.clips.slice(-5)).toMatchObject([
    { track: "video", start: 1080, card: "Introducing the tour", fade: true },
    { track: "video", start: 1125, asset: "a1", offset: 30, muted: true },
    { track: "video", start: 1185, asset: "a0", frames: 360 },
    { track: "voice", start: 1080, asset: "a4", frames: 465 },
    { track: "music", start: 1080, asset: "a5", frames: 465 },
  ]);
  expect(applied.markers.at(-1)).toMatchObject({ at: 1125, text: "Walkthrough" });
  expect(applied.assets).toEqual(initial.assets);
  await send("undo");
  expectStale(await call("propose_sequence", { ...sequence, revision: applied.revision }));
  const undone = await read();
  expect(undone.clips).toEqual(initial.clips);
  expect(undone.markers).toEqual(initial.markers);
  pending(await call("propose_sequence", { ...sequence, revision: undone.revision }));
  await send("redo");
  expect(document.querySelector("dialog .primary").disabled).toBe(true);
  await click("dialog .soft");
  expect((await read()).clips).toEqual(applied.clips);
});

it("rejects invalid sequence requests without adding any of their shots", async () => {
  const { call, read } = await openEditor();
  const initial = await read();
  const shots = [{ assetId: "a0", frames: 90 }];
  for (const extra of [{ script: "assemble()" }, { replace: true }]) {
    await expect(
      call("propose_sequence", { revision: initial.revision, shots, ...extra }),
    ).rejects.toThrow("Invalid editor tool");
  }
  for (const input of [
    { shots: [...shots, { assetId: "missing", frames: 10 }] },
    { shots: [...shots, { assetId: "a0", offset: 345, frames: 20 }] },
    { shots, musicId: "a0" },
  ]) {
    expect((await call("propose_sequence", { revision: initial.revision, ...input })).isError).toBe(
      true,
    );
    expect(await read()).toEqual(initial);
  }
});

it("compares layout and opening holds before applying each edit", async () => {
  const { read, propose, send } = await openEditor();
  const initial = await read();
  pending(await propose((await read()).revision, [{ op: "layout", id: "c0", layout: "inset" }]));
  await vi.waitFor(() => {
    expect(document.querySelector("dialog .opening-comparison img")).toBeTruthy();
  });
  expect(document.querySelector("dialog").textContent).toContain("Layout · inset");
  await click("dialog .primary");
  expect((await read()).clips[0].layout).toEqual("inset");
  await send("undo");
  const hold = { op: "holdOpening", id: "c0", frames: 3 };
  pending(await propose((await read()).revision, [hold]));
  await vi.waitFor(() => {
    expect(document.querySelector("dialog .opening-comparison img")).toBeTruthy();
  });
  await click('dialog [aria-label="Next comparison frame"]');
  expect(document.querySelector("dialog output").textContent).toBe("00:00:00:01");
  await click("dialog .primary");
  expect((await read()).clips[0].openingHold).toBe(3);
  await send("undo");
  expect((await read()).clips).toEqual(initial.clips);
});

it("reopens a dismissed agent comparison and undoes its approved opening hold", async () => {
  const { read, send } = await openEditor();
  const initial = await read();
  const box = document.querySelector(".agent textarea");
  await act(async () => {
    box.setRangeText("Fix the clipped opening of the first clip");
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click(".agent .send");
  await vi.waitFor(() => {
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
});

it("reviews seek and opens native pickers only on approval", async () => {
  const { seek, call, read, picker, sessionId } = await openEditor();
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

    if (action === "export") {
      expect(picker).not.toHaveBeenCalled();
      await click('dialog[aria-label="Export video"] button[type="submit"]');
    }
    expect(picker).toHaveBeenCalledExactlyOnceWith(
      action,
      expect.objectContaining({ id: sessionId() }),
    );
    picker.mockClear();
  }
});

it("clears notes and markers in one undoable edit", async () => {
  const { read, call, send } = await openEditor();
  const initial = await read();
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
});

it("returns untrusted web results and waits for review before importing", async () => {
  const { web, call, read, home } = await openEditor();
  const png = imageBytes();
  const url = "https://example.com/demo.png";
  for (const name of ["web_search", "fetch_webpage", "discover_web_assets"]) {
    const args = name === "web_search" ? { query: "video demos" } : { url: "https://example.com/" };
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
});

it("validates image bytes and expires pending review when the cut changes", async () => {
  const { read, call, send, home, approveUpload } = await openEditor();
  const initial = await read();
  const png = imageBytes();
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
  // Create a redo entry before changing the revision during review.
  pending(await call("clear_annotations", { revision: (await read()).revision }));
  await click("dialog .primary");
  await send("undo");
  expect((await read()).notes).toEqual(initial.notes);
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
  await approveUpload();
  const imported = (await read()).assets.at(-1);
  expect(imported.name).toBe("Demo.png");
  expect(await fs.readFile(path.join(home, "media", imported.id + ".png"))).toEqual(png);
  await send("undo");
  expect((await read()).assets).toEqual(initial.assets);
}, 15_000);

it("accepts an 8 MiB image through the real stdio adapter", async () => {
  const { read, call, send, home } = await openEditor();
  await access("This session");
  const png = imageBytes();
  const upload = async (data = png.toString("base64"), name = "Demo.jpg") =>
    call("import_image", { revision: (await read()).revision, name, data });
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
}, 15_000);

it("reviews audio and imports duplicate direct uploads as separate undoable assets", async () => {
  const { read, call, send, home } = await openEditor();
  const initial = await read();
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
  await access("This session");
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
}, 15_000);

it("reviews uploaded video and imports the decoded duration", async () => {
  const { read, call, send, home, approveUpload } = await openEditor();
  const initial = await read();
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
  await approveUpload();
  const video = (await read()).assets.at(-1);
  expect(await fs.readFile(path.join(home, "media", video.id + ".mp4"))).toEqual(
    await fs.readFile(videoPath),
  );
  expect(video).toMatchObject({
    kind: "video",
    name: "Demo.MP4",
    frames: 30,
  });
  await send("undo");
  expect((await read()).assets).toEqual(initial.assets);
}, 15_000);

it("offers a one-click increase or custom settings in real stdio elicitation and keeps the proposal", async () => {
  const elicit = vi
    .fn()
    .mockResolvedValueOnce({ action: "decline" })
    .mockResolvedValueOnce({ action: "accept", content: { choice: "Custom limits" } })
    .mockResolvedValueOnce({
      action: "accept",
      content: { choice: "Increase to 256 MiB and retry" },
    });
  const { read, call } = await openEditor({ elicit });
  await access("This session");
  const invoke = window.desktop.invoke;
  const preview = vi
    .fn()
    .mockResolvedValueOnce({
      renderLimit: "file",
      limitMiB: 64,
      nextFileMiB: 256,
      message: "Up to 64 MiB per file.",
    })
    .mockResolvedValueOnce({ renderLimit: "fixed", message: "Docker limited files to 64 MiB." })
    .mockImplementation((input) => invoke("previewComposition", input));
  const ipc = vi.spyOn(window.desktop, "invoke").mockImplementation(async (action, input) => {
    if (action === "previewComposition") {
      return preview(input);
    }
    if (action === "renderLimits") {
      return { limits: { fileMiB: 64, memoryMiB: 2048 }, maxMemoryMiB: 8192 };
    }
    return invoke(action, input);
  });
  const { revision } = await read();
  pending(
    await call("propose_composition", {
      revision,
      script: "def frame(t): return source",
      audio: false,
      scenes: [{ name: "Opening", frames: 30 }],
    }),
  );
  await click("dialog .primary");
  const review = 'dialog[aria-label="Review sequence"]';
  expect(document.querySelector(review).textContent).toContain("64 MiB per file");
  expect(document.querySelector(review).textContent).toContain("Custom limits");
  const { renderLimit } = await read();
  expect(renderLimit).toEqual({
    id: expect.any(String),
    adjustable: true,
    resource: "file",
    limitMiB: 64,
    nextFileMiB: 256,
  });
  expect(elicit).not.toHaveBeenCalled();
  const open = async () =>
    JSON.parse(
      (await call("open_render_limits", { revision, failureId: renderLimit.id })).content[0].text,
    );
  expect(await open()).toEqual({ status: "cancelled" });
  expect(document.querySelectorAll("dialog")).toHaveLength(1);
  expect(elicit.mock.calls[0][0].params.message).toContain("file size limit");
  expect(elicit.mock.calls[0][0].params.message).toContain("64 MiB");
  await read();
  expect(await open()).toEqual({
    status: "dispatched",
    nextStep: expect.stringMatching(/Save limits.*close.*Retry preview/),
  });
  const settings = 'dialog[aria-label="Project Settings"]';
  await vi.waitFor(() =>
    expect(document.querySelector(settings + " #render-file")?.value).toBe("64"),
  );
  expect(ipc).not.toHaveBeenCalledWith("setRenderLimits", expect.anything());
  await escapeDialog(settings);
  await click(review + ' button[aria-haspopup="dialog"]');
  expect(document.querySelector(settings + " #render-file")).toBeTruthy();
  await escapeDialog(settings);
  expect(preview).toHaveBeenCalledOnce();
  expect(document.querySelector(review + " .primary").textContent).toBe(
    "Increase to 256 MiB and retry",
  );
  await read();
  expect(await open()).toMatchObject({ status: "retrying" });
  expect(preview).toHaveBeenCalledTimes(2);
  expect(preview.mock.calls[1][0]).toEqual({
    ...preview.mock.calls[0][0],
    increase: { fromMiB: 64, toMiB: 256 },
  });
  expect((await read()).renderLimit).toEqual({ adjustable: false, resource: "fixed" });
  expect(document.querySelector(review + ' button[aria-haspopup="dialog"]')).toBeNull();
  expect(await open()).toEqual({ status: "review_changed" });
  expect(document.querySelector(review + " .primary").textContent).toBe("Retry preview");
  await click(review + " .primary");
  expect(preview.mock.calls[2]).toEqual(preview.mock.calls[0]);
  expect(document.querySelector(review + " video")).toBeTruthy();
  const after = await read();
  expect(after.renderLimit).toBeUndefined();
  expect(after.revision).toBe(revision);
  expect(await open()).toEqual({ status: "review_changed" });
  expect(elicit).toHaveBeenCalledTimes(3);
});

it("requires a render preview for compositions even in direct mode", async () => {
  const { read, call } = await openEditor();
  await access("This session");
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
  await vi.waitFor(() => {
    expect(document.querySelector("dialog video")?.src).toContain("/animation/");
  });
  expect(document.querySelector("dialog").textContent).toContain("Replace timeline");
  await click("dialog .row button.soft");
  expect((await read()).revision).toBe(sequenceRevision);
});

it("opens cut review without elicitation and leaves application to the person even in direct mode", async () => {
  const { read, call, send } = await openEditor();
  await access("This session");
  const original = await read();
  pending(await call("review_cuts", { revision: original.revision, clipId: "c1" }));
  await vi.waitFor(() => expect(document.querySelectorAll(".cut-item")).toHaveLength(2));
  const control = async (action, args = {}) => {
    const { revision, cutReview } = await read();
    const result = await call("control_cut_review", {
      revision,
      batchId: cutReview.batchId,
      action,
      ...args,
    });
    expect(result.isError, result.content[0].text).toBeFalsy();
    return JSON.parse(result.content[0].text);
  };
  expect(await control("inspect", { cut: 2 })).toMatchObject({
    start: 490,
    end: 525,
    decision: "undecided",
  });
  expect(await control("play", { cut: 2, mode: "Original" })).toMatchObject({
    status: "playing",
    cut: 2,
  });
  expect((await read()).cutReview.current).toBe(2);
  expect(await control("apply")).toEqual({ status: "pending_review" });
  expect((await read()).clips).toEqual(original.clips);
  const batch = document.querySelector('dialog [aria-label="Batch actions"]');
  const all = document.querySelector(".cut-heading input");
  const first = document.querySelector(".cut-toggle input");
  expect(all.checked).toBe(true);
  expect(all.indeterminate).toBe(false);
  expect(first.getAttribute("aria-label")).toMatch(/^Include cut 1 at /);
  expect(document.getElementById(first.getAttribute("aria-describedby")).textContent).toContain(
    "Uncheck to keep",
  );
  expect(batch.textContent).toContain("2.17s saved");
  const before = (await read()).cutReview;
  await click(".cut-toggle input");
  expect((await read()).cutReview.current).toBe(2);
  expect(first.checked).toBe(false);
  expect(all.indeterminate).toBe(true);
  expect(batch.querySelector(".primary").textContent).toBe("Apply 1 cut");
  expect(batch.textContent).toContain("1.17s saved");
  await click(".cut-heading input");
  expect(all.checked).toBe(true);
  expect(all.indeterminate).toBe(false);
  expect(first.checked).toBe(true);
  await click(".cut-heading input");
  expect(batch.querySelector(".primary").disabled).toBe(true);
  expect(batch.textContent).toContain("0s saved");
  expect(document.querySelector(".cut-queue li:last-child").textContent).toContain("Kept");
  await click(".cut-restore");
  expect(batch.querySelector(".primary").textContent).toBe("Apply 1 cut");
  expect(first.checked).toBe(false);
  expect(all.indeterminate).toBe(true);
  expect(await control("apply", { batchId: before.batchId })).toEqual({ status: "review_changed" });
  expect(await control("apply")).toEqual({ status: "pending_review" });
  expect((await read()).clips).toEqual(original.clips);
  await click(".cut-footer .primary");
  expect(document.querySelector("dialog")).toBeNull();
  expect((await read()).duration).toBe(original.duration - 35);
  await send("undo");
  expect((await read()).clips).toEqual(original.clips);
});

it("keeps focus and shortcuts working on every cut review control", async () => {
  const { read, call } = await openEditor();
  pending(await call("review_cuts", { revision: (await read()).revision, clipId: "c1" }));
  await vi.waitFor(() => expect(document.querySelectorAll(".cut-item")).toHaveLength(2));
  const dialog = document.querySelector("dialog");
  const doc = dialog.ownerDocument;
  const current = () =>
    String(dialog.querySelector(".cut-queue [aria-current=true]").parentElement.value);
  const find = (label) =>
    Array.from(dialog.querySelectorAll(".cut-review button")).find(
      (button) => button.textContent === label,
    );
  const press = async (key) => {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    await act(async () => doc.activeElement.dispatchEvent(event));
    return event.defaultPrevented;
  };
  const activate = async (element) => {
    element.focus();
    await act(async () => element.click());
    expect(doc.activeElement).toBe(element);
  };

  // Restarting the example must not replace the button that was pressed.
  const tabStops = () =>
    Array.from(dialog.querySelectorAll(".cut-queue li :is(input,button)")).filter(
      (n) => n.tabIndex === 0,
    );
  expect(tabStops()).toHaveLength(2);
  await activate(find("Original"));
  expect(find("Original").getAttribute("aria-pressed")).toBe("true");

  // The last cut leaves Next focusable, so the arrow keys still work.
  await activate(find("Next"));
  expect(current()).toBe("2");
  expect(find("Next").getAttribute("aria-disabled")).toBe("true");
  await activate(find("Next"));
  expect(current()).toBe("2");
  await press("ArrowLeft");
  expect(current()).toBe("1");

  // Space belongs to the checkbox. Shortcuts follow the focused row.
  const second = document.querySelectorAll(".cut-toggle input")[1];
  await activate(second);
  expect(second.checked).toBe(false);
  expect(await press(" ")).toBe(false);
  await press("c");
  expect(second.checked).toBe(true);
  expect(current()).toBe("2");
  expect(await press("ArrowLeft")).toBe(true);
  expect(current()).toBe("1");
  expect(document.activeElement).toBe(document.querySelector(".cut-toggle input"));
  await press("End");
  expect(current()).toBe("2");
  expect(tabStops()[0]).toBe(second);
  await press("Home");
  expect(current()).toBe("1");
  await activate(document.querySelector(".cut-heading input"));
  await act(async () => document.querySelector(".cut-skip").click());
  expect(document.activeElement.textContent).toBe("Cancel");
});

it("reviews manual splits without a scan, project change or extra undo step", async () => {
  const { read, send } = await openEditor();
  const original = await read();
  expect(document.querySelector(".cut-trigger").getAttribute("aria-disabled")).toBe("true");
  await click(".cut-trigger");
  await send("timelineCuts");
  expect(document.querySelector("dialog")).toBeNull();
  await click('[data-clip="c0"]');
  await send("forward");
  await send("split");
  const split = await read();
  expect(split.clips.length).toBe(original.clips.length + 1);
  expect(document.querySelectorAll(".timeline-cut-mark")).toHaveLength(1);
  await click(".cut-trigger");
  await vi.waitFor(() =>
    expect(document.querySelector(".mark-reviewed")?.textContent).toBe("Mark reviewed"),
  );
  expect(document.querySelector(".cut-item").textContent).toContain("Split");
  expect(document.querySelector(".restore-footage")).toBeNull();
  await click(".mark-reviewed");
  await click(".cut-footer .primary");
  expect((await read()).revision).toBe(split.revision);
  await click(".cut-trigger");
  await vi.waitFor(() =>
    expect(document.querySelector(".cut-heading")?.textContent).toContain("1 of 1 reviewed"),
  );
  await click(".cut-footer .primary");
  await send("undo");
  expect((await read()).clips).toEqual(original.clips);
  expect(document.querySelector(".cut-trigger").getAttribute("aria-disabled")).toBe("true");
  await send("redo");
  expect((await read()).clips).toEqual(split.clips);
  localStorage.removeItem("clawcut.reviewedCuts:/demo");
});

const enterPrompt = async (text) => {
  const box = document.querySelector(".agent textarea");
  await act(async () => {
    box.setRangeText(text, 0, box.value.length, "end");
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

const toggleClip = (id) =>
  act(async () =>
    document
      .querySelector('[data-clip="' + id + '"]')
      .dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true })),
  );

const dialogue = {
  shared: true,
  words: ["Um,", "summary", "ahh", "done"].map((text, i) => ({
    text,
    asset: "a4",
    start: 60 + i * 30,
    end: 75 + i * 30,
    startMs: 2000 + i * 1000,
    endMs: 2500 + i * 1000,
  })),
};
it("routes transcript renames locally from Agent and MCP with matching text-only results and undo", async () => {
  const names = {
    ...dialogue,
    words: dialogue.words.map((w, i) => ({ ...w, text: ["Meta,", "metadata", "Meta", "done"][i] })),
  };
  const { read, call, send, save } = await openEditor({ dialogue: names });
  const original = await read();
  const invoke = window.desktop.invoke;
  const ask = vi.fn();
  const ipc = vi
    .spyOn(window.desktop, "invoke")
    .mockImplementation((action, args) => (action === "ask" ? ask(args) : invoke(action, args)));
  await click('[data-clip="c0"]');
  for (const prompt of [
    "rename Meta to Moota everywhere in the transcript",
    'Please replace all occurrences of "Meta" with "Moota" throughout the transcript.',
  ]) {
    const before = await read();
    await enterPrompt(prompt);
    expect(document.querySelector(".agent").textContent).toContain(
      "Correct transcript text locally",
    );
    await click(".agent .send");
    await vi.waitFor(() => expect(document.querySelector("dialog .primary")?.disabled).toBe(false));
    expect(document.querySelector("dialog").textContent).toContain("2 source words");
    expect((await read()).revision).toBe(before.revision);
    await click("dialog .primary");
    await send("save");
    expect(save.mock.calls.at(-1)[0].corrections.map((c) => c.text)).toEqual(["Moota,", "Moota"]);
    expect((await read()).clips).toEqual(original.clips);
    await send("undo");
  }
  expect(ask).not.toHaveBeenCalled();
  const pendingRequest = { search: "Meta", replacement: "Moota", scope: "timeline" };
  pending(
    await call("correct_transcript", { revision: (await read()).revision, ...pendingRequest }),
  );
  await vi.waitFor(() => expect(document.querySelector("dialog .primary")?.disabled).toBe(false));
  await click("dialog .primary");
  await send("save");
  expect(save.mock.calls.at(-1)[0].corrections.map((c) => c.text)).toEqual(["Moota,", "Moota"]);
  await send("undo");
  await access("This session");
  const result = await call("correct_transcript", {
    revision: (await read()).revision,
    ...pendingRequest,
  });
  expect(JSON.parse(result.content[0].text)).toEqual({ status: "applied", count: 2 });
  expect(document.querySelector("dialog")).toBeNull();
  expect((await read()).clips).toEqual(original.clips);
  await send("undo");
  await send("save");
  expect(save.mock.calls.at(-1)[0].corrections ?? []).toEqual([]);
  ipc.mockRestore();
});

it("requires transcript access and invalidates a pending text correction when sharing is revoked", async () => {
  const { read, call, updateSpeech } = await openEditor({
    dialogue: { ...dialogue, shared: false },
  });
  const original = await read();
  const request = { search: "summary", replacement: "overview" };
  expect(
    (await call("correct_transcript", { revision: original.revision, ...request })).isError,
  ).toBe(true);
  await act(async () => updateSpeech({ shared: true }));
  pending(await call("correct_transcript", { revision: (await read()).revision, ...request }));
  await vi.waitFor(() => expect(document.querySelector("dialog .primary")?.disabled).toBe(false));
  await act(async () => updateSpeech({ shared: false }));
  expect(document.querySelector("dialog")).toBeNull();
  expect(document.querySelector('[role="alert"]').textContent).toContain("access changed");
  expect((await read()).revision).toBe(original.revision);
});
it("offers one-word or explicit whole-token corrections in the transcript with one undo and no media changes", async () => {
  const names = {
    ...dialogue,
    shared: false,
    words: dialogue.words.map((w, i) => ({ ...w, text: ["Meta,", "metadata", "Meta", "done"][i] })),
  };
  const { read, send, save } = await openEditor({ dialogue: names });
  const original = await read();
  await click(".script-tab");
  await vi.waitFor(() => expect(document.querySelectorAll("[data-word]")).toHaveLength(4));
  for (const all of [false, true]) {
    await click('[data-word="0"]');
    await transcriptAction("Correct text");
    const field = document.querySelector('.script-editor input[name="word"]');
    expect(document.activeElement).toBe(field);
    expect(field.value).toBe("Meta,");
    const checkbox = document.querySelector('.script-editor input[type="checkbox"]');
    expect(checkbox.checked).toBe(false);
    expect(checkbox.closest("label").textContent).toContain("All matches in transcript (2)");
    // Select-all and Backspace stay ordinary text-field operations here.
    await press("a", { metaKey: true });
    expect(document.querySelectorAll('[data-word][aria-pressed="true"]')).toHaveLength(1);
    field.value = "Moota";
    if (all) {
      await act(async () => checkbox.click());
    }
    await transcriptAction("Save text");
    await send("save");
    const corrections = save.mock.calls.at(-1)[0].corrections;
    expect(corrections.map((c) => c.text)).toEqual(all ? ["Moota,", "Moota"] : ["Moota"]);
    expect((await read()).clips).toEqual(original.clips);
    await send("undo");
    await send("save");
    expect(save.mock.calls.at(-1)[0].corrections ?? []).toEqual([]);
    await vi.waitFor(() =>
      expect(document.querySelector('[data-word="0"]').textContent).toBe("Meta,"),
    );
  }
});

it("finds fillers within the selected passage or the explicitly chosen whole transcript without deleting the passage", async () => {
  const { read } = await openEditor({ dialogue });
  const original = await read();
  await click(".script-tab");
  await vi.waitFor(() => expect(document.querySelectorAll("[data-word]")).toHaveLength(4));
  await click('[data-word="0"]');
  await press("ArrowRight", { shiftKey: true });
  const scope = document.querySelector('[aria-label="Filler search scope"]');
  expect(scope.value).toBe("selection");
  await transcriptAction("Find fillers");
  await vi.waitFor(() =>
    expect(document.querySelectorAll('.cut-queue li input[type="checkbox"]')).toHaveLength(1),
  );
  expect(document.querySelector("dialog").textContent).toContain("Selected passage");
  expect(document.querySelector("dialog").textContent).toContain("0.50s");
  expect((await read()).revision).toBe(original.revision);
  await escapeDialog("dialog");
  await click('dialog[aria-label="Leave cut review?"] .soft');
  await act(async () => {
    scope.value = "timeline";
    scope.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await transcriptAction("Find fillers");
  await vi.waitFor(() =>
    expect(document.querySelectorAll('.cut-queue li input[type="checkbox"]')).toHaveLength(2),
  );
  expect(document.querySelector("dialog").textContent).toContain("Whole timeline");
  expect((await read()).revision).toBe(original.revision);
});
it("opens transcript editing for a silent timeline and explains how to add speech without changing the cut", async () => {
  const { read, send, updateSpeech } = await openEditor({ dialogue: { ...dialogue, words: [] } });
  const before = await read();
  await act(async () => updateSpeech({ status: "idle", total: 0, done: 0, sources: 0, ready: 0 }));
  await click('[aria-label="Collapse Project panel"]');
  await send("editTranscript");
  await vi.waitFor(() =>
    expect(document.querySelector(".script-editor")?.textContent).toContain(
      "No speech on the timeline yet",
    ),
  );
  expect(document.querySelector('[aria-label="Collapse Project panel"]')).toBeTruthy();
  expect(document.querySelector(".script-tab span")?.textContent).toBe("Transcript");
  expect(document.querySelector(".script-editor")?.textContent).toContain(
    "Add a recording with speech or a voice track",
  );
  expect(document.querySelector(".script-editor")?.textContent).not.toContain(
    "Delete opens a review",
  );
  expect(document.querySelector("dialog")).toBeNull();
  await act(async () =>
    Array.from(document.querySelectorAll(".script-editor button"))
      .find((b) => b.textContent === "Show assets")
      .click(),
  );
  expect(document.querySelector(".library-foot")).toBeTruthy();
  expect((await read()).revision).toBe(before.revision);
});
it("reviews the same filler cuts from Agent, transcript and real stdio before one undoable apply", async () => {
  const { read, send, call } = await openEditor({ dialogue });
  const before = await read();
  const pendingCuts = async () => {
    await vi.waitFor(() =>
      expect(document.querySelectorAll('.cut-queue li input[type="checkbox"]')).toHaveLength(2),
    );
    expect((await read()).revision).toBe(before.revision);
    expect(document.querySelector('dialog input[aria-label^="Include cut 1 at"]').checked).toBe(
      true,
    );
  };
  await enterPrompt("Remove ums and ahhs.");
  await click(".agent .send");
  await pendingCuts();
  expect(document.querySelector('dialog input[aria-label^="Include cut 2 at"]').checked).toBe(true);
  await escapeDialog("dialog");
  await click('dialog[aria-label="Leave cut review?"] .soft');
  await click(".script-tab");
  await vi.waitFor(() => expect(document.querySelectorAll("[data-word]")).toHaveLength(4));
  await click(".script-editor .soft");
  await pendingCuts();
  expect(document.querySelector('dialog input[aria-label^="Include cut 2 at"]').checked).toBe(
    false,
  );
  await escapeDialog("dialog");
  await click('dialog[aria-label="Leave cut review?"] .soft');
  await access("This session");
  pending(
    await call("review_transcript", { revision: (await read()).revision, fillers: ["um", "ah"] }),
  );
  await pendingCuts();
  await click('dialog button[aria-label="Move start one frame later"]');
  await click('dialog input[aria-label^="Include cut 2 at"]');
  expect((await read()).revision).toBe(before.revision);
  await click("dialog .primary");
  const after = await read();
  expect(after.duration).toBe(before.duration - 14);
  expect(after.playhead).toBe(61);
  await send("undo");
  expect((await read()).clips).toEqual(before.clips);
  await send("redo");
  expect((await read()).clips).toEqual(after.clips);
});
it("withdraws a direct transcript review on revocation before the person applies it", async () => {
  const { call, read, updateSpeech } = await openEditor({ dialogue });
  await access("This session");
  const before = await read();
  pending(await call("review_transcript", { revision: before.revision, search: "summary" }));
  await vi.waitFor(() => expect(document.querySelector("dialog .primary")).toBeTruthy());
  await act(async () => updateSpeech({ shared: false }));
  expect(document.querySelector("dialog .primary")).toBeNull();
  expect(document.querySelector("dialog").textContent).toContain("access changed");
  expect((await read()).revision).toBe(before.revision);
});
it("keeps transcript cuts private and separates text corrections from editing the timeline", async () => {
  const { read, call, send, save } = await openEditor({ dialogue: { ...dialogue, shared: false } });
  const before = await read();
  expect((await call("review_transcript", { revision: before.revision })).isError).toBe(true);
  await click(".script-tab");
  await vi.waitFor(() => expect(document.querySelectorAll("[data-word]")).toHaveLength(4));
  await click('[data-word="1"]');
  expect((await read()).playhead).toBe(90);
  const panel = document.querySelector(".script-editor");
  const button = (title) =>
    act(async () =>
      Array.from(panel.querySelectorAll("button"))
        .find((b) => b.textContent === title)
        .click(),
    );
  await button("Correct text");
  const input = document.querySelector(".script-editor input");
  input.value = "Pulumi";
  await button("Save text");
  await send("save");
  expect(save.mock.calls.at(-1)[0].corrections[0].text).toBe("Pulumi");
  const current = await read();
  expect(current.clips).toEqual(before.clips);
  expect(JSON.stringify(current)).not.toContain("Pulumi");
  await click('[data-word="1"]');
  const key = async (key, shiftKey = false) =>
    act(async () =>
      panel
        .querySelector('[data-word="1"]')
        .dispatchEvent(
          new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true }),
        ),
    );
  await key("ArrowRight", true);
  expect(document.querySelectorAll('[data-word][aria-pressed="true"]')).toHaveLength(2);
  expect(document.querySelector(".transcript-range")).toBeTruthy();
  await key("Delete");
  expect(document.querySelector("dialog")).toBeNull();
  expect((await read()).duration).toBe(before.duration - 45);
  await vi.waitFor(() => expect(document.querySelectorAll("[data-word]")).toHaveLength(2));
  expect(document.querySelectorAll('[data-word][aria-pressed="true"]')).toHaveLength(0);
  expect(document.activeElement).toBe(document.querySelector('[data-word="1"]'));
  await act(async () =>
    document.activeElement.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Delete", bubbles: true, cancelable: true }),
    ),
  );
  expect(document.querySelector("dialog")).toBeNull();
  expect((await read()).duration).toBe(before.duration - 60);
  await send("undo");
  expect((await read()).duration).toBe(before.duration - 45);
  await send("undo");
  expect((await read()).clips).toEqual(current.clips);
  await send("redo");
  expect((await read()).duration).toBe(before.duration - 45);
});

it("deletes a dragged transcript passage from panel focus and keeps a cursor for Backspace", async () => {
  const { read, send } = await openEditor({ dialogue });
  const before = await read();
  await click(".script-tab");
  await vi.waitFor(() => expect(document.querySelectorAll("[data-word]")).toHaveLength(4));
  await act(async () =>
    document
      .querySelector('[data-word="2"]')
      .dispatchEvent(new MouseEvent("mousedown", { button: 0, buttons: 1, bubbles: true })),
  );
  await act(async () =>
    document
      .querySelector('[data-word="1"]')
      .dispatchEvent(new MouseEvent("mouseover", { buttons: 1, bubbles: true })),
  );
  expect(document.querySelectorAll('[data-word][aria-pressed="true"]')).toHaveLength(2);
  expect(document.querySelector(".transcript-range")).toBeTruthy();
  await act(async () => document.querySelector(".script-editor").focus());
  await press("Delete");
  expect((await read()).duration).toBe(before.duration - 45);
  await vi.waitFor(() => expect(document.querySelectorAll("[data-word]")).toHaveLength(2));
  expect(document.querySelector("dialog")).toBeNull();
  await press("Backspace");
  expect((await read()).duration).toBe(before.duration - 60);
  await vi.waitFor(() => expect(document.querySelectorAll("[data-word]")).toHaveLength(1));
  await press("Backspace");
  expect((await read()).duration).toBe(before.duration - 60);
  await press("Delete");
  expect((await read()).duration).toBe(before.duration - 75);
  await vi.waitFor(() => expect(document.querySelectorAll("[data-word]")).toHaveLength(0));
  expect(document.activeElement.closest(".script-editor")).toBeTruthy();
  await send("undo");
  await send("undo");
  await send("undo");
  expect((await read()).clips).toEqual(before.clips);
});

it("selects by rendered line, copies just the selected transcript and scopes select-all beyond the visible page", async () => {
  const long = {
    ...dialogue,
    words: Array.from({ length: 220 }, (_, i) => ({
      asset: "a4",
      text: "word" + i,
      start: i * 4,
      end: i * 4 + 3,
      startMs: Math.round((i * 400) / 3),
      endMs: Math.round(((i * 4 + 3) * 100) / 3),
    })),
  };
  const { read, send } = await openEditor({ dialogue: long });
  const original = await read();
  await click(".script-tab");
  await vi.waitFor(() =>
    expect(document.querySelectorAll("[data-word]").length).toBeGreaterThan(0),
  );
  expect(document.querySelectorAll("[data-word]").length).toBeLessThan(220);
  const bounds = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockImplementation(function () {
      const i = Number(this.dataset.word ?? 0);
      return {
        x: (i % 2) * 80,
        y: Math.floor(i / 2) * 24,
        left: (i % 2) * 80,
        top: Math.floor(i / 2) * 24,
        width: 70,
        height: 20,
      };
    });
  const lines = vi.spyOn(HTMLElement.prototype, "getClientRects").mockImplementation(function () {
    return [this.getBoundingClientRect()];
  });
  await click('[data-word="0"]');
  await press("ArrowDown", { shiftKey: true });
  expect(document.querySelectorAll('[data-word][aria-pressed="true"]')).toHaveLength(3);
  await press("ArrowDown", { shiftKey: true });
  expect(document.querySelectorAll('[data-word][aria-pressed="true"]')).toHaveLength(5);
  await press("ArrowUp", { shiftKey: true });
  expect(document.querySelectorAll('[data-word][aria-pressed="true"]')).toHaveLength(3);
  const copy = new Event("copy", { bubbles: true, cancelable: true });
  const setData = vi.fn();
  Object.defineProperty(copy, "clipboardData", { value: { setData } });
  await act(async () => document.activeElement.dispatchEvent(copy));
  expect(setData).toHaveBeenCalledWith("text/plain", "word0 word1 word2");
  expect(copy.defaultPrevented).toBe(true);
  await press("a", { metaKey: true });
  expect(document.activeElement).toBe(document.querySelector('[data-word="219"]'));
  await press("a", { metaKey: true });
  expect(document.activeElement).toBe(document.querySelector('[data-word="219"]'));
  await press("ArrowRight", { shiftKey: true });
  expect(document.activeElement).toBe(document.querySelector('[data-word="219"]'));
  expect(document.querySelector(".script-editor [role=status]").textContent).toContain(
    "00:00:29:09",
  );
  expect((await read()).revision).toBe(original.revision);
  await press("Delete");
  expect(document.querySelector("dialog")).toBeNull();
  expect((await read()).duration).toBe(original.duration - 879);
  await vi.waitFor(() => expect(document.querySelectorAll("[data-word]")).toHaveLength(0));
  await send("undo");
  expect((await read()).clips).toEqual(original.clips);
  await vi.waitFor(() => expect(document.querySelector('[data-word="0"]')).toBeTruthy());
  await click('[data-word="0"]');
  await press("a", { ctrlKey: true });
  expect(document.activeElement).toBe(document.querySelector('[data-word="219"]'));
  await press("Home", { ctrlKey: true });
  expect(document.activeElement).toBe(document.querySelector('[data-word="0"]'));
  expect(document.querySelectorAll('[data-word][aria-pressed="true"]')).toHaveLength(0);
  await press("ArrowRight", { shiftKey: true });
  expect(document.querySelectorAll('[data-word][aria-pressed="true"]')).toHaveLength(1);
  await press("End", { ctrlKey: true });
  expect(document.activeElement.classList.contains("script-caret")).toBe(true);
  expect((await read()).clips).toEqual(original.clips);
  lines.mockRestore();
  bounds.mockRestore();
});

it("gives Agent and MCP the same review scope when selection changes during drafting", async () => {
  const { read, project } = await openEditor();
  const initial = await read();
  const invoke = window.desktop.invoke;
  const ask = vi.fn(() => ({ answer: "Review complete.", edits: [] }));
  const ipc = vi
    .spyOn(window.desktop, "invoke")
    .mockImplementation(async (action, input) =>
      action === "ask" ? ask(input) : invoke(action, input),
    );

  async function compareScope(clipIds) {
    const state = await read();
    const expected = clipIds ? { kind: "selection", clipIds } : { kind: "timeline" };
    expect(state.reviewScope).toEqual(expected);
    expect(state.revision).toBe(initial.revision);
    const question = document.querySelector(".agent textarea").value;
    expect(document.querySelector(".agent").textContent).not.toContain("Custom edit");
    await click(".agent .send");
    await vi.waitFor(() => expect(ask).toHaveBeenCalledOnce());
    const request = ask.mock.calls[0][0];
    const prompt = JSON.parse(request.prompt);
    expect(prompt.question).toBe(question);
    expect(prompt.reviewScope).toEqual(state.reviewScope);
    expect(prompt.playhead).toBe(state.playhead);
    expect(prompt.selected).toBe(state.selected);
    for (const context of [prompt, state]) {
      expect(context.clips.map((clip) => clip.id)).toEqual(project.clips.map((clip) => clip.id));
    }
    ask.mockClear();
    return state;
  }

  try {
    await enterPrompt("Review the pacing.");
    await click('[data-clip="c0"]');
    await compareScope(["c0"]);
    await enterPrompt("Check the transitions.");
    await toggleClip("c2");
    await compareScope(["c0", "c2"]);
    await enterPrompt("Remove repeated takes from the video.");
    await toggleClip("c0");
    await toggleClip("c2");
    const cleared = await compareScope();
    expect(cleared.selected).toBeUndefined();
    expect(cleared.playhead).toBeGreaterThan(0);
    await enterPrompt("Review the narration.");
    await click('[data-clip="c4"]');
    await compareScope(["c4"]);
    expect((await read()).clips).toEqual(initial.clips);
  } finally {
    ipc.mockRestore();
  }
});

it("offers a local timeline review from Agent and keeps the original batch when selection moves", async () => {
  const { read, send, home, project } = await openEditor();
  project.assets[0].audio = true;
  await fs.writeFile(path.join(home, "project.json"), JSON.stringify(project));
  await send("open");
  const original = await read();
  expect(original.selected).toBeUndefined();
  expect(original.reviewScope).toEqual({ kind: "timeline" });
  const panel = document.querySelector(".agent");
  for (const question of [
    "Remove dead air from the video.",
    "Remove false starts from the video.",
  ]) {
    await enterPrompt(question);
    expect(panel.textContent).not.toContain("Custom edit");
    expect(panel.textContent).not.toContain("No model request");
  }
  await enterPrompt("Find pauses");
  expect(panel.textContent).toContain("Find pauses locally across the video timeline");
  expect(panel.textContent).not.toContain("Custom edit");
  await click(".agent .send");
  await vi.waitFor(() =>
    expect(document.querySelector(".proposal .primary")?.textContent).toBe("Review 4 cuts"),
  );
  await click('[data-clip="c1"]');
  await click(".proposal .primary");
  await vi.waitFor(() => expect(document.querySelectorAll(".cut-toggle")).toHaveLength(4));
  expect((await read()).revision).toBe(original.revision);
  expect(document.querySelectorAll(".cut-item")[2].textContent).toContain("00:00:13:10");
  await click(".cut-toggle input");
  await click(".cut-footer .primary");
  expect((await read()).duration).toBe(original.duration - 100);
  await send("undo");
  expect((await read()).clips).toEqual(original.clips);
});

it("uses the live selection for MCP without a clip ID and supports multiple selected clips", async () => {
  const { read, call, project, home, send } = await openEditor();
  project.assets[0].audio = true;
  project.assets[2].audio = true;
  await fs.writeFile(path.join(home, "project.json"), JSON.stringify(project));
  await send("open");
  await click('[data-clip="c1"]');
  await toggleClip("c2");
  const before = await read();
  expect(before.reviewScope.kind).toBe("selection");
  expect(before.reviewScope.clipIds.toSorted()).toEqual(["c1", "c2"]);
  pending(await call("review_cuts", { revision: before.revision, includeEdges: true }));
  await vi.waitFor(() => expect(document.querySelectorAll(".cut-item")).toHaveLength(4));
  const { revision, cutReview } = await read();
  expect(cutReview.clipId).toBe("c1");
  const result = await call("control_cut_review", {
    revision,
    batchId: cutReview.batchId,
    action: "inspect",
    cut: 3,
  });
  expect(JSON.parse(result.content[0].text)).toMatchObject({ start: 640, end: 670 });
  expect((await read()).clips).toEqual(before.clips);
});

it("rejects a default MCP scan if the selection changes during confirmation", async () => {
  const elicit = vi.fn(async () => {
    await click('[data-clip="c1"]');
    return { action: "accept", content: { choice: "Apply 2 cuts" } };
  });
  const { read, call } = await openEditor({ elicit });
  const before = await read();
  const result = await call("review_cuts", { revision: before.revision });
  expect(elicit).toHaveBeenCalledOnce();
  expect(result.isError).toBe(true);
  expect((await read()).clips).toEqual(before.clips);
});
it("opens only applied cuts from Agent or MCP and keeps pause scans separate", async () => {
  const { read, call, send } = await openEditor();
  const initial = await read();
  const ask = async (text) => {
    await enterPrompt(text);
    await click(".agent .send");
  };
  const openCuts = async () =>
    call("request_action", { revision: (await read()).revision, action: "timelineCuts" });
  expect((await openCuts()).isError).toBe(true);
  await ask("Review cuts");
  expect(document.querySelector(".agent").textContent).toContain("No timeline cuts to review");
  expect(document.querySelector("dialog")).toBeNull();
  await click('[data-clip="c1"]');
  await ask("Find pauses");
  await vi.waitFor(() =>
    expect(document.querySelector(".proposal .primary")?.textContent).toBe("Review 2 cuts"),
  );
  await click(".proposal .primary");
  await vi.waitFor(() => expect(document.querySelectorAll(".cut-toggle")).toHaveLength(2));
  expect((await read()).revision).toBe(initial.revision);
  await click(".cut-footer .primary");
  const applied = await read();
  expect(applied.duration).toBe(initial.duration - 65);
  await ask("Review cuts");
  await vi.waitFor(() => expect(document.querySelectorAll(".timeline-cut-item")).toHaveLength(2));
  expect(document.querySelector(".cut-toggle")).toBeNull();
  await click(".cut-footer .primary");
  pending(await openCuts());
  await click("dialog .primary");
  await vi.waitFor(() => expect(document.querySelectorAll(".timeline-cut-item")).toHaveLength(2));
  await click(".cut-footer .primary");
  expect((await read()).revision).toBe(applied.revision);
  await send("undo");
  expect((await read()).clips).toEqual(initial.clips);
  await send("redo");
  expect((await read()).clips).toEqual(applied.clips);
});

it("distinguishes pending pause removals from applied joins and restores one as an undoable edit", async () => {
  const { read, send } = await openEditor();
  const original = await read();
  await click('[data-clip="c1"]');
  await click(".pause-trigger");
  await vi.waitFor(() => expect(document.querySelectorAll(".cut-item")).toHaveLength(2));
  expect((await read()).revision).toBe(original.revision);
  await click(".cut-footer .primary");
  const applied = await read();
  expect(applied.duration).toBe(original.duration - 65);
  await click(".cut-trigger");
  await vi.waitFor(() =>
    expect(document.querySelector(".restore-footage")?.textContent).toContain("Restore 1s"),
  );
  await click(".cut-options button:nth-child(2)");
  expect(document.querySelector("dialog").textContent).toContain("Preview with footage restored");
  expect((await read()).revision).toBe(applied.revision);
  await click(".cut-options button:last-child");
  expect(document.querySelector("dialog").textContent).toContain("Playing skipped source footage");
  await click(".restore-footage");
  expect((await read()).duration).toBe(original.duration - 35);
  await vi.waitFor(() => expect(document.querySelector(".undo-restore")).toBeTruthy());
  expect(document.querySelector(".timeline-cut-item[aria-current]").textContent).toContain("Split");
  await click(".undo-restore");
  await vi.waitFor(() => expect(document.querySelector(".restore-footage")).toBeTruthy());
  const row = document.querySelector(".timeline-cut-item");
  row.focus();
  await act(async () =>
    row.dispatchEvent(new KeyboardEvent("keydown", { key: "m", bubbles: true, cancelable: true })),
  );
  const active = document.querySelector(".timeline-cut-item[aria-current]");
  expect(active.parentElement.value).toBe(2);
  expect(document.activeElement).toBe(active);
  expect(row.textContent).toContain("Reviewed");
  expect(document.querySelectorAll(".timeline-cut-item[tabindex='0']")).toHaveLength(1);
  localStorage.removeItem("clawcut.reviewedCuts:/demo");
  expect(document.querySelector(".undo-restore")).toBeNull();
  expect((await read()).clips).toEqual(applied.clips);
  await click(".cut-footer .primary");
  await send("redo");
  expect((await read()).duration).toBe(original.duration - 35);
  await send("undo");
  expect((await read()).clips).toEqual(applied.clips);
});

it("confirms every exit from cut review and preserves choices when staying", async () => {
  const { read, call } = await openEditor();
  const original = await read();
  pending(await call("review_cuts", { revision: original.revision, clipId: "c1" }));
  await vi.waitFor(() => expect(document.querySelectorAll(".cut-item")).toHaveLength(2));
  const outer = 'dialog[aria-label="Review suggested pauses"]';
  const prompt = 'dialog[aria-label="Leave cut review?"]';
  const batch = (await read()).cutReview;
  await click(".cut-footer .soft");
  expect(document.querySelector(prompt).textContent).not.toContain("discards");
  expect(document.activeElement.textContent).toBe("Keep reviewing");
  expect((await read()).cutReview).toBeUndefined();
  await click(prompt + " .primary");
  expect((await read()).cutReview.batchId).not.toBe(batch.batchId);
  await click(".cut-toggle input");
  await escapeDialog(outer);
  expect(document.querySelector(prompt).textContent).toContain("discards your cut choices");
  await escapeDialog(prompt);
  expect(document.querySelector(prompt)).toBeNull();
  expect(document.querySelector(".cut-toggle input").checked).toBe(false);
  await click(".cut-heading input");
  await click(".cut-toggle input");
  await click(".cut-restore");
  expect(document.querySelector(".cut-toggle input").checked).toBe(false);
  await click(outer + ' button[aria-label="Close"]');
  await click(prompt + " .soft");
  expect(document.querySelector("dialog")).toBeNull();
  expect((await read()).clips).toEqual(original.clips);
});

it("intercepts repeated Escape before Chromium can close either review dialog", async () => {
  const { read, call } = await openEditor();
  const original = await read();
  pending(await call("review_cuts", { revision: original.revision, clipId: "c1" }));
  await vi.waitFor(() => expect(document.querySelectorAll(".cut-item")).toHaveLength(2));
  await click(".cut-toggle input");
  for (const repeat of [false, true, false, false, true, false, false, false]) {
    const dialogs = Array.from(document.querySelectorAll("dialog"));
    const key = new KeyboardEvent("keydown", {
      key: "Escape",
      repeat,
      bubbles: true,
      cancelable: true,
    });
    await act(async () => dialogs.at(-1).querySelector("button").dispatchEvent(key));
    expect(key.defaultPrevented).toBe(true);
    expect(document.querySelectorAll("dialog")).toHaveLength(
      repeat ? dialogs.length : 3 - dialogs.length,
    );
    expect(document.querySelector(".cut-toggle input").checked).toBe(false);
  }
  expect((await read()).revision).toBe(original.revision);
});

it("describes long batches in minutes and seconds in the confirmation form", () => {
  expect(cutForm({ included: 90, removedFrames: 3630 }).message).toContain("2 minutes 1 second");
  expect(cutForm({ included: 42, removedFrames: 1800 }).message).toContain("1 minute.");
});

it("tells the client why a pause scan failed without exposing other errors", async () => {
  const scan = vi
    .fn()
    .mockRejectedValueOnce(new PauseScanError("No audio stream was found."))
    .mockRejectedValueOnce(Error("/private/media.mp4"));
  const { read, call } = await openEditor({ elicit: vi.fn(), scan });
  const attempt = async () =>
    call("review_cuts", { revision: (await read()).revision, clipId: "c1" });
  const known = await attempt();
  expect(known.isError).toBe(true);
  expect(known.content[0].text).toBe("No audio stream was found.");
  const unknown = await attempt();
  expect(unknown.isError).toBe(true);
  expect(unknown.content[0].text).toContain("Editor unavailable");
});

it("opens cut review if a client advertises forms but has no handler", async () => {
  const elicit = vi.fn().mockRejectedValue(new McpError(ErrorCode.MethodNotFound, "Unsupported"));
  const { read, call } = await openEditor({ elicit });
  const initial = await read();
  pending(await call("review_cuts", { revision: initial.revision, clipId: "c1" }));
  expect((await read()).revision).toBe(initial.revision);
  expect(document.querySelectorAll(".cut-item")).toHaveLength(2);
});

it("elicits a cut selection before opening review and asks again for the included batch", async () => {
  const elicit = vi
    .fn()
    .mockResolvedValueOnce({ action: "accept", content: { choice: "Review in Clawcut" } })
    .mockResolvedValueOnce({ action: "accept", content: { choice: "Apply 1 cut" } });
  const { read, call, send } = await openEditor({ elicit });
  const initial = await read();
  const result = await call("review_cuts", { revision: initial.revision, clipId: "c1" });
  expect(JSON.parse(result.content[0].text)).toEqual({
    status: "pending_review",
    count: 2,
    removedFrames: 65,
  });
  expect(elicit.mock.calls[0][0].params).toMatchObject({
    message: expect.stringContaining("2.17 seconds"),
    requestedSchema: {
      properties: {
        choice: { enum: ["Review in Clawcut", "Apply 2 cuts"], default: "Review in Clawcut" },
      },
    },
  });
  await click(".cut-toggle input");
  const { revision, cutReview } = await read();
  expect(cutReview.included).toBe(1);
  const apply = await call("control_cut_review", {
    revision,
    batchId: cutReview.batchId,
    action: "apply",
  });
  expect(JSON.parse(apply.content[0].text)).toEqual({
    status: "applied",
    count: 1,
    removedFrames: 35,
  });
  expect(elicit.mock.calls[1][0].params.requestedSchema.properties.choice.enum).toEqual([
    "Review in Clawcut",
    "Apply 1 cut",
  ]);
  expect((await read()).duration).toBe(initial.duration - 35);
  await send("undo");
  expect((await read()).clips).toEqual(initial.clips);
});

it("applies exactly the elicited scan and respects decline and cancellation in direct mode", async () => {
  const elicit = vi
    .fn()
    .mockResolvedValueOnce({ action: "decline" })
    .mockResolvedValueOnce({ action: "cancel" })
    .mockResolvedValueOnce({ action: "accept", content: { choice: "Apply 2 cuts" } });
  const { read, call, send } = await openEditor({ elicit });
  await access("This session");
  const initial = await read();
  const scan = async () => {
    const result = await call("review_cuts", { revision: (await read()).revision, clipId: "c1" });
    return JSON.parse(result.content[0].text);
  };
  expect(await scan()).toEqual({ status: "cancelled" });
  expect(await scan()).toEqual({ status: "cancelled" });
  expect((await read()).revision).toBe(initial.revision);
  expect(await scan()).toEqual({ status: "applied", count: 2, removedFrames: 65 });
  expect(document.querySelector("dialog")).toBeNull();
  expect((await read()).duration).toBe(initial.duration - 65);
  await send("undo");
  expect((await read()).clips).toEqual(initial.clips);
});

it("compares custom clip edits before replacing the source in direct mode", async () => {
  const { read, call, send } = await openEditor();
  const initial = await read();
  await access("This session");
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
  await vi.waitFor(() => {
    expect(document.querySelector("dialog .opening-comparison img")).toBeTruthy();
    expect(document.querySelector("dialog .primary").disabled).toBe(false);
  });
  expect((await read()).clips[1].asset).toBe("a1");
  await click("dialog .primary");
  expect((await read()).clips[1].asset).toBe("rendered");
  expect((await read()).direct).toBe(true);
  await send("undo");
  expect((await read()).clips).toEqual(initial.clips);
});

it("commits direct edits before the next read and still reviews duration warnings", async () => {
  const { read, call, propose, send, seek } = await openEditor();
  const initial = await read();
  // Only the editor can grant direct control. The same revision, validation
  // and undo rules apply, even for two calls without a React render delay.
  pending(await seek());
  await click("dialog .soft.w-full");
  expect((await read()).direct).toBe(true);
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
  expectReadRequired(await propose(beforeDirect.revision));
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
});

it.runIf(live)(
  "reviews a live OpenClaw proposal and keeps a follow-up discussion read only",
  async () => {
    const { read, send, log } = await openEditor({ withAgent: true });
    const initial = await read();
    await access("This session");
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
          expect(log.entries.filter((e) => e.event === "model.completed").length).toBe(
            completed + 1,
          );
        },
        { timeout: 145_000, interval: 250 },
      );
      // A model reply can arrive before the broker and React finish the turn.
      await vi.waitFor(
        async () => {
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
  },
  360_000,
);

it("reviews linked audio extraction and restores the original clips on undo", async () => {
  const { read, call, send } = await openEditor();
  const initial = await read();
  await access("This session");
  await access("Review");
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
  expectReadRequired(await call("extract_audio", audioInput));
  await send("undo");
  expect((await read()).clips).toEqual(initial.clips);
});

it("dismisses pending review and rejects the previous revision on project switch", async () => {
  const { read, propose, home, project, send } = await openEditor();
  pending(await propose((await read()).revision));
  const prior = await read();
  await fs.writeFile(
    path.join(home, "project.json"),
    JSON.stringify({ ...project, name: "Second", portrait: true }),
  );
  await send("open");
  await vi.waitFor(() => {
    expect(document.querySelector(".project").textContent).toContain("Second");
  });
  expect(document.querySelector("dialog")).toBeNull();
  expectStale(await propose(prior.revision));
  expect((await read()).portrait).toBe(true);
  expect((await read()).assetTarget).toMatchObject({ width: 2160, height: 3840, fps: 60 });
});

it("expires session access on reopen and blocks edits during a failed permission change", async () => {
  const { read, propose, send, seek, saveAccess, sessionId, alwaysAllowed } = await openEditor();
  await access("This session");
  const firstSession = sessionId();
  await send("open");
  await vi.waitFor(() => {
    expect(sessionId()).not.toBe(firstSession);
  });
  expect((await read()).direct).toBe(false);
  pending(await seek());
  await click("dialog .soft.w-full:last-of-type");
  expect(alwaysAllowed()).toBe(true);
  const currentId = sessionId();
  await send("open");
  await vi.waitFor(() => expect(sessionId()).not.toBe(currentId));
  expect((await read()).direct).toBe(true);
  const write = Promise.withResolvers();
  saveAccess.mockReturnValueOnce(write.promise);
  await click(toolbar);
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
  await vi.waitFor(() =>
    expect(dialog.querySelector('[role="alert"]')?.textContent).toContain("previous setting"),
  );
  await expectBusy();
  await click(".mcp-setup button[aria-pressed]:first-child");
  expect(alwaysAllowed()).toBe(false);
  await click('dialog button[aria-label="Close"]');
  expect((await read()).direct).toBe(false);
  await access("Always allow");
  expect(alwaysAllowed()).toBe(true);
  await access("This session");
  expect(alwaysAllowed()).toBe(false);
});

it("blocks direct project switches with unsaved edits and respects the native save choice", async () => {
  const { read, call, propose, send, home, createAt, beforeNew, save, newFolder } =
    await openEditor();
  await access("This session");
  const create = async (path) =>
    call("create_project", { revision: (await read()).revision, path });
  // Direct access never decides what to do with unsaved changes.
  await propose((await read()).revision);
  const dirty = await read();
  expect(dirty.unsaved).toBe(true);
  const openFolder = (revision, folder = home) => call("open_project", { revision, path: folder });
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

  expect(beforeNew).toHaveBeenCalledOnce();
  expect(newFolder).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
  expect(await read()).toEqual(dirty);
  beforeNew.mockReturnValueOnce("discard");
  await send("new");

  expect(newFolder).toHaveBeenCalledOnce();
  expect(save).not.toHaveBeenCalled();
  expect(await read()).toEqual(dirty);
  beforeNew.mockReturnValueOnce("save");
  save.mockRejectedValueOnce(Error("Project changed on disk"));
  await send("new");

  expect(save).toHaveBeenCalledOnce();
  expect(newFolder).toHaveBeenCalledOnce();
  expect(await read()).toEqual(dirty);
  beforeNew.mockReturnValueOnce("save");
  const writing = Promise.withResolvers();
  save.mockReturnValueOnce(writing.promise);
  await send("new");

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
  await vi.waitFor(() =>
    expect(document.querySelector(".project").textContent).toContain("New demo"),
  );
  expect(save).toHaveBeenCalledTimes(2);
  expect(document.querySelector(".project").textContent).toContain("New demo");
  expectStale(await propose(previous.revision));
  expect(await read()).toMatchObject({
    direct: false,
    unsaved: false,
    assets: [],
    clips: [],
    duration: 0,
  });
});

it("opens and creates saved projects by path without pickers and resets direct access", async () => {
  const { read, call, propose, home, project, newFolder, beforeNew, createAt } = await openEditor();
  const create = async (path) =>
    call("create_project", { revision: (await read()).revision, path });
  const openFolder = (revision, folder = home) => call("open_project", { revision, path: folder });
  const target = path.join(home, "Testing");
  const previous = await read();
  await fs.writeFile(
    path.join(home, "project.json"),
    JSON.stringify({ ...project, name: "Second" }),
  );
  createAt.mockReturnValueOnce("Blank");
  expect(JSON.parse((await create(target)).content[0].text)).toEqual({ status: "opened" });
  createAt.mockClear();

  const blank = await read();
  await expect(openFolder(blank.revision, "relative")).rejects.toThrow("Invalid editor tool");
  expectReadRequired(await openFolder(previous.revision));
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
  await access("This session");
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
  expect((await call("create_project", { revision: clean.revision, path: target })).isError).toBe(
    true,
  );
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
});

it("scans long clips over external MCP and applies the confirmed timeline batch as one edit", async () => {
  const elicit = vi
    .fn()
    .mockResolvedValueOnce({ action: "decline" })
    .mockResolvedValueOnce({ action: "accept", content: { choice: "Apply 4 cuts" } });
  const { read, call, home, project, send } = await openEditor({ elicit, scan: scanRecording });
  preparePauses(project, home);
  await fs.writeFile(path.join(home, "project.json"), JSON.stringify(project));
  await send("open");
  const state = await read();
  expect(state.selected).toBeUndefined();
  const result = await call("review_cuts", { revision: state.revision, clipId: "c0" });
  expect(elicit.mock.calls[0][0].params.message).toContain("0.8 seconds");
  expect(JSON.parse(result.content[0].text)).toEqual({ status: "cancelled" });
  const timeline = await call("review_cuts", {
    revision: (await read()).revision,
    includeEdges: true,
  });
  expect(JSON.parse(timeline.content[0].text)).toEqual({
    status: "applied",
    count: 4,
    removedFrames: 72,
  });
  expect(elicit.mock.calls[1][0].params.message).toContain("2.4 seconds");
  expect((await read()).clips.slice(0, 4)).toMatchObject([
    { offset: 12, frames: 51 },
    { offset: 87, frames: 261 },
    { offset: 30, frames: 33 },
    { offset: 87, frames: 183 },
  ]);
  await send("undo");
  expect((await read()).clips).toEqual(state.clips);
});
