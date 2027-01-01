import { it, expect, onTestFinished, vi } from "vite-plus/test";
import { createActor, SimulatedClock, waitFor } from "xstate";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  accessFor,
  effectiveAccess,
  permissions,
  findTimelineSpeech,
} from "./transcript-access.mjs";
import { startTranscription, transcriptionMachine } from "./transcription.mjs";
import { transcriptStore } from "./transcript-store.mjs";
import { studioTranscriptStore } from "./studio-transcripts.mjs";
import {
  readSpeech,
  exportSpeech,
  progress,
  locateSpeech,
  correctedSpeech,
  dialogueWords,
} from "./transcript-view.mjs";
import { compile, transcriptSearch } from "../out/model.js";
const asset = { id: "a", frames: 120, audio: true, path: "media/a.wav", kind: "audio" };
const voice = {
  id: "v",
  layout: "fit",
  muted: false,
  fade: false,
  track: "voice",
  asset: "a",
  start: 0,
  offset: 0,
  frames: 120,
};
const project = {
  assets: [asset],
  clips: [
    {
      id: "title",
      track: "video",
      start: 0,
      offset: 0,
      layout: "fit",
      muted: false,
      fade: false,
      card: "Demo",
      frames: 210,
    },
    voice,
  ],
};
const sync = { type: "SYNC", project, busy: false, revision: "a" };
const words = [
  { start: 100, end: 800, text: " First" },
  { start: 1500, end: 1900, text: " second" },
];
const wait = (actor, value) => waitFor(actor, (s) => s.matches(value), { timeout: 2000 });
it("uses project spelling for timed words, navigation and cached sidecars without changing recognition", () => {
  const cache = new Map([["a", { chunks: new Map([[0, words]]) }]]);
  const plan = compile({
    ...project,
    clips: [project.clips[0], { ...voice, start: 10, offset: 15, frames: 90 }],
  });
  const corrected = correctedSpeech(plan, [
    { asset: "a", startMs: 1500, endMs: 1900, text: "Pulumi" },
  ]);
  // The first word's midpoint (450 ms) is before the 500 ms in-point.
  expect(dialogueWords(corrected, cache)).toEqual([
    { asset: "a", text: "Pulumi", start: 40, end: 52, startMs: 1500, endMs: 1900 },
  ]);
  expect(locateSpeech(corrected, cache, "Pulumi").frames).toEqual([40]);
  expect(exportSpeech(corrected, cache)[0].words[0].word).toBe(" Pulumi");
  expect(readSpeech(corrected, [asset], cache, { assetId: "a" }).phrases[0].text).toBe(
    "First Pulumi",
  );
  expect(dialogueWords(plan, cache)[0].text).toBe("second");
});
it("keeps old local grants without granting speech to new providers", () => {
  const key = "a".repeat(64);
  const transcriptPermissions = permissions.parse({
    defaults: { local: false, shared: true },
    projects: { [key]: { local: true, shared: false } },
  });
  const access = accessFor({ transcriptPermissions }, key);
  expect(access.overrides).toEqual({ local: true, shared: false });
  expect(effectiveAccess(access)).toEqual({
    local: true,
    shared: false,
    chatgpt: false,
    openai: false,
    copilot: false,
  });
});

async function fixture(t, open = transcriptStore) {
  const home = await fs.mkdtemp(path.join(tmpdir(), "speech-"));
  const store = open(home);
  const file = path.join(home, "audio");
  await fs.writeFile(file, "synthetic");
  const engine = { version: "test", transcribe: vi.fn(async () => words) };
  const clock = new SimulatedClock();
  const actor = createActor(transcriptionMachine, {
    clock,
    input: { store, resolve: async () => file, engine },
  }).start();
  t.onTestFinished(async () => {
    actor.stop();
    await store.close();
    await fs.rm(home, { recursive: true, force: true });
  });
  const tick = () => clock.increment(1201);
  actor.send(sync);
  tick();
  await wait(actor, "queued");
  return { actor, engine, store, tick, file };
}
it.each([
  ["Electron", transcriptStore],
  ["Blood", studioTranscriptStore],
])(
  "restores committed %s SQLite chunks after edits and reuses identical content",
  async (_, open) => {
    const { actor, engine, tick } = await fixture({ onTestFinished }, open);
    tick();
    await wait(actor, "complete");
    actor.send({ ...sync, revision: "b", project: { assets: [], clips: [] } });
    expect(actor.getSnapshot().value).toBe("idle");
    actor.send({ ...sync, revision: "c" });
    tick();
    const { context } = await wait(actor, "complete");
    expect(engine.transcribe).toHaveBeenCalledOnce();
    expect(context.cache.get("a").chunks.get(0)).toEqual(words);
  },
);
it("restores every saved recording without idle time but still waits before Whisper", async (t) => {
  const { actor, engine, store, tick } = await fixture(t);
  tick();
  await wait(actor, "complete");
  actor.send({ ...sync, revision: "closed", project: { assets: [], clips: [] } });
  const saved = [asset, { ...asset, id: "b", path: "media/b.wav" }];
  // The key includes the frame count, so this recording has no saved words.
  const fresh = { ...asset, id: "c", path: "media/c.wav", frames: 90 };
  const load = vi.spyOn(store, "load");
  actor.send({
    ...sync,
    revision: "reopened",
    project: { ...project, assets: [...saved, fresh] },
  });
  // The simulated clock never moves here.
  const { context } = await wait(actor, "queued");
  expect(load).toHaveBeenCalledTimes(3);
  for (const { id } of saved) {
    expect(context.cache.get(id).chunks.get(0)).toEqual(words);
  }
  expect(engine.transcribe).toHaveBeenCalledOnce();
  tick();
  await wait(actor, "complete");
  expect(engine.transcribe).toHaveBeenCalledTimes(2);
});

it("defers saved words while busy and waits for idle time after an interrupted lookup", async (t) => {
  const { actor, engine, store, tick } = await fixture(t);
  tick();
  await wait(actor, "complete");
  actor.send({ ...sync, revision: "closed", project: { assets: [], clips: [] } });
  const late = Promise.withResolvers();
  const load = vi.spyOn(store, "load").mockReturnValueOnce(late.promise);
  const reopened = { ...sync, revision: "reopened" };
  for (const [block, release] of [
    [{ ...reopened, busy: true }, { type: "PAUSE" }],
    [{ type: "EXPORT", active: true }, { type: "RESUME" }],
  ]) {
    actor.send(block);
    expect(actor.getSnapshot().value).toBe("paused");
    actor.send(release);
    expect(actor.getSnapshot().value).toBe("paused");
  }
  actor.send({ ...reopened, busy: false });
  expect(actor.getSnapshot().value).toBe("paused");
  expect(load).not.toHaveBeenCalled();
  actor.send({ type: "EXPORT", active: false });
  expect(actor.getSnapshot().matches("running")).toBe(true);
  await vi.waitFor(() => expect(load).toHaveBeenCalledOnce());

  // Repeated playback must not restart the hash each time it stops.
  for (let i = 0; i < 3; i++) {
    actor.send({ ...reopened, busy: true });
    expect(actor.getSnapshot().value).toBe("paused");
    actor.send({ ...reopened, busy: false });
    expect(actor.getSnapshot().value).toBe("queued");
  }
  late.resolve([[0, [{ start: 0, end: 10, text: " late" }]]]);
  await late.promise;
  expect(actor.getSnapshot().context.cache.size).toBe(0);
  expect(load).toHaveBeenCalledOnce();
  tick();
  const { context } = await wait(actor, "complete");
  expect(load).toHaveBeenCalledTimes(2);
  expect(context.cache.get("a").chunks.get(0)).toEqual(words);
  expect(context.interrupted).toBe(false);
  expect(engine.transcribe).toHaveBeenCalledOnce();
});

it("reports saved-word lookups as checking, with one update per recording", async (t) => {
  const { store, file, actor, engine, tick } = await fixture(t);
  tick();
  await wait(actor, "complete");
  const updates = [];
  const done = Promise.withResolvers();
  const speech = startTranscription(
    { store, engine, resolve: async () => file, access: { local: true } },
    (status) => {
      updates.push([status.status, status.ready]);
      if (status.status === "complete") {
        done.resolve();
      }
    },
  );
  t.onTestFinished(speech.stop);
  const assets = [asset, { ...asset, id: "b" }, { ...asset, id: "c" }];
  speech.send({ ...sync, project: { ...project, assets } });
  await done.promise;
  expect(updates).toEqual([
    ["idle", 0],
    ["checking", 0],
    ["checking", 1],
    ["checking", 2],
    ["complete", 3],
  ]);
  expect(engine.transcribe).toHaveBeenCalledOnce();
});

it("checks cached speech after an edit and drops replaced recordings of the same length", async (t) => {
  const { actor, engine, tick, file } = await fixture(t);
  tick();
  await wait(actor, "complete");
  actor.send({ ...sync, revision: "trim" });
  const unchanged = await wait(actor, "complete");
  expect(unchanged.context.cache.get("a").chunks.get(0)).toEqual(words);
  expect(engine.transcribe).toHaveBeenCalledOnce();

  await fs.writeFile(file, "different");
  actor.send({ ...sync, revision: "replacement" });
  expect(actor.getSnapshot().context.cache.has("a")).toBe(false);
  const { context } = await wait(actor, "queued");
  expect(progress(context.plan, context.cache).done).toBe(0);
  expect(readSpeech(context.plan, context.assets, context.cache, {}).phrases).toEqual([]);
  engine.transcribe.mockResolvedValueOnce([]);
  tick();
  const refreshed = await wait(actor, "complete");
  expect(refreshed.context.cache.get("a").chunks.get(0)).toEqual([]);
  expect(engine.transcribe).toHaveBeenCalledTimes(2);
});

it("discards an interrupted cache check and recovers from a missing recording", async (t) => {
  const { actor, tick, file } = await fixture(t);
  tick();
  await wait(actor, "complete");
  actor.send({ ...sync, revision: "edited" });
  expect(actor.getSnapshot().value).toBe("checking");
  actor.send({ ...sync, revision: "removed", project: { assets: [], clips: [] } });
  await fs.unlink(file);
  expect(actor.getSnapshot().value).toBe("idle");
  expect(actor.getSnapshot().context.cache.size).toBe(0);
  expect(actor.getSnapshot().context.pending.size).toBe(0);
  actor.send({ ...sync, revision: "restore" });
  tick();
  await wait(actor, "failed");
  await fs.writeFile(file, "synthetic");
  actor.send({ type: "RESUME" });
  tick();
  const { context } = await wait(actor, "complete");
  expect(context.cache.get("a").chunks.get(0)).toEqual(words);
});

it("retains a running job across a trim but cancels for playback without suspension and ignores late results", async (t) => {
  const { actor, engine, tick } = await fixture(t);
  const pending = Promise.withResolvers();
  engine.transcribe.mockReturnValueOnce(pending.promise);
  tick();
  await vi.waitFor(() => expect(engine.transcribe).toHaveBeenCalledOnce());
  const edit = {
    ...sync,
    revision: "b",
    project: { ...project, clips: [project.clips[0], { ...voice, offset: 30, frames: 90 }] },
  };
  actor.send(edit);
  expect(actor.getSnapshot().value).toEqual({ running: "active" });
  actor.send({ ...edit, busy: true });
  expect(engine.transcribe.mock.calls[0][2].aborted).toBe(true);
  pending.resolve([]);
  actor.send({ ...edit, busy: false });
  tick();
  const { context } = await wait(actor, "complete");
  expect(context.version).toBe(2);
  expect(exportSpeech(context.plan, context.cache)).toEqual([
    { words: [{ start: 0.5, end: 0.9, word: " second" }] },
  ]);
});
it("holds a window through repeated playback and publishes it once", async (t) => {
  const { actor, engine, tick } = await fixture(t);
  engine.suspension = { suspend: vi.fn(), resume: vi.fn() };
  const pending = Promise.withResolvers();
  engine.transcribe.mockReturnValueOnce(pending.promise);
  tick();
  await vi.waitFor(() => expect(engine.transcribe).toHaveBeenCalledOnce());
  for (let i = 1; i <= 3; i++) {
    actor.send({ ...sync, busy: true });
    actor.send({ ...sync, busy: true });
    expect(actor.getSnapshot().value).toEqual({ running: "suspended" });
    expect(engine.suspension.suspend).toHaveBeenCalledTimes(i);
    actor.send(sync);
    expect(actor.getSnapshot().value).toEqual({ running: "active" });
    expect(engine.suspension.resume).toHaveBeenCalledTimes(i);
  }
  // The recognizer can finish just before the signal reaches it.
  actor.send({ ...sync, busy: true });
  pending.resolve(words);
  const { context } = await wait(actor, "paused");
  expect(engine.transcribe.mock.calls[0][2].aborted).toBe(false);
  expect(context.cache.get("a").chunks.get(0)).toEqual(words);
  actor.send(sync);
  expect(actor.getSnapshot().value).toBe("complete");
  expect(engine.transcribe).toHaveBeenCalledOnce();
});

it.each([
  ["Pause", { type: "PAUSE" }, "paused"],
  ["export", { type: "EXPORT", active: true }, "paused"],
  [
    "a removed source",
    { ...sync, busy: true, revision: "gone", project: { assets: [], clips: [] } },
    "idle",
  ],
  ["closing the project", undefined, undefined],
])("cancels a held window for %s and drops its late result", async (_, event, state) => {
  const { actor, engine, tick } = await fixture({ onTestFinished });
  engine.suspension = { suspend: vi.fn(), resume: vi.fn() };
  const pending = Promise.withResolvers();
  engine.transcribe.mockReturnValueOnce(pending.promise);
  tick();
  await vi.waitFor(() => expect(engine.transcribe).toHaveBeenCalledOnce());
  actor.send({ ...sync, busy: true });
  if (event) {
    actor.send(event);
    expect(actor.getSnapshot().value).toBe(state);
    expect(engine.suspension.resume).toHaveBeenCalledOnce();
  } else {
    actor.stop();
  }
  expect(engine.transcribe.mock.calls[0][2].aborted).toBe(true);
  const { version } = actor.getSnapshot().context;
  pending.resolve(words);
  await pending.promise;
  expect(actor.getSnapshot().context.version).toBe(version);
});

it("defers a replacement lookup when playback starts during fingerprinting", async (t) => {
  const { actor, engine, file, store, tick } = await fixture(t);
  engine.suspension = { suspend: vi.fn(), resume: vi.fn() };
  const load = vi.spyOn(store, "load");
  await fs.writeFile(file, "different recording");
  tick();
  actor.send({ ...sync, busy: true });
  await wait(actor, "paused");
  expect(load).not.toHaveBeenCalled();
  expect(actor.getSnapshot().context.cache.has(asset.id)).toBe(false);
  expect(engine.transcribe).not.toHaveBeenCalled();
  actor.send(sync);
  expect(actor.getSnapshot().matches("queued")).toBe(true);
  tick();
  await wait(actor, "queued");
  expect(load).toHaveBeenCalledOnce();
  tick();
  await wait(actor, "complete");
  expect(engine.transcribe).toHaveBeenCalledOnce();
});

it("cancels a cache lookup for playback because hashing cannot be held", async (t) => {
  const { store, engine } = await fixture(t);
  engine.suspension = { suspend: vi.fn(), resume: vi.fn() };
  const file = Promise.withResolvers();
  const clock = new SimulatedClock();
  const lookup = createActor(transcriptionMachine, {
    clock,
    input: { store, resolve: () => file.promise, engine },
  }).start();
  t.onTestFinished(() => lookup.stop());
  lookup.send(sync);
  clock.increment(1201);
  expect(lookup.getSnapshot().value).toEqual({ running: "active" });
  lookup.send({ ...sync, busy: true });
  expect(lookup.getSnapshot().value).toBe("paused");
  expect(engine.suspension.suspend).not.toHaveBeenCalled();
});

it("pauses, handles missing Whisper and retries a failed job without labeling it silent", async (t) => {
  const { actor, engine, tick } = await fixture(t);
  actor.send({ type: "PAUSE" });
  tick();
  expect(engine.transcribe).not.toHaveBeenCalled();
  engine.transcribe
    .mockResolvedValueOnce(null)
    .mockRejectedValueOnce(Error("failure"))
    .mockResolvedValueOnce([]);
  for (const state of ["unavailable", "failed", "complete"]) {
    actor.send({ type: "RESUME" });
    tick();
    const { context } = await wait(actor, state);
    expect(progress(context.plan, context.cache).done).toBe(state === "complete" ? 120 : 0);
  }
});
it("maps repeated words through actual audible ranges and excludes music and mutes", () => {
  const cache = new Map([["a", { chunks: new Map([[0, words]]) }]]);
  const plan = compile({
    ...project,
    clips: [
      ...project.clips,
      { ...voice, id: "v2", start: 120, offset: 30, frames: 90 },
      { ...voice, id: "mute", muted: true },
      { ...voice, track: "music" },
    ],
  });
  const result = readSpeech(plan, [asset], cache, { search: "second" });
  expect(result.phrases.map((p) => p.start)).toEqual([3, 135]);
  expect(result.phrases.map((p) => p.matchStart)).toEqual([45, 135]);
  expect(readSpeech(plan, [asset], cache, { search: "second", end: 45 }).phrases).toEqual([]);
  // A phrase spans both boundaries, but the requested interval contains no frames.
  for (const end of [18, 20]) {
    expect(readSpeech(plan, [asset], cache, { start: 20, end }).phrases).toEqual([]);
  }
  expect(result.coverage).toEqual({ done: 210, total: 210 });
  expect(readSpeech(plan, [asset], cache, { assetId: "a" }).phrases).toHaveLength(1);
  expect(() => readSpeech(plan, [asset], cache, { assetId: "other" })).toThrow();
  expect(exportSpeech(plan, new Map())).toBeUndefined();
});

it("uses the finished mix for audible Music but reuses cached dialogue if Music is muted or outside the cut", () => {
  const cache = new Map([["a", { chunks: new Map([[0, words]]) }]]);
  const music = { ...voice, id: "music", track: "music" };
  const result = (clip) =>
    exportSpeech(compile({ ...project, clips: [...project.clips, clip] }), cache);
  expect(result(music)).toBeUndefined();
  expect(result({ ...music, muted: true })).toHaveLength(1);
  expect(result({ ...music, start: 210 })).toHaveLength(1);
});

it("finds words across display rows without crossing silence or separate clips", () => {
  const plan = compile(project);
  // The first row is full. The query spans two rows even though the speech is continuous.
  const first = { start: 0, end: 600, text: " Opening".repeat(11) };
  const next = { start: 600, end: 900, text: " design" };
  const last = { start: 900, end: 1300, text: " choices." };
  const search = (words, input = {}, cut = plan) =>
    readSpeech(cut, [asset], new Map([["a", { chunks: new Map([[0, words]]) }]]), {
      search: "design choices",
      ...input,
    }).phrases;
  const take = [first, next, last];
  expect(search(take)).toMatchObject([{ matchStart: 18, matchEnd: 39, end: 39 }]);
  expect(search(take)[0].text).toContain("design choices.");
  expect(search(take, { search: "choices" })).toHaveLength(1);
  expect(search(take, { end: 18 })).toEqual([]);
  expect(search([first, next, { ...last, start: 2100, end: 2400 }])).toEqual([]);
  const split = compile({
    ...project,
    clips: [
      project.clips[0],
      { ...voice, frames: 27 },
      { ...voice, id: "other", start: 27, offset: 27, frames: 93 },
    ],
  });
  expect(search(take, {}, split)).toEqual([]);
});

it("keeps the timeline revision when exporting, aborts on removal and never publishes a discarded result", async (t) => {
  const { actor, engine, tick } = await fixture(t);
  const pending = Promise.withResolvers();
  engine.transcribe.mockReturnValueOnce(pending.promise);
  actor.send({ type: "EXPORT", active: true });
  tick();
  expect(engine.transcribe).not.toHaveBeenCalled();
  actor.send({ type: "EXPORT", active: false });
  tick();
  await vi.waitFor(() => expect(engine.transcribe).toHaveBeenCalledOnce());
  expect(actor.getSnapshot().context.revision).toBe(sync.revision);
  actor.send({ ...sync, revision: "gone", project: { assets: [], clips: [] } });
  expect(engine.transcribe.mock.calls[0][2].aborted).toBe(true);
  pending.resolve(words);
  await pending.promise;
  expect(actor.getSnapshot().context.cache.size).toBe(0);
  actor.send({ ...sync, revision: "restored" });
  tick();
  const { context } = await wait(actor, "queued");
  expect(context.cache.get("a").chunks.size).toBe(0);
});

it("rejects results for replaced recordings and retries the new source", async (t) => {
  const { actor, engine, tick, file } = await fixture(t);
  engine.transcribe.mockImplementationOnce(async () => {
    await fs.writeFile(file, "changed recording");
    return words;
  });
  tick();
  const stale = await wait(actor, "failed");
  expect(progress(stale.context.plan, stale.context.cache).done).toBe(0);
  actor.send({ type: "RESUME" });
  tick();
  await wait(actor, "queued");
  tick();
  await wait(actor, "complete");
  expect(engine.transcribe).toHaveBeenCalledTimes(2);
});

it("withdraws earlier chunks when a source changes during a later chunk", async (t) => {
  const { actor, engine, tick, file, store } = await fixture(t);
  const long = { ...asset, frames: 7200 };
  actor.send({ ...sync, revision: "long", project: { ...project, assets: [long] } });
  tick();
  await wait(actor, "queued");
  tick();
  const { context: before } = await wait(actor, "queued");
  const entry = before.cache.get("a");
  expect(entry.chunks.get(0)).toEqual(words);
  engine.transcribe.mockImplementationOnce(async () => {
    await fs.writeFile(file, "replacement");
    return words;
  });
  tick();
  const { context } = await wait(actor, "failed");
  expect(context.version).toBeGreaterThan(before.version);
  expect(readSpeech(context.plan, context.assets, context.cache, {}).phrases).toEqual([]);
  expect(await store.load(entry.key)).toEqual([[0, words]]);
});

it("prioritizes audible ranges, persists partial coverage and skips music-only sources", async (t) => {
  const { actor, engine, tick } = await fixture(t);
  const long = { ...asset, frames: 7200 };
  const music = { ...asset, id: "song", path: "media/song.wav" };
  const clips = [
    project.clips[0],
    { ...voice, offset: 3900 },
    { ...voice, id: "music", asset: "song", track: "music" },
  ];
  actor.send({ ...sync, revision: "long", project: { assets: [music, long], clips } });
  tick();
  await wait(actor, "queued");
  tick();
  const { context } = await wait(actor, "queued");
  expect(context.assets).toEqual([long]);
  expect(engine.transcribe.mock.calls[0][1]).toBe(3600);
  expect(progress(context.plan, context.cache)).toEqual({ done: 120, total: 120 });
  expect(
    readSpeech(context.plan, context.assets, context.cache, { assetId: "a" }).coverage,
  ).toEqual({ done: 3600, total: 7200 });
});

it("locates spoken words on the current cut and leaves interpretation to the planner", () => {
  const cut = { ...project, clips: [project.clips[0], { ...voice, start: 60 }] };
  const plan = compile(cut);
  const cache = new Map([
    [
      "a",
      {
        chunks: new Map([
          [
            0,
            [
              { text: " Before", start: 100, end: 250 },
              { text: " shipping", start: 500, end: 700 },
              { text: " day", start: 700, end: 1000 },
            ],
          ],
        ]),
      },
    ],
  ]);
  const speech = {
    status: () => ({ revision: "a" }),
    allowed: () => true,
    locate: (search) => locateSpeech(plan, cache, search),
  };
  const locate = (search) => findTimelineSpeech(speech, "a", "local", { search });
  expect(locate("shipping day")).toMatchObject({
    frame: 75,
    approximate: false,
    answer: expect.stringContaining("00:00:02:15"),
  });
  expect(locate("shiping day")).toMatchObject({ frame: 75, approximate: true });
  expect(locate("launch")).toMatchObject({ status: "not_found" });
  expect(transcriptSearch("Transcript: shipping day")).toEqual({ text: "shipping day" });
  for (const question of [
    "Find the first occurrence of shipping day",
    "When did I last say shipping day?",
    "Jump to the part where I say shipping day",
  ]) {
    expect(transcriptSearch(question)).toBeUndefined();
  }
});

it("keeps transcript reads and seeks on the same frame after an off-second cut", () => {
  const plan = compile({
    ...project,
    clips: [project.clips[0], { ...voice, start: 1, offset: 3 }],
  });
  const cache = new Map([["a", { chunks: new Map([[0, words]]) }]]);
  // The first word starts at the in-point. Frame 1 rounds to 33 ms, inside frame 0.
  expect(locateSpeech(plan, cache, "first").frames).toEqual([1]);
  expect(readSpeech(plan, [asset], cache, { search: "first" }).phrases[0].matchStart).toBe(1);
});

it("prioritizes exact speech over one edit and never guesses between corrections", () => {
  const plan = compile(project);
  const find = (text, search, occurrence = "first") => {
    const tokens = text.split(" ").map((text, i) => ({ text, start: i * 200, end: i * 200 + 150 }));
    const cache = new Map([["a", { chunks: new Map([[0, tokens]]) }]]);
    return findTimelineSpeech(
      {
        status: () => ({ revision: "a" }),
        allowed: () => true,
        locate: (q) => locateSpeech(plan, cache, q),
      },
      "a",
      "local",
      { search, occurrence },
    );
  };
  const text = "Testing days. Resting days. Testing days.";
  expect(find(text, "testing days")).toMatchObject({ frame: 0, approximate: false });
  expect(find(text, "testing days", "last")).toMatchObject({ frame: 24, approximate: false });
  expect(find(text, "resting days", "last")).toMatchObject({ frame: 12, approximate: false });
  expect(find(text, "testign days", "last")).toMatchObject({ frame: 24, approximate: true });
  expect(find(text, "vesting days")).toMatchObject({ status: "ambiguous" });
  expect(find(text, "test")).toMatchObject({ status: "not_found" });
  expect(find(text, "testing day")).toMatchObject({ status: "not_found" });
  expect(find("123456", "123457")).toMatchObject({ status: "not_found" });
  expect(find(Array(50).fill("tested").join(" "), "tested", "last").frame).toBe(114);
});

it("finds speech across a continuous split without bridging cuts or pauses", () => {
  const left = { ...voice, frames: 12 };
  const right = { ...voice, id: "right", offset: 12, start: 12, frames: 108 };
  const find = (patch, start = 500) => {
    const plan = compile({ ...project, clips: [project.clips[0], left, { ...right, ...patch }] });
    const words = [
      { text: " product", start: 100, end: 250 },
      { text: " launch", start, end: start + 200 },
      { text: " product launch", start: 2500, end: 3000 },
    ];
    const cache = new Map([["a", { chunks: new Map([[0, words]]) }]]);
    return locateSpeech(plan, cache, "product launch").frames;
  };
  expect(find({})).toEqual([3, 75]);
  expect(find({ start: 13 })).toEqual([76]);
  expect(find({ offset: 13 })).toEqual([74]);
  expect(find({ track: "clipAudio" })).toEqual([75]);
  expect(find({ muted: true })).toEqual([]);
  expect(find({}, 1500)).toEqual([75]);
});
