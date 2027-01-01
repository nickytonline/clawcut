import { createActor } from "xstate";
import { expect, it, vi } from "vite-plus/test";
import type { TranscriptStatus } from "./Transcript";
import { compile, projectSchema, publicTimeline } from "./model";
import { sample } from "./sample";
import {
  correctText,
  correctionIntent,
  replaceTranscriptText,
  textCorrection,
  deleteDialogue,
  dialogueExample,
  dialogueReview,
  findPassages,
  passage,
  removalRanges,
  rippleDialogue,
  transcriptIntent,
  wordSelection,
} from "./transcript-edit";
import { reviewTranscript } from "./editor-tools";

const words = [
  "Um,",
  "summary",
  "Uh!",
  "ahhh",
  "like",
  "start",
  "again.",
  "start",
  "again",
  "um_1",
].map((text, i) => ({
  asset: "a4",
  text,
  start: i * 30,
  end: i * 30 + 12,
  startMs: i * 1000,
  endMs: i * 1000 + 400,
}));

it("chooses literal words, allows exceptions and honors specific requests", () => {
  expect(transcriptIntent("Remove ums and ahhs.")).toEqual({ fillers: ["um", "ah"] });
  expect(transcriptIntent("Could you cut out the filler words from the selected clips?")).toEqual({
    scope: "selection",
  });
  expect(transcriptIntent("Get rid of the uhs throughout the whole timeline")).toEqual({
    scope: "timeline",
    fillers: ["uh"],
  });
  for (const question of [
    "Don't remove ums",
    "What are filler words?",
    "Remove ums except at the beginning",
    "Delete all clips",
  ]) {
    expect(transcriptIntent(question)).toBeUndefined();
  }
  expect(findPassages(words, {}).map((c) => [c.first, c.included])).toEqual([
    [0, true],
    [2, true],
    [3, false],
  ]);
  expect(
    findPassages(words, { fillers: ["um", "ah"] }, [{ start: 10, end: 110 }]).map((c) => c.first),
  ).toEqual([3]);
  expect(
    findPassages(words, transcriptIntent("Remove “start again”.") ?? {}).map((c) => c.first),
  ).toEqual([5, 7]);
  for (const args of [
    { search: "hi", fillers: ["um"] },
    { clipId: "example", scope: "timeline" },
    { start: 0, end: 90 },
    { apply: true },
  ]) {
    expect(reviewTranscript.shape.arguments.safeParse(args).success).toBe(false);
  }
});

it("blocks edits through other voices and closes adjacent intervals once", () => {
  const both = [words[0], { ...words[1], start: 4 }];
  expect(() => removalRanges(both, [passage(both, 0, 0)])).toThrow(/overlaps/);
  expect(removalRanges(both, [passage(both, 1, 0)])).toEqual([{ start: 0, end: 42 }]);
  expect(
    removalRanges(words, [{ ...passage(words, 0, 0), end: 30 }, passage(words, 1, 1)]),
  ).toEqual([{ start: 0, end: 42 }]);
});

it("ripples a batch across picture, voice, music and notes in original time", () => {
  const p = sample();
  p.notes.push({ id: "removed", clip: "c1", text: "look", at: 360, status: "open" });
  p.markers.push({ kind: "phrase", text: "removed", id: "m", at: 400 });
  const after = rippleDialogue(p, [
    { start: 30, end: 45 },
    { start: 340, end: 620 },
  ]);
  const result = compile(after);
  expect(result.duration).toBe(785);
  for (const track of ["video", "voice", "music"]) {
    const clips = result.clips.filter((c) => c.track === track);
    expect(clips.map((c) => c.start).slice(0, 3)).toEqual([0, 30, 325]);
    expect(clips.map((c) => c.offset).slice(0, 3)).toEqual([0, 45, track === "video" ? 20 : 620]);
  }
  expect(after.notes.map((n) => n.at)).toEqual([225, 410, 325]);
  expect(after.notes.at(-1)?.clip).toBeUndefined();
  expect(after.markers.map((m) => m.at)).toEqual([325, 325]);
  expect(compile(p).duration).toBe(1080);
  expect(() => rippleDialogue(p, [{ start: 1, end: 1081 }])).toThrow();
  expect(() =>
    rippleDialogue(
      p,
      Array.from({ length: 200 }, (_, i) => ({ start: i * 4, end: i * 4 + 1 })),
    ),
  ).toThrow(/500/);
});

it("keeps linked audio with a trimmed video even when stored first and preserves a hold", () => {
  const p = sample();
  const v = { ...p.clips[0], offset: 15, frames: 200, muted: true, openingHold: 18 };
  p.assets[0].audio = true;
  p.assets[4].extractedFrom = { asset: "a0", stream: 0 };
  p.clips = [{ ...p.clips[4], offset: 15, frames: 200, track: "clipAudio", linkedTo: v.id }, v];
  const result = compile(
    rippleDialogue(p, [
      { start: 5, end: 10 },
      { start: 180, end: 200 },
    ]),
  );
  expect(result.duration).toBe(175);
  const [a, b, c, d] = result.clips;
  expect(a.linkedTo).toBe(c.id);
  expect(b.linkedTo).toBe(d.id);
  expect(b).toMatchObject({ start: 5, offset: 25, frames: 170 });
  expect(d).toMatchObject({ start: 5, offset: 25, frames: 170, openingHold: 8 });
});

it("keeps corrections out of public state and preserves the cut through save and reload", () => {
  const p = sample();
  const edited = correctText(correctText(p, words[1], "first"), words[1], "Pulumi");
  const manifest = JSON.stringify(edited);
  const saved = projectSchema.parse(JSON.parse(manifest));
  expect(saved.corrections).toEqual([{ asset: "a4", startMs: 1000, endMs: 1400, text: "Pulumi" }]);
  expect(publicTimeline(saved)).toEqual(publicTimeline(p));
  expect(compile(saved)).toEqual(compile(p));
});

it("routes explicit transcript renames, including the reported request and a paraphrase, without guessing audio edits", () => {
  for (const prompt of [
    "rename Meta to Moota everywhere in the transcript",
    'Please replace all occurrences of "Meta" with "Moota" throughout the transcript.',
    "Can you change Meta to Moota in the whole transcript?",
  ]) {
    expect(correctionIntent(prompt)).toEqual({
      search: "Meta",
      replacement: "Moota",
      scope: "timeline",
    });
  }
  expect(correctionIntent("replace Meta with Moota in the selected transcript")).toMatchObject({
    scope: "selection",
  });
  for (const prompt of [
    "Don't rename Meta to Moota in the transcript",
    "How do I rename Meta to Moota in the transcript?",
    "rename Meta to Moota in the audio",
    "replace Meta with Moota in the audio and transcript",
    "rename Meta to Moota and remove the pauses in the transcript",
    "rename Meta in the transcript",
  ]) {
    expect(correctionIntent(prompt)).toBeUndefined();
  }
});

it("corrects whole names once per source word, keeps punctuation and leaves all media untouched", () => {
  const p = sample();
  const entries = ["Meta,", "metadata", "META", "(Meta)", "Moota"].map((text, i) => ({
    ...words[i],
    text,
  }));
  const result = replaceTranscriptText(p, [...entries, entries[0]], {
    search: "Meta",
    replacement: "Moota",
  });
  expect(result.count).toBe(3);
  expect(result.next.corrections?.map((c) => c.text)).toEqual(["Moota,", "Moota", "(Moota)"]);
  expect(compile(result.next)).toEqual(compile(p));
  expect(publicTimeline(result.next)).toEqual(publicTimeline(p));
  expect(
    replaceTranscriptText(p, entries, { search: "Meta", replacement: "Moota" }, ["c0"]).count,
  ).toBe(0);
});

it.each(["revision", "version", "local", "shared", "busy"])(
  "rejects stale transcript text approval after %s changes",
  (change) => {
    const { input, live, commit, review } = fixture(change === "local" ? "agent" : "mcp");
    const complete = vi.fn();
    const actor = createActor(textCorrection, {
      input: {
        ...input,
        review: { ...input.review, request: { search: "Um", replacement: "Hmm" } },
        direct: false,
        commit,
        complete,
      },
    }).start();
    actor.send({ type: "APPLY" });
    expect(commit).not.toHaveBeenCalled();
    actor.send({ type: "LOADED", words });
    expect(actor.getSnapshot().can({ type: "APPLY" })).toBe(true);
    if (change === "revision") {
      live.revision = "r2";
    }
    if (change === "version") {
      live.status.version++;
    }
    if (change === "local") {
      live.status.local = false;
    }
    if (change === "shared") {
      live.status.shared = false;
    }
    if (change === "busy") {
      live.blocked = true;
    }
    actor.send({ type: "APPLY" });
    expect(commit).not.toHaveBeenCalled();
    actor.send({ type: "SYNC" });
    expect(complete).toHaveBeenCalledWith("failed", 0, expect.any(String));
    actor.send({ type: "LOADED", words });
    expect(commit).not.toHaveBeenCalled();
    actor.stop();
    review.stop();
  },
);

it("cancels transcript correction before loading completes and applies a direct correction only once", () => {
  const { input, commit, review } = fixture("mcp");
  const complete = vi.fn();
  const options = {
    input: {
      ...input,
      review: { ...input.review, request: { search: "Um", replacement: "Hmm" } },
      direct: true,
      commit,
      complete,
    },
  };
  const cancelled = createActor(textCorrection, options).start();
  cancelled.send({ type: "CANCEL" });
  cancelled.send({ type: "LOADED", words });
  expect(commit).not.toHaveBeenCalled();
  const actor = createActor(textCorrection, options).start();
  actor.send({ type: "LOADED", words });
  actor.send({ type: "APPLY" });
  expect(commit).toHaveBeenCalledOnce();
  expect(complete).toHaveBeenLastCalledWith("applied", 1);
  actor.stop();
  cancelled.stop();
  review.stop();
});

it("rejects invalid correction events and resets the anchor after the cut changes", () => {
  const select = createActor(wordSelection).start();
  select.send({ type: "CORRECT" });
  expect(select.getSnapshot().value).toBe("reading");
  select.send({ type: "WORDS", words, key: "a", revision: "r1" });
  select.send({ type: "SELECT", index: 1, key: "a", extend: false });
  select.send({ type: "SELECT", index: 2, key: "a", extend: true });
  expect(select.getSnapshot().can({ type: "CORRECT" })).toBe(false);
  select.send({ type: "WORDS", words, key: "b", revision: "r2" });
  select.send({ type: "SELECT", index: 3, key: "b", extend: false });
  expect(select.getSnapshot().context.anchor).toBe(3);
  select.stop();
});

it("keeps a word-boundary cursor across deletion, blocks repeats until fresh words and rejects stale selection", () => {
  const remove = vi.fn();
  const select = createActor(wordSelection.provide({ actions: { remove } })).start();
  select.send({ type: "WORDS", words, key: "a", revision: "r1" });
  select.send({ type: "SELECT", index: 2, key: "a", extend: false });
  select.send({ type: "SELECT", index: 1, key: "a", extend: true });
  select.send({ type: "REMOVE" });
  select.send({ type: "SELECT_ALL", key: "a" });
  select.send({ type: "MOVE_TO", index: 0, extend: true, key: "a" });
  expect(select.getSnapshot().value).toBe("deletingSelection");
  select.send({ type: "REMOVED", at: words[1].start, revision: "r2" });
  select.send({ type: "REMOVE" });
  select.send({ type: "WORDS", words, key: "a", revision: "r1" });
  expect(select.getSnapshot().value).toBe("awaitingWords");
  expect(remove).toHaveBeenCalledOnce();
  const remaining = words
    .values()
    .filter((_, i) => i < 1 || i > 2)
    .map((w) => ({
      ...w,
      start: w.start > words[2].end ? w.start - 42 : w.start,
      end: w.end > words[2].end ? w.end - 42 : w.end,
    }))
    .toArray();
  select.send({ type: "WORDS", words: remaining, key: "b", revision: "r2" });
  expect(select.getSnapshot().value).toBe("caret");
  expect(select.getSnapshot().context.cursor).toBe(1);
  select.send({ type: "SELECT", index: 2, key: "a", extend: false });
  expect(select.getSnapshot().value).toBe("caret");
  select.send({ type: "REMOVE", backward: true });
  expect(select.getSnapshot().context).toMatchObject({ anchor: 0, focus: 0 });
  select.send({ type: "REJECTED" });
  expect(select.getSnapshot().value).toBe("caret");
  select.send({ type: "MOVE", delta: -1, extend: false });
  expect(select.getSnapshot().can({ type: "REMOVE", backward: true })).toBe(false);
  select.send({ type: "MOVE", delta: 1, extend: true });
  expect(select.getSnapshot().context).toMatchObject({ anchor: 0, focus: 0 });
  select.send({ type: "MOVE", delta: 1, extend: true });
  expect(select.getSnapshot().context).toMatchObject({ anchor: 0, focus: 1 });
  select.send({ type: "WORDS", words, key: "c", revision: "unrelated" });
  expect(select.getSnapshot().value).toBe("reading");
  expect(select.getSnapshot().can({ type: "REMOVE" })).toBe(false);
  select.stop();
});

it("validates line and document movement, retains its anchor, and scopes select-all to current words", () => {
  const actor = createActor(wordSelection).start();
  actor.send({ type: "SELECT_ALL", key: "" });
  expect(actor.getSnapshot().value).toBe("reading");
  actor.send({ type: "WORDS", words, key: "a", revision: "r1" });
  actor.send({ type: "MOVE_TO", index: 2, extend: false, key: "a" });
  expect(actor.getSnapshot().context.cursor).toBe(2);
  actor.send({ type: "MOVE_TO", index: 4, extend: true, key: "a" });
  expect(actor.getSnapshot().context).toMatchObject({ anchor: 2, focus: 4 });
  actor.send({ type: "MOVE_TO", index: 1, extend: true, key: "a" });
  expect(actor.getSnapshot().context).toMatchObject({ anchor: 2, focus: 1 });
  for (const index of [-1, 0.5, Number.NaN, words.length + 1]) {
    actor.send({ type: "MOVE_TO", index, extend: false, key: "a" });
    expect(actor.getSnapshot().value).toBe("selected");
  }
  actor.send({ type: "SELECT_ALL", key: "old" });
  expect(actor.getSnapshot().context.focus).toBe(1);
  actor.send({ type: "SELECT_ALL", key: "a" });
  expect(actor.getSnapshot().context).toMatchObject({ anchor: 0, focus: words.length - 1 });
  actor.send({ type: "MOVE_TO", index: words.length, extend: false, key: "a" });
  expect(actor.getSnapshot().can({ type: "REMOVE" })).toBe(false);
  expect(actor.getSnapshot().can({ type: "REMOVE", backward: true })).toBe(true);
  actor.stop();
});

function fixture(origin: "editor" | "mcp" | "agent" = "editor") {
  const commit = vi.fn(() => true);
  const cancel = vi.fn();
  const status: TranscriptStatus = {
    revision: "r1",
    version: 1,
    status: "complete",
    shared: true,
    local: true,
    total: 100,
    done: 100,
    sources: 1,
    ready: 1,
    paused: false,
    chatgpt: false,
    copilot: false,
    openai: false,
  };
  const live = { revision: "r1", status, blocked: false };
  const input = {
    project: sample(),
    review: { origin, revision: "r1", version: 1, request: {} },
    read: () => live,
    commit,
    cancel,
  };
  const review = createActor(dialogueReview, { input }).start();
  return { review, live, commit, cancel, input, cuts: () => review.getSnapshot().children.cuts! };
}

const sync = {
  type: "SYNC",
  busy: false,
  agentRequest: false,
  reviewing: false,
  exporting: false,
} as const;
it("previews the shifted join using the exact draft and keeps original playback in source time", () => {
  const { review, cuts } = fixture();
  review.send({ type: "LOADED", words });
  const actor = cuts();
  actor.send({ type: "GO", index: 1 });
  const proposed = actor.getSnapshot().context;
  const plan = compile(review.getSnapshot().context.project);
  expect(dialogueExample(proposed, plan).join).toBe(words[2].start - words[0].end);
  actor.send({ type: "MODE", mode: "Original" });
  const original = actor.getSnapshot().context;
  expect(original.draft).toBe(proposed.draft);
  expect(dialogueExample(original, plan)).toMatchObject({
    join: words[2].start,
    end: words[2].end,
  });
  review.stop();
});
it("rejects late playback events after a changed decision and blocks approval during playback", () => {
  const { review, commit, cuts } = fixture();
  review.send({ type: "LOADED", words });
  const actor = cuts();
  actor.send({ type: "MODE", mode: "Original" });
  actor.send({ type: "APPLY" });
  expect(commit).not.toHaveBeenCalled();
  actor.send({ type: "SELECT_ALL", included: false });
  expect(actor.getSnapshot().matches({ transport: "paused" })).toBe(true);
  expect(actor.getSnapshot().can({ type: "APPLY" })).toBe(false);
  actor.send({ type: "MODE", mode: "Original" });
  actor.send({ type: "STOP", playback: 1, ended: true });
  expect(actor.getSnapshot().matches({ transport: "playing" })).toBe(true);
  actor.send({ type: "STOP", playback: actor.getSnapshot().context.playback, ended: false });
  expect(actor.getSnapshot().matches({ transport: "paused" })).toBe(true);
  review.stop();
});

it("validates the draft once per decision and applies the reviewed project once, including after a failed commit", () => {
  const { review, commit, cuts } = fixture();
  expect(cuts()).toBeUndefined();
  expect(commit).not.toHaveBeenCalled();
  review.send({ type: "LOADED", words });
  const actor = cuts();
  expect(actor.getSnapshot().can({ type: "ADJUST", edge: "start", delta: -1 })).toBe(false);
  actor.send({ type: "ADJUST", edge: "start", delta: 1 });
  const { draft } = actor.getSnapshot().context;
  expect(draft?.frame).toBe(1);
  commit.mockReturnValueOnce(false);
  actor.send({ type: "APPLY" });
  expect(actor.getSnapshot().context.failure).toContain("retry");
  actor.send({ type: "APPLY" });
  actor.send({ type: "APPLY" });
  expect(actor.getSnapshot().value).toBe("applied");
  expect(commit).toHaveBeenCalledTimes(2);
  expect(commit).toHaveBeenLastCalledWith(draft?.next, 1);
});

it.each(["revision", "version", "shared", "local", "coverage", "busy"])(
  "rechecks live %s on Apply before a renderer update",
  (change) => {
    const { review, commit, live, cuts } = fixture(change === "local" ? "agent" : "mcp");
    review.send({ type: "LOADED", words });
    const actor = cuts();
    expect(actor.getSnapshot().can({ type: "APPLY" })).toBe(true);
    if (change === "revision") {
      live.revision = "r2";
    }
    if (change === "version") {
      live.status.version++;
    }
    if (change === "shared") {
      live.status.shared = false;
    }
    if (change === "local") {
      live.status.local = false;
    }
    if (change === "coverage") {
      live.status.done = 0;
    }
    if (change === "busy") {
      live.blocked = true;
    }
    expect(actor.getSnapshot().can({ type: "APPLY" })).toBe(false);
    actor.send({ type: "APPLY" });
    expect(commit).not.toHaveBeenCalled();
    review.send(sync);
    expect(review.getSnapshot().value).toBe("invalidated");
    live.status.shared = true;
    review.send(sync);
    actor.send({ type: "APPLY" });
    expect(commit).not.toHaveBeenCalled();
    review.stop();
  },
);

it("cancels playback, ignores late completions and never applies empty, failed or invalidated reviews", () => {
  for (const mode of ["playing", "loading", "empty", "failed", "busy"]) {
    const { review, cancel, commit, cuts } = fixture();
    if (mode === "failed") {
      review.send({ type: "LOAD_FAILED" });
    } else if (mode !== "loading") {
      review.send({ type: "LOADED", words: mode === "empty" ? [] : words });
    }
    if (mode === "playing") {
      cuts().send({ type: "TOGGLE" });
    }
    const actor = cuts();
    if (mode === "busy") {
      review.send({ ...sync, busy: true });
    }
    actor?.send({ type: "APPLY" });
    review.send({ type: "CANCEL" });
    review.send({ type: "LOADED", words });
    actor?.send({ type: "STOP", playback: 1, ended: true });
    actor?.send({ type: "APPLY" });
    expect(review.getSnapshot().value).toBe("cancelled");
    expect(cancel).toHaveBeenCalledOnce();
    expect(commit).not.toHaveBeenCalled();
  }
});

it("routes transcript exit through the shared cut machine and rejects Apply while confirming", () => {
  const { review, cuts, cancel, commit } = fixture();
  review.send({ type: "LOADED", words });
  const actor = cuts();
  actor.send({ type: "ALL" });
  review.send({ type: "REQUEST_CLOSE" });
  expect(actor.getSnapshot().matches("confirmingExit")).toBe(true);
  actor.send({ type: "APPLY" });
  expect(commit).not.toHaveBeenCalled();
  actor.send({ type: "KEEP_REVIEWING" });
  expect(actor.getSnapshot().matches({ transport: "paused" })).toBe(true);
  review.send({ type: "REQUEST_CLOSE" });
  actor.send({ type: "LEAVE" });
  actor.send({ type: "APPLY" });
  expect(cancel).toHaveBeenCalledOnce();
  expect(commit).not.toHaveBeenCalled();
});

it("deletes an explicit editor selection immediately with the shared live checks, but never an automated request", () => {
  const { input, commit, live, review } = fixture();
  const request = { ...input, review: { ...input.review, selection: passage(words, 0, 0) } };
  expect(deleteDialogue(request, words).applied).toBe(true);
  expect(commit).toHaveBeenCalledOnce();
  live.revision = "changed";
  expect(deleteDialogue(request, words).applied).toBe(false);
  live.revision = "r1";
  live.blocked = true;
  expect(deleteDialogue(request, words).applied).toBe(false);
  live.blocked = false;
  live.status.done = 0;
  expect(deleteDialogue(request, words).applied).toBe(false);
  live.status.done = live.status.total;
  expect(
    deleteDialogue({ ...request, review: { ...request.review, origin: "mcp" } }, words).applied,
  ).toBe(false);
  expect(
    deleteDialogue(
      {
        ...request,
        review: { ...request.review, selection: { ...request.review.selection, end: 100 } },
      },
      words,
    ).applied,
  ).toBe(false);
  expect(commit).toHaveBeenCalledOnce();
  review.stop();
});
