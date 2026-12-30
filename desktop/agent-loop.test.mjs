import { it, expect, vi } from "vite-plus/test";
import { transcriptRecipients } from "../out/device-settings.js";
import { sample } from "../src/sample";
import {
  context,
  chatContext,
  apply,
  unlink,
  prepareReply,
  compile,
  animationIntent,
} from "../out/model.js";
import { planAudio, placeAudio } from "../out/audio.js";
import { compositionPreview } from "../out/composition.js";
import { startTranscription } from "./transcription.mjs";
import { readSpeech } from "./transcript-view.mjs";
import { limitError, renderLimitReply } from "./media-sandbox.mjs";
import { runEditorAgent } from "./agent-loop.mjs";
import { assembleSequence } from "../out/sequence.js";
import { previewSequence, installComposition } from "./composition.mjs";
import { visualTarget } from "./visual-edit.mjs";
import { agentCall, sequenceInstruction, speechTrimInstruction } from "./agent-tools.mjs";
import { modelRequest } from "./openclaw.mjs";

const call = (name, args = {}) => ({ agentCall: { tool: "media__" + name, arguments: args } });
const plannerInstructions = (prompt) =>
  modelRequest(prompt, "qwen3:14b", false, true).messages[0].content;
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
it.each([
  [undefined, [], { kind: "timeline" }],
  ["c2", ["c1", "c2"], { kind: "selection", clipIds: ["c1", "c2"] }],
])(
  "keeps review scope consistent through a general timeline read with selection %s",
  async (selected, batch, scope) => {
    const project = sample();
    const question = "Review the pacing and transitions.";
    const prompt = context(
      project,
      question,
      800,
      selected,
      undefined,
      undefined,
      undefined,
      batch,
    );
    const ask = vi
      .fn()
      .mockResolvedValueOnce(call("get_editor_state"))
      .mockResolvedValueOnce({ answer: "Review complete.", edits: [] });
    await runEditorAgent(
      prompt,
      { project, question, selected, batch, signal: AbortSignal.timeout(5000) },
      { ask, status: vi.fn() },
    );
    for (const [step] of ask.mock.calls) {
      const instructions = plannerInstructions(step);
      expect(instructions).toContain(
        scope.kind === "selection"
          ? "exactly 2 selected clips"
          : "current review scope is the entire timeline",
      );
    }
    const initial = JSON.parse(ask.mock.calls[0][0]);
    const state = JSON.parse(ask.mock.calls[1][0]).observations[0].result;
    for (const input of [initial, state]) {
      expect(input.reviewScope).toEqual(scope);
      expect(input.clips.filter((clip) => clip.inReview !== false).map((clip) => clip.id)).toEqual(
        scope.clipIds ?? project.clips.map((clip) => clip.id),
      );
      expect(input.clips.map((clip) => clip.id)).toEqual(project.clips.map((clip) => clip.id));
    }
  },
);

it("resolves a review on the host and rejects a model-supplied clip override", async () => {
  const f = fixture("Tighten up long gaps between sentences.", [call("review_cuts")]);
  expect(await f.run()).toEqual({ pauseScan: { clipIds: ["c1"], includeEdges: false } });
  expect(agentCall.safeParse(call("review_cuts", { clipId: "c0" }).agentCall).success).toBe(false);
});

it.each([
  [
    "Find quiet gaps across the entire timeline, including the ends.",
    "c1",
    ["c0", "c1", "c2", "c3"],
  ],
  ["Find quiet gaps in the video clip at the playhead.", "c1", ["c0"]],
  ["Find pauses in the selected clips and include quiet starts and ends.", undefined, []],
  ["Check these clips for awkward silences.", undefined, []],
])("respects explicit review targets in a planner request: %s", async (question, selected, ids) => {
  const project = sample();
  const result = await runEditorAgent(
    context(project, question, 120, selected),
    { project, question, selected, signal: AbortSignal.timeout(5000) },
    { ask: async () => call("review_cuts"), status: vi.fn() },
  );
  if (ids.length) {
    expect(result.pauseScan.clipIds).toEqual(ids);
  } else {
    expect(result).toEqual({ answer: "Which video clips should I review?", edits: [] });
  }
});

it("distinguishes the first video from a still at the start of the timeline", () => {
  const p = sample();
  p.assets[0].kind = "image";
  expect(visualTarget(p, "Inspect the first video.", "c2", 0).id).toBe("c1");
  expect(visualTarget(p, "Inspect the first clip.", "c2", 0).id).toBe("c0");
});

const question = "Look for the word Projects in this clip and change it to Tutorials.";
const inspect = call("inspect_clip", { clipId: "c1", word: "Projects" });
const edit = call("propose_clip_edit", {
  clipId: "c1",
  description: "Update lettering",
  script: "def edit(image, i): return image",
  replace: { from: "Projects", to: "Tutorials" },
});
it("propagates the first limit failure without asking the planner for a replacement", async () => {
  const f = fixture(question, [inspect, edit, { answer: "Done", edits: [] }]);
  f.render.mockRejectedValueOnce(limitError(73));
  const result = await f.run().catch(renderLimitReply);
  expect(result).toMatchObject({ renderLimit: "file", limitMiB: 64, nextFileMiB: 256 });
  expect(f.ask).toHaveBeenCalledTimes(2);
});
it("includes the project ceiling only in local planner prompts", () => {
  const prompt = JSON.stringify({ question });
  for (const remote of [false, true]) {
    const system = modelRequest(prompt, "qwen3:8b", remote, true, { fileMiB: 384 }).messages[0]
      .content;
    expect(system.includes("384 MiB")).toBe(!remote);
  }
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
it("does not silently target the playhead for a general review or a single picture edit", async () => {
  const project = sample();
  expect(visualTarget(project, "Review this video.", undefined, 400)).toBeUndefined();
  expect(visualTarget(project, "Blur the logo.", undefined, 400)).toBeUndefined();
  expect(visualTarget(project, "Blur the logo at the playhead.", undefined, 400).id).toBe("c1");
  const f = fixture("Remove my name from Dashboard.mov.", [
    call("propose_clip_edit", {
      clipId: "c0",
      description: "Blur",
      script: "def edit(image, i): return image",
    }),
  ]);
  expect((await f.run()).answer).toContain("ten seconds");
  expect(f.render).not.toHaveBeenCalled();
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
it("uses the same shot boundaries for the Agent preview, voice track and story beats", async () => {
  const project = sample();
  const input = {
    shots: [
      { card: "Title", frames: 30 },
      { assetId: "a1", frames: 100, beat: "Tour" },
    ],
    voiceId: "a4",
  };
  const render = vi.fn(() => Buffer.alloc(5));
  const pending = await previewSequence(project, "test", input, render);
  expect(compositionPreview.parse(pending.preview)).toMatchObject({
    voiceId: "a4",
    scenes: [{ frames: 30 }, { frames: 100, beat: "Tour" }],
  });
  const cut = await installComposition(pending, project, true);
  expect(compile(cut)).toEqual(render.mock.calls[0][0]);
  expect(cut.clips.at(-1)).toMatchObject({ track: "voice", start: 0, frames: 130 });
  expect(cut.markers).toMatchObject([{ at: 30, text: "Tour" }]);
});
it("previews a title and two ranges of one listed source with independent audio", async () => {
  const p = sample();
  p.assets[1].audio = true;
  const f = fixture(
    "Check Media and build a title followed by two shots. Mute only the last.",
    [],
    p,
  );
  f.ask.mockResolvedValueOnce(call("list_media")).mockImplementationOnce(async (prompt) => {
    expect(plannerInstructions(prompt)).toContain(sequenceInstruction);
    const { assets } = JSON.parse(prompt).observations[0].result;
    const { id, usedBy } = assets[1];
    expect(usedBy).toEqual(["c1"]);
    return call("propose_sequence", {
      shots: [
        { card: "Setup", frames: 45 },
        { assetId: id, frames: 90 },
        { assetId: id, offset: 150, frames: 60, muted: true },
      ],
    });
  });
  const render = (_name, args) =>
    previewSequence(p, "test", args, async (plan) => {
      expect(plan.clips).toMatchObject([
        { card: "Setup", frames: 45 },
        { asset: "a1", start: 45, frames: 90, offset: 0, audio: true, fade: false },
        { asset: "a1", start: 135, frames: 60, offset: 150, audio: false, fade: false },
      ]);
      return Buffer.alloc(5);
    });
  expect((await f.run({ render })).pending.preview).toMatchObject({
    editable: true,
    reviewOnly: true,
  });
  expect(plannerInstructions(f.ask.mock.calls[0][0])).not.toContain(sequenceInstruction);
  expect(p.clips).toEqual(sample().clips);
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

it.each(["local", "chatgpt", "openai", "copilot"])(
  "checks permission for %s before sharing tool output",
  async (recipient) => {
    for (const available of [false, true]) {
      const f = fixture("Where did I mention deployment?", [
        call("get_transcript", { search: "deployment" }),
        { answer: "Done", edits: [] },
      ]);
      const transcript = vi.fn(() => ({ phrases: [{ text: "recording text", start: 0 }] }));
      const result = await f.run({
        transcript,
        remote: recipient !== "local",
        transcriptRecipient: recipient,
        transcriptStatus: () => ({ available }),
      });
      expect(f.ask.mock.calls[0][0]).not.toContain("recording text");
      if (available) {
        expect(f.ask.mock.calls[1][0]).toContain("recording text");
      } else {
        expect(transcript).not.toHaveBeenCalled();
        expect(f.ask).toHaveBeenCalledOnce();
        expect(result.answer).toContain(transcriptRecipients[recipient] + " → Allow");
      }
    }
  },
);

it("reserves spoken trim instructions for requested trims with transcript access", () => {
  const trim = "Trim this clip to the word deployment.";
  const allowed = { transcript: { available: true } };
  expect(
    plannerInstructions(JSON.stringify({ question: "Trim this clip by two seconds.", ...allowed })),
  ).not.toContain(speechTrimInstruction);
  expect(plannerInstructions(JSON.stringify({ question: trim, ...allowed }))).toContain(
    speechTrimInstruction,
  );
  expect(
    plannerInstructions(JSON.stringify({ question: trim, transcript: { available: false } })),
  ).not.toContain(speechTrimInstruction);
  expect(
    plannerInstructions(
      JSON.stringify({ question: "Check where I lost my train of thought.", ...allowed }),
    ),
  ).not.toContain(speechTrimInstruction);
});

it("maps a matched word inside a phrase to a source trim and reviews the mute with it", async () => {
  const p = sample();
  p.assets[1].audio = true;
  p.clips[4].muted = true;
  Object.assign(p.clips[1], { offset: 24, frames: 180 });
  const plan = compile(p);
  const words = [
    { text: "the", start: 1200, end: 1500 },
    { text: " deployment", start: 2000, end: 2300 },
  ];
  const cache = new Map([["a1", { chunks: new Map([[0, words]]) }]]);
  const f = fixture("Read the transcript. Trim this clip to deployment and mute it.", [], p);
  f.ask
    .mockResolvedValueOnce(call("get_transcript", { search: "deployment" }))
    .mockImplementationOnce(async (prompt) => {
      const [phrase] = JSON.parse(prompt).observations[0].result.phrases;
      expect(phrase).toMatchObject({ start: 372, matchStart: 396, clipId: "c1" });
      return call("propose_edits", {
        edits: [phrase.trimToStart, { op: "mute", id: "c1", muted: true }],
      });
    });
  const reply = await f.run({
    transcript: (args) => readSpeech(plan, p.assets, cache, args),
    transcriptStatus: () => ({ available: true }),
  });
  expect(reply.edits).toEqual([
    { op: "trim", id: "c1", offset: 60, frames: 144 },
    { op: "mute", id: "c1", muted: true },
  ]);
  expect(p.clips[1]).toMatchObject({ offset: 24, frames: 180, muted: false });
});

it("verifies a selected video's spoken start through its linked audio only", async () => {
  const p = sample();
  p.assets[1].audio = true;
  p.clips[4].muted = true;
  Object.assign(p.clips[1], { offset: 24, frames: 180 });
  const linked = placeAudio(p, planAudio(p, { clipIds: ["c1"] }), [
    {
      ...p.assets[4],
      id: "wav",
      path: "media/wav.wav",
      frames: 240,
      extractedFrom: { asset: "a1", stream: 0 },
    },
  ]);
  const words = [{ text: "deployment", start: 2000, end: 2300 }];
  const cache = new Map([["wav", { chunks: new Map([[0, words]]) }]]);
  const trim = { op: "trim", id: "c1", offset: 60, frames: 144 };
  for (const cut of [linked, unlink(linked, "c1")]) {
    const f = fixture(
      "Trim this clip to start at the word deployment and keep the original end.",
      [
        call("get_transcript", { search: "deployment" }),
        call("propose_edits", { edits: [trim] }),
        { answer: "Which recording?", edits: [] },
      ],
      cut,
    );
    const result = await f.run({
      transcriptStatus: () => ({ available: true }),
      transcript: (args) => readSpeech(compile(cut), cut.assets, cache, args),
    });
    if (cut === linked) {
      expect(result.edits).toEqual([trim]);
      const applied = apply(cut, result.edits);
      expect(applied.clips.at(-1)).toMatchObject({ linkedTo: "c1", offset: 60, frames: 144 });
    } else {
      expect(result.edits).toEqual([]);
    }
  }
});

function deploymentMatches(rows) {
  return {
    transcriptStatus: () => ({ available: true }),
    transcript: () => ({
      coverage: { done: 540, total: 540 },
      phrases: rows.map(([clipId, matchStart]) => ({
        clipId,
        matchStart,
        start: matchStart,
        text: "deployment",
      })),
    }),
  };
}

it.each([
  ["first", 30, 45],
  ["last", 60, 75],
])("selects the %s mention separately for each named clip", async (occurrence, a, b) => {
  const edits = [
    { op: "trim", id: "c1", offset: a, frames: 240 - a },
    { op: "trim", id: "c2", offset: b, frames: 300 - b },
  ];
  const f = fixture(
    `Trim Projects.mov and Insights.mov to start at the ${occurrence} mention of deployment in each clip and keep the original end.`,
    [
      call("get_transcript", { search: "deployment" }),
      call("propose_edits", { edits }),
      { answer: "Which take?", edits: [] },
    ],
  );
  const result = await f.run(
    deploymentMatches([
      ["c1", 390],
      ["c1", 420],
      ["c2", 645],
      ["c2", 675],
    ]),
  );
  expect(result.edits).toEqual(edits);
  const phrases = JSON.parse(f.ask.mock.calls[1][0]).observations[0].result.phrases;
  expect(phrases.map((p) => p.trimToStart)).toEqual(edits);
});

it("asks for a target when the same words appear on several unnamed clips", async () => {
  const f = fixture("Trim the clip to start at the word deployment and keep the ending.", [
    call("get_transcript", { search: "deployment" }),
    call("propose_edits", { edits: [{ op: "trim", id: "c1", offset: 30, frames: 210 }] }),
    { answer: "Which clip?", edits: [] },
  ]);
  const result = await f.run(
    deploymentMatches([
      ["c1", 390],
      ["c2", 645],
    ]),
  );
  expect(result.edits).toEqual([]);
  expect(f.ask.mock.calls[1][0]).not.toContain("trimToStart");
  expect(plannerInstructions(f.ask.mock.calls[1][0])).toContain("Ask for clarification");
});

it.each(["direct", "tool", "duration"])(
  "scopes spoken validation to the requested clip for %s",
  async (route) => {
    const spoken = { op: "trim", id: "c1", offset: 30, frames: 210 };
    const duration = { op: "trim", id: "c2", offset: 0, frames: 60 };
    const edits = [spoken, duration];
    const proposal =
      route === "direct"
        ? { answer: "Trim", edits }
        : route === "tool"
          ? call("propose_edits", { edits })
          : call("propose_trim", { clipId: "c2", mode: "first_seconds", seconds: 2 });
    const f = fixture(
      "Trim Projects.mov to start at the word deployment and keep the original end. Trim Insights.mov to two seconds.",
      [
        call("get_transcript", { search: "deployment" }),
        call("propose_trim", { clipId: "c1", mode: "first_half" }),
        proposal,
        { answer: "Which clip?", edits: [] },
      ],
    );
    const result = await f.run(
      deploymentMatches([
        ["c1", 390],
        ["c2", 645],
      ]),
    );
    expect(result.edits).toEqual(route === "duration" ? [duration] : edits);
    expect(f.ask).toHaveBeenCalledTimes(3);
    const phrases = JSON.parse(f.ask.mock.calls[1][0]).observations[0].result.phrases;
    expect(phrases.filter((p) => p.trimToStart).map((p) => p.trimToStart)).toEqual([spoken]);
  },
);

it("keeps spoken start hints out of an end trim", async () => {
  const edits = [{ op: "trim", id: "c1", offset: 0, frames: 30 }];
  const f = fixture("Trim this clip to end at the word deployment and keep its original start.", [
    call("get_transcript", { search: "deployment" }),
    call("propose_edits", { edits }),
  ]);
  const result = await f.run(deploymentMatches([["c1", 390]]));
  expect(result.edits).toEqual(edits);
  const next = f.ask.mock.calls[1][0];
  expect(next).not.toContain("trimToStart");
  expect(plannerInstructions(next)).not.toContain("trimToStart");
});

it("checks a spoken trim when asked to keep the ending", async () => {
  const f = fixture("Trim this clip to start at the word deployment and keep the ending.", [
    call("propose_edits", { edits: [{ op: "trim", id: "c1", offset: 1, frames: 239 }] }),
    { answer: "Which word?", edits: [] },
  ]);
  expect((await f.run()).edits).toEqual([]);
});

it.each(["direct", "tool", "duration", "seek"])(
  "rejects a mismatched spoken trim from %s and allows a corrected proposal",
  async (route) => {
    const p = sample();
    p.assets[1].audio = true;
    Object.assign(p.clips[1], { offset: 24, frames: 180 });
    const correct = { op: "trim", id: "c1", offset: 60, frames: 144 };
    // In bounds, but belongs to the first occurrence rather than the last.
    const edits = [{ ...correct, offset: 36, frames: 168 }];
    const wrong =
      route === "direct"
        ? { answer: "Trim", edits }
        : route === "tool"
          ? call("propose_edits", { edits })
          : route === "seek"
            ? call("seek_to_speech", { search: "deployment" })
            : call("propose_trim", { clipId: "c1", mode: "first_half" });
    const f = fixture(
      "Trim this clip to start at the last mention of deployment and preserve its end.",
      [
        call("get_transcript", { search: "deployment", start: 0, end: compile(p).duration }),
        wrong,
        call("propose_edits", { edits: [correct] }),
      ],
      p,
    );
    const result = await f.run({
      transcriptStatus: () => ({ available: true }),
      transcript: () => ({
        coverage: { done: 180, total: 180 },
        phrases: [372, 396].map((matchStart) => ({
          clipId: "c1",
          start: 366,
          matchStart,
          text: "deployment",
        })),
      }),
    });
    expect(result.edits).toEqual([correct]);
    const observations = JSON.parse(f.ask.mock.calls[2][0]).observations;
    expect(observations[0].result.phrases).toMatchObject([{ trimToStart: correct }]);
    expect(observations.at(-1).tool).toBe("validation");
  },
);

it.each([
  ["How often did I say deployment?", { search: "deployment" }],
  ["Trim this clip to deployment.", { assetId: "a1", search: "deployment" }],
  ["Trim this clip to deployment.", {}],
])("omits trim hints outside a requested timeline match for %s with %j", async (question, args) => {
  const f = fixture(question, [call("get_transcript", args), { answer: "Done", edits: [] }]);
  await f.run({
    transcript: () => ({
      coverage: { done: 240, total: 240 },
      phrases: [{ clipId: "c1", start: 375, matchStart: 380, text: "deployment" }],
    }),
    transcriptStatus: () => ({ available: true }),
  });
  expect(f.ask.mock.calls[1][0]).not.toContain("trimToStart");
});

it.each([{ done: 100 }, { next: 40 }, { search: "other" }, { offset: 40 }, { end: 400 }])(
  "keeps an unverified word trim out of review for %j",
  async ({ done = 240, next, search = "deployment", offset, end }) => {
    const f = fixture("Trim this clip to start at the word deployment and keep the end.", [
      call("get_transcript", { search, offset, end }),
      call("propose_edits", { edits: [{ op: "trim", id: "c1", offset: 20, frames: 220 }] }),
      { answer: "Which word?", edits: [] },
    ]);
    const result = await f.run({
      transcript: () => ({
        coverage: { done, total: 240 },
        next,
        phrases: [{ clipId: "c1", start: 375, matchStart: 380, text: search }],
      }),
      transcriptStatus: () => ({ available: true }),
    });
    expect(result.edits).toEqual([]);
    expect(f.ask.mock.calls[1][0]).not.toContain("trimToStart");
  },
);

it("looks up clip IDs on the timeline and reports the matched word's timecode", async () => {
  const f = fixture("Where is the release?", [
    call("get_transcript", { assetId: "c1", search: "release" }),
    { answer: "Done", edits: [] },
  ]);
  const transcript = vi.fn(() => ({
    phrases: [{ start: 370, matchStart: 394, text: "the release" }],
  }));
  await f.run({ transcript, transcriptStatus: () => ({ available: true }) });
  expect(transcript).toHaveBeenCalledWith({ start: 360, end: 600, search: "release" });
  expect(JSON.parse(f.ask.mock.calls[1][0]).observations[0].result).toMatchObject({
    scope: "timeline",
    phrases: [{ timecode: "00:00:13:04" }],
  });
});

it.each([{ start: 700 }, { end: 300 }, { start: 600 }, { end: 360 }])(
  "skips the transcript read when %j has no overlap with the requested clip",
  async (range) => {
    const f = fixture("What was said in the clip?", [
      call("get_transcript", { assetId: "c1", ...range }),
      { answer: "Done", edits: [] },
    ]);
    const transcript = vi.fn();
    await f.run({ transcript, transcriptStatus: () => ({ available: true }) });
    expect(transcript).not.toHaveBeenCalled();
    expect(JSON.parse(f.ask.mock.calls[1][0]).observations[0].result.error).toContain("range");
  },
);

it("distinguishes invalid IDs, missing revisions and failed reads from denied permission", async () => {
  const f = fixture("Find a word", [
    call("get_transcript", { assetId: "unknown" }),
    call("get_transcript", { assetId: "a4" }),
  ]);
  const transcript = vi.fn(() => {
    throw Error("sensitive host error");
  });
  const result = await f.run({ transcript, transcriptStatus: () => ({ available: true }) });
  expect(f.ask.mock.calls[1][0]).toContain("Unknown source ID");
  expect(transcript).toHaveBeenCalledExactlyOnceWith({ assetId: "a4" });
  expect(result.answer).toContain("Couldn’t read");
  expect(result.answer).not.toMatch(/Allow|sensitive/);
  const stale = fixture("Find a word", [call("get_transcript")]);
  expect((await stale.run({ transcript })).answer).toContain("isn't ready");
  expect(transcript).toHaveBeenCalledOnce();
});

it("stops sharing when access changes between steps and excludes speech replies from future prompts", async () => {
  const f = fixture("Find a word", [call("get_transcript")]);
  let available = true;
  const result = await f.run({
    transcriptStatus: () => ({ available }),
    transcript: () => {
      available = false;
      return { phrases: [{ text: "private", start: 45 }] };
    },
  });
  expect(f.ask).toHaveBeenCalledOnce();
  expect(result.answer).toContain("changed");
  const history = [{ question: "Find a word", answer: "private", usedTranscript: true }];
  expect(JSON.stringify(chatContext(sample(), history))).not.toContain("private");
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
    speech.send({ type: "ACCESS", local, shared, chatgpt: !local, openai: !shared });
    const read = (recipient) => speech.read({ search: "deployment" }, recipient, "cut");
    expect(read("editor").phrases[0].text).toBe(phrase);
    for (const recipient of ["chatgpt", "openai"]) {
      expect(speech.status()).not.toHaveProperty(recipient);
      if (speech.allowed(recipient)) {
        expect(read(recipient).phrases[0].text).toBe(phrase);
      } else {
        expect(() => read(recipient)).toThrow("Transcript access unavailable");
      }
    }
    expect(speech.allowed("chatgpt")).toBe(!local);
    expect(speech.allowed("openai")).toBe(!shared);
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

it("lets the planner extract a spoken phrase and order, never a model-supplied frame", async () => {
  const target = { search: "product launch", occurrence: "last" };
  const f = fixture("Take me back to the final time I said Product Launch", [
    call("seek_to_speech", target),
  ]);
  expect(await f.run()).toEqual({ speechSearch: target });
  expect(f.ask).toHaveBeenCalledOnce();
  const other = fixture("Summarize the intro", [call("seek_to_speech", target)]);
  expect(await other.run()).not.toHaveProperty("speechSearch");
  expect(
    agentCall.safeParse(call("seek_to_speech", { ...target, frame: 10 }).agentCall).success,
  ).toBe(false);
});

it.each([
  "How often do I say product launch? Do not move the playhead.",
  "Find product launch without jumping there.",
  "Read-only: find product launch.",
  "Where do I say product launch? Don’t seek.",
  "Find product launch but leave the playhead where it is.",
])("rejects a planner seek contrary to the current request: %s", async (question) => {
  const f = fixture(question, [call("seek_to_speech", { search: "product launch" })]);
  expect(await f.run()).toMatchObject({ edits: [] });
  expect(f.ask).toHaveBeenCalledOnce();
});
