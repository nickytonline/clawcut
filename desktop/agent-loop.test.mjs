import { it, expect, vi } from "vite-plus/test";
import { sample } from "../src/sample";
import {
  context,
  chatContext,
  apply,
  prepareReply,
  compile,
  animationIntent,
} from "../out/model.js";
import { compositionPreview } from "../out/composition.js";
import { startTranscription } from "./transcription.mjs";
import { runEditorAgent } from "./agent-loop.mjs";
import { assembleSequence, previewSequence, installComposition } from "./composition.mjs";
import { visualTarget } from "./visual-edit.mjs";
import { agentCall } from "./agent-tools.mjs";

const call = (name, args = {}) => ({ agentCall: { tool: "media__" + name, arguments: args } });
const pending = { preview: { token: "preview" } };
const evidence = (seen) => ({
  ocr: true,
  regions: seen.length ? [{ requestMatch: true, seen }] : [],
});
function fixture(question, responses, project = sample(), history = []) {
  const controller = new AbortController();
  const selected = "c1";
  const memory = chatContext(project, history, question);
  const prompt = context(project, question, 0, selected, memory);
  const analyze = vi.fn(async () => ({ leading: 30, trailing: 0 }));
  const tools = {
    ask: vi.fn(async () => responses.shift()),
    inspect: vi.fn(async () => evidence([8, 16, 24])),
    verify: vi.fn(async () => [evidence([]), evidence([8, 16, 24])]),
    render: vi.fn(async () => pending),
    status: vi.fn(),
  };
  return {
    ...tools,
    analyze,
    controller,
    run: (extra = {}) =>
      runEditorAgent(
        prompt,
        {
          question,
          selected,
          signal: controller.signal,
          memory,
          project,
          analyze,
          publish: vi.fn(),
        },
        { ...tools, ...extra },
      ),
  };
}
const question = "Look for the word Projects in this clip and change it to Tutorials.";
const inspect = call("inspect_clip", { clipId: "c1", word: "Projects" });
const edit = call("propose_clip_edit", {
  clipId: "c1",
  description: "Update lettering",
  script: "def edit(image, i): return image",
  replace: { from: "Projects", to: "Tutorials" },
});
it("inspects and retries on a missed transition frame with only broker feedback", async () => {
  const f = fixture(question, [inspect, edit, edit]);
  f.verify.mockResolvedValueOnce([evidence([8]), evidence([16, 24])]);
  expect((await f.run()).check.passed).toBe(true);
  expect(f.render).toHaveBeenCalledTimes(2);
  expect(JSON.parse(f.ask.mock.calls[2][0]).observations.at(-1).result.check.missed).toEqual([8]);
  expect(f.inspect).toHaveBeenCalledOnce();
});
it("resolves this clip before incidental file name matches", () => {
  const project = sample();
  expect(visualTarget(project, question, "c2", 0).id).toBe("c2");
  expect(visualTarget(project, question, undefined, 0)).toBeUndefined();
});
it("limits render retries and reports uncertain checks", async () => {
  const f = fixture(question, [inspect, edit, edit, edit]);
  f.verify.mockResolvedValue([evidence([8]), evidence([])]);
  expect((await f.run()).check.passed).toBe(false);
  expect(f.render).toHaveBeenCalledTimes(2);
});
it("keeps an authorized clip operation bound to its selected target and current words", async () => {
  for (const patch of [{ clipId: "c2" }, { replace: { from: "Projects", to: "Secret" } }]) {
    const f = fixture(question, [
      call("propose_clip_edit", { ...edit.agentCall.arguments, ...patch }),
    ]);
    await f.run();
    expect(f.render).not.toHaveBeenCalled();
  }
});
it.each(["reply", "propose_edits", "propose_trim"])(
  "measures dead air locally instead of trusting boundaries from %s",
  async (route) => {
    const edits = [{ op: "trim", id: "c1", offset: 5, frames: 100 }];
    const decision =
      route === "reply"
        ? { answer: "Trim", edits }
        : route === "propose_edits"
          ? call(route, { edits })
          : call(route, { clipId: "c1", mode: "first_half" });
    const question = "Remove the dead air from this clip.";
    const p = sample();
    expect(await fixture(question, [decision], p).run()).toMatchObject({
      answer: expect.stringContaining("no usable audio"),
      edits: [],
    });
    p.assets[1].audio = true;
    const f = fixture(question, [decision], p);
    expect((await f.run()).edits).toEqual([{ op: "trim", id: "c1", offset: 27, frames: 213 }]);
    expect(f.analyze).toHaveBeenCalledExactlyOnceWith({
      op: "edge-silence",
      path: p.assets[1].path,
      offset: 0,
      frames: 240,
    });
  },
);

it.each(["applied", "undone", "dismissed", "unapplied"])(
  "does not replay a %s trim while discussing or editing the same clip",
  async (outcome) => {
    const original = sample();
    const trim = { op: "trim", id: "c1", offset: 15, frames: 225 };
    const first = prepareReply(original, { answer: "Trim", edits: [trim] });
    const history = [
      {
        question: "Remove 15 frames from the start.",
        answer: "Trim",
        review: { outcome, changes: first.changes },
      },
    ];
    const project = outcome === "applied" ? first.next : original;
    const mute = { op: "mute", id: "c1", muted: true };
    for (const replay of [
      call("propose_edits", { edits: [trim] }),
      { answer: "OK", edits: [trim] },
      edit,
    ]) {
      const f = fixture("How long is this clip?", [replay], project, history);
      expect((await f.run()).edits).toEqual([]);
      expect(f.render).not.toHaveBeenCalled();
    }
    const f = fixture(
      "Mute this clip.",
      [call("propose_edits", { edits: [mute] })],
      project,
      history,
    );
    const result = await f.run();
    expect(result.edits).toEqual([mute]);
    expect(apply(project, result.edits).clips[1]).toEqual({ ...project.clips[1], muted: true });
    expect(f.ask.mock.calls[0][0]).not.toContain(history[0].question);
  },
);
const sequence = {
  shots: [
    { assetId: "a0", offset: 60, frames: 300 },
    { card: "Projects", frames: 60 },
    { assetId: "a1", frames: 200 },
  ],
  musicId: "a5",
};
it("starts appended music with the new picture even when detached audio runs longer", () => {
  const p = sample();
  p.clips = [
    { ...p.clips[0], frames: 30 },
    { ...p.clips[4], track: "clipAudio", frames: 75 },
  ];
  const plan = compile(
    assembleSequence(p, { shots: [{ assetId: "a1", frames: 30 }], musicId: "a5" }, false),
  );
  expect(plan.duration).toBe(75);
  expect(plan.clips.slice(-2)).toMatchObject([
    { track: "video", start: 30 },
    { track: "music", start: 30 },
  ]);
});

it("builds a source-backed sequence with separate music, requiring discovery first", async () => {
  const proposal = call("propose_sequence", sequence);
  const f = fixture("Build a video from my Media library.", [
    proposal,
    call("list_media"),
    proposal,
  ]);
  expect((await f.run()).pending).toBe(pending);
  expect(f.render).toHaveBeenCalledOnce();
  const step = f.ask.mock.calls.at(-1)[0];
  expect(step).not.toMatch(/\.mov|\.mp3|media\/|peaks/);
  expect(JSON.parse(step).observations.at(-1).result.assets).toHaveLength(6);
  expect(animationIntent("Make a video using existing footage")).toBe(false);
  const p = sample();
  const preview = await previewSequence(p, "test", sequence, async (plan) => {
    expect(plan.duration).toBe(560);
    return Buffer.alloc(5);
  });
  expect(compositionPreview.parse(preview.preview).reviewOnly).toBe(true);
  const next = await installComposition(preview, p, true);
  expect(next.assets).toEqual(p.assets);
  expect(next.clips[1]).toMatchObject({ card: "Projects", fade: true });
  expect(next.clips.at(-1)).toMatchObject({ track: "music", frames: 560, start: 0 });
  const appended = assembleSequence(p, sequence, false);
  expect(appended.clips.at(-1).start).toBe(compile(p).duration);
  expect(appended.notes).toEqual(p.notes);
  expect(() => assembleSequence(p, { ...sequence, musicId: "a1" }, true)).toThrow();
  expect(() =>
    assembleSequence(p, { shots: [{ assetId: "a0", frames: 60, offset: 350 }] }, true),
  ).toThrow();
});
it("cannot turn a failed render into a sandbox bypass or disclose diagnostics", async () => {
  const f = fixture(question, [inspect, edit, edit]);
  f.render.mockRejectedValueOnce(Error("Could not verify the offline media sandbox"));
  await expect(f.run()).rejects.toThrow("verify");
  expect(f.render).toHaveBeenCalledOnce();
  expect(() => agentCall.parse(call("allow_domain").agentCall)).toThrow();
  expect(() => agentCall.parse(call("list_media", { path: "/" }).agentCall)).toThrow();
});
it("bounds tool calls and respects cancellation between steps", async () => {
  const f = fixture("Show me the cut", Array(20).fill(call("get_editor_state")));
  expect((await f.run()).answer).toMatch(/limit/);
  expect(f.ask).toHaveBeenCalledTimes(8);
  const stop = fixture(question, [inspect, edit]);
  stop.inspect.mockImplementationOnce(async () => {
    stop.controller.abort();
    return evidence([]);
  });
  await expect(stop.run()).rejects.toThrow();
  expect(stop.render).not.toHaveBeenCalled();
});

it("requires discovery and keeps global paths and names out of remote observations", async () => {
  const project = sample();
  const asset = {
    ...project.assets[0],
    id: crypto.randomUUID(),
    name: "Private stinger",
    originalName: "my-actual-file.mov",
  };
  const listGlobals = vi.fn(async () => [asset]);
  const question = "Import the stinger from Global assets";
  const propose = call("propose_global_import", { assetId: asset.id });
  const responses = [propose, call("list_global_assets"), propose];
  const ask = vi.fn(async () => responses.shift());
  const tools = { ask, listGlobals, status: vi.fn(), remote: true, labelsAllowed: true };
  const run = (text) =>
    runEditorAgent(
      context(project, text, 0),
      { project, question: text, signal: new AbortController().signal },
      tools,
    );
  expect((await run(question)).globalAsset).toMatchObject({ id: asset.id, name: asset.name });
  expect(listGlobals).toHaveBeenCalledOnce();
  expect(ask.mock.calls[1][0]).toContain("Call list_global_assets first");
  expect(ask.mock.calls[2][0]).toContain(asset.id);
  expect(ask.mock.calls[2][0]).not.toMatch(/Private|my-actual-file|media\/|peaks/);
  responses.push(call("list_global_assets"), { answer: "Done", edits: [] });
  await run("What is on this timeline?");
  expect(listGlobals).toHaveBeenCalledOnce();
  responses.push(call("list_global_assets"), propose);
  expect((await run("What global assets are available?")).globalAsset).toBeUndefined();
  expect(() => agentCall.parse(call("list_global_assets", { path: "/" }).agentCall)).toThrow();
  expect(() =>
    agentCall.parse(call("delete_global_asset", { assetId: asset.id }).agentCall),
  ).toThrow();
});

it("offers a bounded audio batch only for an explicit extraction request", async () => {
  const p = sample();
  p.assets[1].audio = true;
  const proposal = call("extract_audio", { clipIds: ["c1", "c2"] });
  expect(
    await fixture("Extract audio from clips two and three", [proposal], p).run(),
  ).toMatchObject({ extraction: proposal.agentCall.arguments, edits: [] });
  for (const question of [
    "How do I extract audio?",
    "Extract audio from this clip",
    "Don't extract audio",
    "Make a title",
  ]) {
    expect((await fixture(question, [proposal], p).run()).extraction).toBeUndefined();
  }
});

it("allows only local transcript observations and never forwards them to a remote planner", async () => {
  for (const remote of [true, false]) {
    const f = fixture("Where did I mention deployment?", [
      call("get_transcript", { search: "deployment" }),
      { answer: "Done", edits: [] },
    ]);
    const transcript = vi.fn(() => ({ phrases: [{ text: "local secret" }] }));
    await f.run({ transcript, remote });
    expect(transcript).toHaveBeenCalledTimes(remote ? 0 : 1);
    expect(f.ask.mock.calls[1][0].includes("local secret")).toBe(!remote);
  }
});

it("checks Ollama and MCP independently on each read of cached speech", async (t) => {
  const project = sample();
  const phrase = "deployment test canary";
  const speech = startTranscription(
    {
      engine: { version: "fixture" },
      // Only the fingerprint is read. Supply a completed synthetic cache entry.
      resolve: () => import.meta.filename,
      store: { load: async () => [[0, [{ text: phrase, start: 100, end: 600 }]]] },
    },
    () => {},
  );
  t.onTestFinished(() => speech.stop());
  speech.send({ type: "SYNC", project, revision: "cut", busy: false });
  await vi.waitFor(() => expect(speech.status().status).toBe("complete"), { timeout: 4000 });
  for (const [local, shared] of [
    [false, false],
    [true, false],
    [true, true],
    [false, true],
    [false, false],
  ]) {
    speech.send({ type: "ACCESS", local, shared });
    const read = (recipient) => speech.read({ search: "deployment" }, recipient, "cut");
    expect(read("editor").phrases[0].text).toBe(phrase);
    if (shared) {
      expect(read("shared").phrases[0].text).toBe(phrase);
    } else {
      expect(() => read("shared")).toThrow("Transcript access unavailable");
    }
    const f = fixture(
      "Where did I mention deployment?",
      [call("get_transcript", { search: "deployment" }), { answer: "Done", edits: [] }],
      project,
    );
    const transcript = vi.fn((args) => speech.read(args, "local", "cut"));
    const result = await f.run({
      remote: false,
      transcript,
      transcriptStatus: () => ({ available: speech.status().local }),
    });
    expect(f.ask.mock.calls[0][0]).not.toContain(phrase);
    if (local) {
      expect(f.ask.mock.calls[1][0]).toContain(phrase);
    } else {
      expect(transcript).not.toHaveBeenCalled();
      expect(f.ask).toHaveBeenCalledOnce();
      expect(result).toEqual({
        answer: expect.stringContaining("Local Ollama agent → Allow"),
        edits: [],
      });
    }
  }
});
