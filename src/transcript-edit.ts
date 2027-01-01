import { assign, createActor, sendTo, setup } from "xstate";
import type { SnapshotFrom } from "xstate";
import { z } from "zod";
import { compile, fps, projectSchema, shiftedHold, uid } from "./model";
import { cutReview, decisionFor, previewWindow } from "./cut-review";
import type { CutDraft, CutProposal } from "./cut-review";
import type { Clip, Project } from "./model";
import type { TranscriptRequest } from "./editor-tools";
import { correctTranscript } from "./editor-tools";
import type { TranscriptCorrection } from "./editor-tools";
import type { TranscriptStatus } from "./Transcript";

const word = z
  .strictObject({
    asset: z.string(),
    text: z.string().min(1).max(2000),
    start: z.int().nonnegative(),
    end: z.int().positive(),
    startMs: z.int().nonnegative(),
    endMs: z.int().positive(),
  })
  .refine((w) => w.end > w.start && w.endMs > w.startMs);
export const timedDialogue = z.strictObject({
  revision: z.string(),
  version: z.int(),
  words: z.array(word).max(120_000),
});
export type Word = z.infer<typeof word>;
export type Span = { start: number; end: number };
export type Passage = Span & { first: number; last: number; included: boolean };
export type SpeechReview = {
  origin: "editor" | "agent" | "mcp";
  request: TranscriptRequest;
  selection?: Passage;
  within?: Passage;
  revision: string;
  version: number;
  targets?: Array<string>;
};
export type SpeechCorrection = Omit<SpeechReview, "request" | "selection" | "within"> & {
  request: TranscriptCorrection;
};

// Explicit text-only commands bypass the planner. Unrecognized or ambiguous
// phrasing stays outside this route; the editor never guesses a replacement.
const unquote = (s: string) => s.replace(/^[“"‘'](.+)[”"’']$/u, "$1");
export function correctionIntent(input: string): TranscriptCorrection | undefined {
  const text = input.trim().replaceAll(/\s+/g, " ");
  const match =
    /^(?:(?:can|could|would) you )?(?:please )?(?:rename|replace|change|correct) (?:all (?:instances|occurrences) of )?(.+?) (?:to|with) (.+?) (?:everywhere |throughout |across |in )*(?:the |my |this )?(?:(whole|entire|selected) )?(transcript|timeline transcript|clips?'? transcripts?)(?: only)?[.!?]*$/i.exec(
      text,
    );
  if (!match) {
    return;
  }
  if (/\s/u.test(match[2]) && !/^[“"‘'].+[”"’']$/u.test(match[2])) {
    return;
  }
  const parsed = correctTranscript.shape.arguments.safeParse({
    search: unquote(match[1]),
    replacement: unquote(match[2]),
    scope:
      match[3]?.toLowerCase() === "selected" || /^clip/i.test(match[4]) ? "selection" : "timeline",
  });
  return parsed.success ? parsed.data : undefined;
}

export function correctionWords(
  p: Project,
  words: Array<Word>,
  search: string,
  targets?: Array<string>,
) {
  const token = normalize(search);
  if (!token) {
    return [];
  }
  const scope = targets && compile(p).clips.filter((c) => targets.includes(c.id));
  const matches = new Map<string, Word>();
  for (const w of words) {
    if (
      normalize(w.text) === token &&
      (!scope ||
        scope.some((c) => c.asset === w.asset && c.start <= w.start && c.start + c.frames >= w.end))
    ) {
      matches.set(JSON.stringify([w.asset, w.startMs, w.endMs]), w);
    }
  }
  return [...matches.values()];
}

export function replaceTranscriptText(
  p: Project,
  words: Array<Word>,
  request: TranscriptCorrection,
  targets?: Array<string>,
) {
  const input = correctTranscript.shape.arguments.parse(request);
  if (!normalize(input.search)) {
    throw Error("Name a whole transcript word to correct.");
  }
  const corrections = new Map(
    (p.corrections ?? []).map((c) => [JSON.stringify([c.asset, c.startMs, c.endMs]), c]),
  );
  const changed = new Set<string>();
  for (const w of correctionWords(p, words, input.search, targets)) {
    // Keep sentence punctuation when replacing a name, unless it is explicitly
    // supplied as part of the replacement.
    const punctuation = /^([\s“‘'"(]*)(.*?)([\s”’'".,?!;:)…]*)$/u.exec(w.text);
    const text = !/^[\s“‘'"(]|[\s”’'".,?!;:)…]$/u.test(input.replacement)
      ? (punctuation?.[1] ?? "") + input.replacement + (punctuation?.[3] ?? "")
      : input.replacement;
    if (text === w.text) {
      continue;
    }
    const { asset, startMs, endMs } = w;
    const key = JSON.stringify([asset, startMs, endMs]);
    corrections.set(key, { asset, startMs, endMs, text });
    changed.add(key);
  }
  return {
    next: changed.size ? projectSchema.parse({ ...p, corrections: [...corrections.values()] }) : p,
    count: changed.size,
  };
}

function filler(text: string) {
  if (/^u+m+$/.test(text)) {
    return "um";
  }
  if (/^u+h+$/.test(text)) {
    return "uh";
  }
  if (/^a+h+$/.test(text)) {
    return "ah";
  }
}

// Only complete, explicit commands take the local route. Never expand a
// specific request (e.g. just ums) to every kind of hesitation.
export function transcriptIntent(input: string): TranscriptRequest | undefined {
  const match =
    /^(?:(?:can|could|would) you )?(?:please )?(?:remove|delete|find|review|cut(?: out)?|get rid of) (?:all the |all |the )?(.+?)(?: (?:in|from|across|throughout) ((?:the |my |this )?(?:entire |whole |selected )?(?:timeline|video|clips?)))?[.!?]*$/i.exec(
      input.trim().replaceAll(/\s+/g, " "),
    );
  if (!match) {
    return;
  }
  const target = match[2]?.toLowerCase();
  const scope = target
    ? /clips?$/.test(target) || target.includes("selected")
      ? "selection"
      : "timeline"
    : undefined;
  const phrase = /^[“"‘'](.{1,120})[”"’']$/.exec(match[1]);
  if (phrase && phrase[1].trim()) {
    return { scope, search: phrase[1].trim() };
  }
  if (/^fillers?$|^filler words?$/i.test(match[1])) {
    return { scope };
  }
  const terms = match[1]
    .toLowerCase()
    .split(/(?:,? and |,\s*| & |\s+)/)
    .filter(Boolean);
  const fillers = new Set<"um" | "uh" | "ah">();
  for (const term of terms) {
    const kind = filler(term.replace(/['’]?s$/, ""));
    if (!kind) {
      return;
    }
    fillers.add(kind);
  }
  if (fillers.size) {
    return { scope, fillers: [...fillers] };
  }
}

export function passage(words: Array<Word>, anchor: number, focus: number): Passage {
  const first = Math.min(anchor, focus),
    last = Math.max(anchor, focus);
  let end = words[first].end;
  for (let i = first + 1; i <= last; i++) {
    end = Math.max(end, words[i].end);
  }
  return { first, last, start: words[first].start, end, included: true };
}

const normalize = (s: string) =>
  s
    .normalize("NFC")
    .toLowerCase()
    .replaceAll(/^[\s“‘'"(]+|[\s”’'".,?!;:)…]+$/gu, "");
export function findPassages(words: Array<Word>, request: TranscriptRequest, scope?: Array<Span>) {
  const needle = request.search?.split(/\s+/).map(normalize);
  const result: Array<Passage> = [];
  const tokens = words.map((w) => normalize(w.text));
  for (let i = 0; i < words.length; i++) {
    const kind = filler(tokens[i]);
    if (needle) {
      if (
        !needle.every(
          (t, j) =>
            t &&
            t === tokens[i + j] &&
            (!j ||
              (words[i + j].asset === words[i].asset &&
                words[i + j].start - words[i + j - 1].end <= fps)),
        )
      ) {
        continue;
      }
    } else if (!kind || (request.fillers && !request.fillers.includes(kind))) {
      continue;
    }
    const range = passage(words, i, i + (needle?.length ?? 1) - 1);
    if (scope && !scope.some((s) => s.start <= range.start && s.end >= range.end)) {
      continue;
    }
    if (!needle && !request.fillers && kind === "ah") {
      range.included = false;
    }
    result.push(range);
    i = range.last;
  }
  return result;
}

export function correctText(p: Project, w: Word, text: string): Project {
  const { asset, startMs, endMs } = w;
  const corrections = (p.corrections ?? []).filter(
    (c) => c.asset !== asset || c.startMs !== startMs || c.endMs !== endMs,
  );
  return projectSchema.parse({
    ...p,
    corrections: [...corrections, { asset, startMs, endMs, text: text.trim() }],
  });
}

// Keep all intervals in the original clock until the final ripple. Do not
// infer silence from missing words or remove an unselected overlapping voice.
export function removalRanges(words: Array<Word>, choices: Array<Passage>) {
  const ranges: Array<Span> = [];
  const selected = new Set<number>();
  for (const c of choices) {
    if (!c.included) {
      continue;
    }
    for (let i = c.first; i <= c.last; i++) {
      selected.add(i);
    }
    const prev = ranges.at(-1);
    if (prev && c.start <= prev.end) {
      prev.end = Math.max(prev.end, c.end);
    } else {
      ranges.push({ start: c.start, end: c.end });
    }
  }
  let current = 0;
  for (const [i, w] of words.entries()) {
    while (current < ranges.length && ranges[current].end <= w.start) {
      current++;
    }
    if (current === ranges.length) {
      break;
    }
    if (!selected.has(i) && w.end > ranges[current].start) {
      throw Error(
        "Another word overlaps this cut. Adjust the edges or select the overlapping speech together.",
      );
    }
  }
  return ranges;
}

function afterCuts(at: number, removals: Array<Span>) {
  return removals.reduce((t, r) => t - Math.max(0, Math.min(at, r.end) - r.start), at);
}

export function rippleDialogue(p: Project, removals: Array<Span>) {
  const plan = compile(p);
  let previous = -1;
  for (const { start, end } of removals) {
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      start <= previous ||
      start >= end ||
      end > plan.duration
    ) {
      throw Error("Invalid transcript cut. Select the passage again.");
    }
    previous = end;
  }
  const ripple = (at: number) => afterCuts(at, removals);
  const parts = new Map<string, Array<Clip>>();
  // Resolve the picture first, even if its linked audio comes first in storage.
  let count = 0;
  const placed = new Map(plan.clips.map((c) => [c.id, c]));
  for (const c of p.clips) {
    if (c.linkedTo) {
      continue;
    }
    const item = placed.get(c.id);
    if (!item) {
      throw Error("This clip is no longer on the timeline.");
    }
    const sourceStart = item.start;
    const still = c.card || item.kind === "image";
    const stop = item.start + c.frames;
    let at = item.start;
    const pieces: Array<Clip> = [];
    function keep(end: number) {
      if (end <= at) {
        return;
      }
      if (++count > 500) {
        throw Error("This edit would exceed 500 clips. Include fewer cuts.");
      }
      if (pieces.length && c.fade) {
        throw Error(
          "Turn off the fade before splitting this clip to avoid repeating it at the join.",
        );
      }
      const skip = at - sourceStart;
      pieces.push({
        ...c,
        id: pieces.length ? uid() : c.id,
        start: c.track === "video" ? 0 : ripple(at),
        offset: still ? 0 : c.offset + skip,
        frames: end - at,
        openingHold: shiftedHold(c, skip),
      });
    }
    for (const r of removals) {
      if (r.start >= stop) {
        break;
      }
      if (r.end <= at) {
        continue;
      }
      keep(r.start);
      at = r.end;
    }
    keep(stop);
    parts.set(c.id, pieces);
  }
  const clips = p.clips.flatMap((c) => {
    const pieces = parts.get(c.linkedTo ?? c.id);
    if (!pieces) {
      throw Error("Missing linked clip.");
    }
    return c.linkedTo
      ? pieces.map((v, i) => ({
          ...c,
          id: i ? uid() : c.id,
          linkedTo: v.id,
          offset: v.offset,
          frames: v.frames,
        }))
      : pieces;
  });
  if (clips.length > 500) {
    throw Error("This edit would exceed 500 clips. Include fewer cuts.");
  }
  const surviving = new Set(clips.map((c) => c.id));
  const notes = p.notes.map((n) => {
    const detached = n.clip && !surviving.has(n.clip);
    const at = ripple(detached && n.clip ? (placed.get(n.clip)?.start ?? n.at) : n.at);
    return {
      ...n,
      at,
      clip: detached ? undefined : n.clip,
      end: n.end === undefined ? undefined : Math.max(at, ripple(n.end)),
    };
  });
  const markers = p.markers
    .filter((m) => m.kind !== "phrase" || !removals.some((r) => r.start <= m.at && m.at < r.end))
    .map((m) => ({ ...m, at: ripple(m.at) }));
  return projectSchema.parse({ ...p, clips, notes, markers });
}

type SelectEvent =
  | { type: "SELECT"; index: number; extend: boolean; key: string }
  | { type: "WORDS"; words: Array<Word>; key: string; revision: string }
  | { type: "MOVE"; delta: -1 | 1; extend: boolean }
  | { type: "MOVE_TO"; index: number; extend: boolean; key: string }
  | { type: "SELECT_ALL"; key: string }
  | { type: "REMOVED"; at: number; revision: string }
  | { type: "REJECTED" }
  | { type: "CLEAR" }
  | { type: "CORRECT" }
  | { type: "REMOVE"; backward?: boolean };
export const wordSelection = setup({
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, typescript/no-unnecessary-type-assertion
  types: {} as {
    context: {
      anchor: number;
      focus: number;
      key: string;
      count: number;
      cursor: number;
      at: number;
      revision: string;
      afterRevision: string;
    };
    events: SelectEvent;
  },
  actions: {
    remove: ({ self }) => self.send({ type: "REJECTED" }),
    seek: (_, _params: { index: number }) => {},
  },
}).createMachine({
  initial: "reading",
  context: {
    anchor: -1,
    focus: -1,
    key: "",
    count: 0,
    cursor: 0,
    at: 0,
    revision: "",
    afterRevision: "",
  },
  states: {
    reading: { entry: assign({ anchor: -1, focus: -1 }) },
    selected: {
      on: {
        CORRECT: { target: "correcting", guard: ({ context }) => context.anchor === context.focus },
        REMOVE: "deletingSelection",
        MOVE: [
          {
            guard: ({ context, event }) =>
              event.extend &&
              context.focus + event.delta >= 0 &&
              context.focus + event.delta < context.count,
            actions: [
              assign({ focus: ({ context, event }) => context.focus + event.delta }),
              { type: "seek", params: ({ context }) => ({ index: context.focus }) },
            ],
          },
          {
            guard: ({ event }) => !event.extend,
            target: "caret",
            actions: [
              assign({
                cursor: ({ context, event }) =>
                  event.delta > 0
                    ? Math.max(context.anchor, context.focus) + 1
                    : Math.min(context.anchor, context.focus),
              }),
              { type: "seek", params: ({ context }) => ({ index: context.cursor }) },
            ],
          },
        ],
      },
    },
    caret: {
      entry: assign({ anchor: -1, focus: -1 }),
      on: {
        REMOVE: {
          guard: ({ context, event }) =>
            event.backward ? context.cursor > 0 : context.cursor < context.count,
          target: "deletingCaret",
          actions: assign(({ context, event }) => {
            const index = context.cursor - (event.backward ? 1 : 0);
            return { anchor: index, focus: index };
          }),
        },
        MOVE: [
          {
            guard: ({ context, event }) =>
              event.extend &&
              (event.delta > 0 ? context.cursor < context.count : context.cursor > 0),
            target: "selected",
            actions: [
              assign(({ context, event }) => {
                const index = context.cursor - (event.delta < 0 ? 1 : 0);
                return { anchor: index, focus: index };
              }),
              { type: "seek", params: ({ context }) => ({ index: context.focus }) },
            ],
          },
          {
            guard: ({ event }) => !event.extend,
            actions: [
              assign({
                cursor: ({ context, event }) =>
                  Math.max(0, Math.min(context.count, context.cursor + event.delta)),
              }),
              { type: "seek", params: ({ context }) => ({ index: context.cursor }) },
            ],
          },
        ],
      },
    },
    deletingSelection: {
      entry: "remove",
      on: {
        SELECT_ALL: {},
        MOVE_TO: {},
        SELECT: {},
        REMOVED: {
          target: "awaitingWords",
          actions: assign({
            at: ({ event }) => event.at,
            afterRevision: ({ event }) => event.revision,
          }),
        },
        REJECTED: "selected",
      },
    },
    deletingCaret: {
      entry: "remove",
      on: {
        SELECT_ALL: {},
        MOVE_TO: {},
        SELECT: {},
        REMOVED: {
          target: "awaitingWords",
          actions: assign({
            at: ({ event }) => event.at,
            afterRevision: ({ event }) => event.revision,
          }),
        },
        REJECTED: "caret",
      },
    },
    awaitingWords: {
      on: {
        WORDS: [
          {
            guard: ({ context, event }) => event.revision === context.afterRevision,
            target: "caret",
            actions: assign(({ context, event }) => {
              const next = event.words.findIndex((w) => w.end > context.at);
              return {
                key: event.key,
                revision: event.revision,
                count: event.words.length,
                cursor: next < 0 ? event.words.length : next,
                anchor: -1,
                focus: -1,
              };
            }),
          },
          { guard: ({ context, event }) => event.revision === context.revision },
          {
            target: "reading",
            actions: assign({
              key: ({ event }) => event.key,
              revision: ({ event }) => event.revision,
              count: ({ event }) => event.words.length,
            }),
          },
        ],
        REMOVE: {},
        SELECT: {},
        MOVE_TO: {},
        SELECT_ALL: {},
      },
    },
    correcting: {},
  },
  on: {
    CLEAR: ".reading",
    SELECT_ALL: {
      guard: ({ context, event }) => event.key === context.key && context.count > 0,
      target: ".selected",
      actions: assign({ anchor: 0, focus: ({ context }) => context.count - 1 }),
    },
    MOVE_TO: [
      {
        guard: ({ context, event }) =>
          event.key === context.key &&
          Number.isInteger(event.index) &&
          event.extend &&
          event.index >= 0 &&
          event.index < context.count,
        target: ".selected",
        actions: [
          assign(({ context, event }) => ({
            anchor:
              context.anchor >= 0
                ? context.anchor
                : Math.max(
                    0,
                    Math.min(
                      context.count - 1,
                      context.cursor - (event.index < context.cursor ? 1 : 0),
                    ),
                  ),
            focus: event.index,
          })),
          { type: "seek", params: ({ context }) => ({ index: context.focus }) },
        ],
      },
      {
        guard: ({ context, event }) =>
          event.key === context.key &&
          Number.isInteger(event.index) &&
          !event.extend &&
          event.index >= 0 &&
          event.index <= context.count,
        target: ".caret",
        actions: [
          assign({ cursor: ({ event }) => event.index }),
          { type: "seek", params: ({ context }) => ({ index: context.cursor }) },
        ],
      },
    ],
    WORDS: [
      { guard: ({ context, event }) => context.key === event.key },
      {
        target: ".reading",
        actions: assign({
          key: ({ event }) => event.key,
          revision: ({ event }) => event.revision,
          count: ({ event }) => event.words.length,
        }),
      },
    ],
    SELECT: {
      target: ".selected",
      guard: ({ context, event }) =>
        context.key === event.key &&
        Number.isInteger(event.index) &&
        event.index >= 0 &&
        event.index < context.count,
      actions: assign(({ context, event }) => ({
        anchor: event.extend
          ? context.anchor >= 0
            ? context.anchor
            : Math.max(
                0,
                Math.min(
                  context.count - 1,
                  context.cursor - (event.index < context.cursor ? 1 : 0),
                ),
              )
          : event.index,
        focus: event.index,
      })),
    },
  },
});

export function canReviewSpeech(origin: SpeechReview["origin"], status?: TranscriptStatus) {
  return (
    !!status &&
    status.total > 0 &&
    status.done === status.total &&
    (origin === "editor" || (origin === "agent" ? status.local : status.shared))
  );
}

type ReviewInput = {
  review: SpeechReview;
  project: Project;
  // Also check the stores inside the transition: they can advance before React renders.
  read: () => { revision: string; status?: TranscriptStatus; blocked?: boolean };
  commit: (next: Project, frame: number) => boolean;
  cancel: () => void;
};

function currentReview({
  review,
  read,
}: Pick<ReviewInput, "read"> & {
  review: Pick<SpeechReview, "origin" | "revision" | "version">;
}) {
  const { revision, status, blocked } = read();
  return (
    !blocked &&
    revision === review.revision &&
    status?.revision === revision &&
    status.version === review.version &&
    canReviewSpeech(review.origin, status)
  );
}

type CorrectionInput = Pick<ReviewInput, "project" | "read"> & {
  review: SpeechCorrection;
  direct: boolean;
  commit: (next: Project) => boolean;
  complete: (
    status: "applied" | "unchanged" | "cancelled" | "failed",
    count: number,
    error?: string,
  ) => void;
};
type CorrectionEvent =
  | { type: "LOADED"; words: Array<Word> }
  | { type: "LOAD_FAILED" | "SYNC" | "APPLY" | "COMMITTED" | "REJECTED" | "CANCEL" };

export const textCorrection = setup({
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, typescript/no-unnecessary-type-assertion
  types: {} as {
    input: CorrectionInput;
    context: CorrectionInput & { draft?: ReturnType<typeof replaceTranscriptText>; error?: string };
    events: CorrectionEvent;
  },
  actions: {
    commit: ({ context, self }) => {
      try {
        const ok = currentReview(context) && context.draft && context.commit(context.draft.next);
        self.send({ type: ok ? "COMMITTED" : "REJECTED" });
      } catch {
        self.send({ type: "REJECTED" });
      }
    },
  },
}).createMachine({
  context: ({ input }) => input,
  initial: "loading",
  on: {
    CANCEL: { target: ".cancelled" },
    SYNC: { target: ".invalidated", guard: ({ context }) => !currentReview(context) },
  },
  states: {
    loading: {
      always: { target: "invalidated", guard: ({ context }) => !currentReview(context) },
      on: {
        LOAD_FAILED: "failed",
        LOADED: {
          target: "ready",
          actions: assign(({ context, event }) => {
            try {
              return {
                draft: replaceTranscriptText(
                  context.project,
                  event.words,
                  context.review.request,
                  context.review.targets,
                ),
              };
            } catch {
              return {
                error: "Unable to correct these words. Check the replacement and project limits.",
              };
            }
          }),
        },
      },
    },
    ready: {
      always: [
        { target: "invalidated", guard: ({ context }) => !currentReview(context) },
        { target: "failed", guard: ({ context }) => !!context.error },
        { target: "empty", guard: ({ context }) => !context.draft?.count },
        { target: "applying", guard: ({ context }) => context.direct },
      ],
      on: {
        APPLY: {
          target: "applying",
          guard: ({ context }) => !!context.draft?.count && currentReview(context),
        },
      },
    },
    applying: {
      entry: "commit",
      on: {
        COMMITTED: "applied",
        REJECTED: {
          target: "failed",
          actions: assign({ error: "The editor changed. Close and request the correction again." }),
        },
      },
    },
    applied: {
      type: "final",
      entry: ({ context }) => context.complete("applied", context.draft?.count ?? 0),
    },
    empty: { type: "final", entry: ({ context }) => context.complete("unchanged", 0) },
    cancelled: { type: "final", entry: ({ context }) => context.complete("cancelled", 0) },
    invalidated: {
      type: "final",
      entry: ({ context }) =>
        context.complete(
          "failed",
          0,
          "The timeline, transcript or access changed. Request the correction again.",
        ),
    },
    failed: {
      type: "final",
      entry: ({ context }) =>
        context.complete("failed", 0, context.error ?? "Unable to load the transcript. Try again."),
    },
  },
});

function prepareDraft(project: Project, words: Array<Word>, choices: Array<Passage>): CutDraft {
  try {
    const ranges = removalRanges(words, choices);
    if (!ranges.length) {
      return { error: "Include at least one cut." };
    }
    const next = rippleDialogue(project, ranges);
    const plan = compile(next);
    const frame = Math.max(0, Math.min(ranges[0].start, plan.duration - 1));
    const removed = ranges.reduce((n, r) => n + r.end - r.start, 0);
    return { next, plan, ranges, frame, removed };
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Cannot make this cut." };
  }
}

export function dialogueExample(
  { boundaries, index, mode, draft }: SnapshotFrom<typeof cutReview>["context"],
  plan: ReturnType<typeof compile>,
) {
  const current = boundaries[index];
  if (mode !== "Proposed" || !draft?.plan) {
    return previewWindow(plan, current.start, current.end, mode === "Removed only" ? 0 : 2 * fps);
  }
  return previewWindow(
    draft.plan,
    afterCuts(current.start, draft.ranges),
    afterCuts(current.end, draft.ranges),
  );
}

export function containsGap(words: Array<Word>, current: Passage) {
  return words
    .slice(current.first, current.last)
    .some((w, i) => words[current.first + i + 1].start - w.end >= fps);
}

export function speechProposal(
  input: ReviewInput,
  words: Array<Word>,
  passages: Array<Passage>,
): CutProposal {
  return {
    ranges: passages.map(({ start, end }) => ({ start, end })),
    included: passages.map((p) => p.included),
    duration: compile(input.project).duration,
    current: () => currentReview(input),
    prepare: (ranges, choices) =>
      prepareDraft(
        input.project,
        words,
        passages.map((p, i) => ({
          ...p,
          ...ranges[i],
          included: decisionFor(choices[i]) !== "Keep",
        })),
      ),
    commit: input.commit,
    cancel: input.cancel,
  };
}

// A deliberate UI deletion uses the same application guards as a reviewed batch,
// but does not mount a modal or expose a new agent/MCP approval path.
export function deleteDialogue(input: ReviewInput, words: Array<Word>) {
  const selected = input.review.selection;
  if (
    input.review.origin !== "editor" ||
    !selected ||
    !Number.isInteger(selected.first) ||
    !Number.isInteger(selected.last) ||
    selected.first < 0 ||
    selected.last < selected.first ||
    !words[selected.last]
  ) {
    return { applied: false, error: "Select the words again." };
  }
  const exact = passage(words, selected.first, selected.last);
  if (exact.start !== selected.start || exact.end !== selected.end) {
    return { applied: false, error: "Select the words again." };
  }
  const actor = createActor(cutReview, {
    input: { proposal: speechProposal(input, words, [exact]) },
  }).start();
  try {
    actor.send({ type: "APPLY" });
    const state = actor.getSnapshot();
    return {
      applied: state.matches("applied"),
      error:
        state.context.failure ??
        state.context.draft?.error ??
        "The timeline or transcript changed. Select the words again.",
    };
  } finally {
    actor.stop();
  }
}

type ReviewContext = ReviewInput & { words: Array<Word>; passages: Array<Passage> };
type Decision =
  | { type: "SYNC"; busy: boolean; reviewing: boolean; exporting: boolean; agentRequest: boolean }
  | { type: "LOADED"; words: Array<Word> }
  | { type: "LOAD_FAILED" }
  | { type: "CANCEL" }
  | { type: "REQUEST_CLOSE" };
export const dialogueReview = setup({
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, typescript/no-unnecessary-type-assertion
  types: {} as {
    context: ReviewContext;
    events: Decision;
    input: ReviewInput;
  },
  actors: { cuts: cutReview },
}).createMachine({
  initial: "loading",
  context: ({ input }) => ({
    ...input,
    passages: [],
    words: [],
  }),
  on: {
    CANCEL: { target: ".cancelled", actions: ({ context }) => context.cancel() },
    REQUEST_CLOSE: { target: ".cancelled", actions: ({ context }) => context.cancel() },
    SYNC: {
      target: ".invalidated",
      guard: ({ context, event }) =>
        event.busy ||
        event.reviewing ||
        event.exporting ||
        event.agentRequest ||
        !currentReview(context),
    },
  },
  states: {
    loading: {
      always: { target: "invalidated", guard: ({ context }) => !currentReview(context) },
      on: {
        LOAD_FAILED: "failed",
        LOADED: {
          target: "active",
          actions: assign(({ context, event }) => {
            const { review, project } = context;
            const plan = compile(project);
            const scope = review.within
              ? [review.within]
              : review.targets &&
                plan.clips
                  .filter((c) => review.targets?.includes(c.id))
                  .map((c) => ({ start: c.start, end: c.start + c.frames }));
            const passages = review.selection
              ? [review.selection]
              : findPassages(event.words, review.request, scope);
            return { passages, words: event.words };
          }),
        },
      },
    },
    active: {
      always: [
        { target: "invalidated", guard: ({ context }) => !currentReview(context) },
        { target: "empty", guard: ({ context }) => !context.passages.length },
      ],
      invoke: {
        id: "cuts",
        src: "cuts",
        input: ({ context }) => ({
          proposal: speechProposal(context, context.words, context.passages),
        }),
        onDone: "closed",
      },
      on: {
        REQUEST_CLOSE: { actions: sendTo("cuts", { type: "REQUEST_CLOSE" }) },
      },
    },
    failed: {},
    empty: {},
    invalidated: { entry: assign({ words: [], passages: [] }) },
    cancelled: { type: "final" },
    closed: { type: "final" },
  },
});
