import { assign, setup, or, stateIn, and } from "xstate";
import { compile, fps, shiftedHold, uid } from "./model";
import type { PauseReview, Project } from "./model";

export type Range = PauseReview["ranges"][number];
export type Mode = "Proposed" | "Original" | "Removed only";
type Decision = "Cut" | "Keep" | "Shorten";
type Choice = { included: boolean; shorten: boolean };
type Choices = Array<Choice | undefined>;
export type CutSpan = { start: number; end: number };
export type CutDraft =
  | {
      error: string;
      next?: undefined;
      plan?: undefined;
      frame?: undefined;
      removed?: undefined;
      ranges?: undefined;
    }
  | {
      next: Project;
      plan: ReturnType<typeof compile>;
      frame: number;
      removed: number;
      ranges: Array<CutSpan>;
      error?: undefined;
    };
export type CutProposal = {
  ranges: Array<CutSpan>;
  included: Array<boolean>;
  duration: number;
  current: () => boolean;
  prepare: (ranges: Array<CutSpan>, choices: Choices) => CutDraft;
  commit: (next: Project, frame: number) => boolean;
  cancel: () => void;
};
export function decisionFor(choice?: Choice): Decision | undefined {
  if (!choice) {
    return undefined;
  }
  return !choice.included ? "Keep" : choice.shorten ? "Shorten" : "Cut";
}
type Join = { key: string; skipped: number; blocked?: boolean };
type ReviewInput =
  | { count: number }
  | { proposal: CutProposal }
  | { timeline: Array<Join>; reviewed: ReadonlySet<string>; resume?: string; longest?: boolean };
type Context = {
  batchId: string;
  timeline?: Array<Join & { position: number }>;
  longest: boolean;
  reviewed: ReadonlySet<string>;
  count: number;
  index: number;
  mode: Mode;
  choices: Choices;
  previous?: Choices;
  auto: boolean;
  playback: number;
  proposal?: CutProposal;
  boundaries: Array<CutSpan>;
  draft?: CutDraft;
  failure?: string;
};
type Event =
  | { type: "GO"; index: number; mode?: Mode }
  | { type: "SELECT"; index: number; included: boolean }
  | { type: "SELECT_ALL"; included: boolean }
  | { type: "FIT"; ranges: Array<Range>; limit: number; costs: Array<number> }
  | { type: "RESTORE_SELECTION" }
  | { type: "MODE"; mode: Mode }
  | { type: "DECIDE"; choice: Decision; index?: number }
  | { type: "STOP"; playback: number; ended: boolean }
  | { type: "MARK" | "MARK_NEXT" | "NEXT_UNREVIEWED" | "ORDER" }
  | { type: "RESTORE_FOOTAGE"; key: string }
  | { type: "REQUEST_CLOSE" | "KEEP_REVIEWING" | "LEAVE" }
  | { type: "APPLY" | "COMMITTED" | "REJECTED" | "CANCEL" | "SYNC" }
  | { type: "ADJUST"; edge: "start" | "end"; delta: -1 | 1 }
  | { type: "TOGGLE" | "ALL" | "AUTO" | "REPLAY" };

function nextUnreviewed({ timeline, index, reviewed }: Context) {
  if (timeline) {
    for (let step = 1; step < timeline.length; step++) {
      const next = (index + step) % timeline.length;
      if (!reviewed.has(timeline[next].key)) {
        return next;
      }
    }
  }
  return -1;
}

function orderJoins<T extends Join>(cuts: Array<T>, longest: boolean) {
  return longest ? cuts.toSorted((a, b) => b.skipped - a.skipped) : cuts;
}

function replayable(cut?: Join) {
  return !!cut && cut.skipped > 0 && !cut.blocked;
}

function canCompare({ timeline, proposal, draft }: Context, index: number, mode?: Mode) {
  if (proposal && mode === "Proposed") {
    return !!draft?.plan?.duration;
  }
  return (
    !timeline ||
    !mode ||
    mode === "Proposed" ||
    (mode === "Original" && replayable(timeline[index])) ||
    (mode === "Removed only" && timeline[index]?.skipped > 0)
  );
}

function changedSelection(context: Context) {
  return { batchId: uid(), playback: context.playback + 1, mode: "Proposed" as const };
}

// A completed example can advance, but comparing the original always waits.
// A new playback ID discards callbacks from a previous example or comparison.
export const cutReview = setup({
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, typescript/no-unnecessary-type-assertion
  types: {} as {
    input: ReviewInput;
    context: Context;
    events: Event;
  },
  guards: {
    canApply: ({ context }) => !!context.draft?.next && !!context.proposal?.current(),
    playable: ({ context }) => canCompare(context, context.index, context.mode),
    stableTarget: or([
      ({ context }) => !context.auto,
      stateIn({ transport: "paused" }),
      stateIn({ transport: "finished" }),
    ]),
  },
  actions: {
    leave: ({ context }) => context.proposal?.cancel(),
    validate: assign(({ context }) => ({
      draft: context.proposal?.prepare(context.boundaries, context.choices),
      failure: undefined,
    })),
    commit: ({ context, self }) => {
      try {
        const { proposal, draft } = context;
        const applied =
          proposal?.current() && draft?.next && proposal.commit(draft.next, draft.frame);
        self.send({ type: applied ? "COMMITTED" : "REJECTED" });
      } catch {
        self.send({ type: "REJECTED" });
      }
    },
    saveProgress: () => {},
    restoreFootage: () => {},
    mark: assign({
      reviewed: ({ context, event }) => {
        const key = context.timeline?.[context.index].key;
        const marked = new Set(context.reviewed);
        if (key) {
          if (event.type === "MARK" && marked.has(key)) {
            marked.delete(key);
          } else {
            marked.add(key);
          }
        }
        return marked;
      },
    }),
    restart: assign({ playback: ({ context }) => context.playback + 1 }),
    toggleAuto: assign({ auto: ({ context }) => !context.auto }),
  },
}).createMachine({
  id: "cutReview",
  initial: "transport",
  context: ({ input }) => {
    const longest = "timeline" in input && !!input.longest;
    const timeline =
      "timeline" in input
        ? orderJoins(
            input.timeline.map(({ key, skipped, blocked }, position) => ({
              key,
              skipped,
              blocked,
              position,
            })),
            longest,
          )
        : undefined;
    const resume =
      "timeline" in input ? (timeline?.findIndex((c) => c.key === input.resume) ?? -1) : -1;
    const reviewed = new Set<string>();
    if ("timeline" in input) {
      for (const { key } of input.timeline) {
        if (input.reviewed.has(key)) {
          reviewed.add(key);
        }
      }
    }
    const proposal = "proposal" in input ? input.proposal : undefined;
    const count =
      "count" in input
        ? input.count
        : "timeline" in input
          ? input.timeline.length
          : input.proposal.ranges.length;
    const choices = Array.from({ length: count }, (_, i) =>
      proposal ? { included: proposal.included[i], shorten: false } : undefined,
    );
    const boundaries = proposal?.ranges ?? [];
    return {
      proposal,
      boundaries,
      draft: proposal?.prepare(boundaries, choices),
      batchId: uid(),
      count,
      timeline,
      longest,
      reviewed,
      index:
        resume >= 0
          ? resume
          : timeline
            ? Math.max(
                0,
                timeline.findIndex((c) => !reviewed.has(c.key)),
              )
            : 0,
      choices,
      mode: "Proposed",
      auto: false,
      playback: 0,
    };
  },
  on: {
    CANCEL: { guard: ({ context }) => !!context.proposal, target: ".closed", actions: "leave" },
    REQUEST_CLOSE: {
      guard: ({ context }) => !!context.proposal,
      target: ".closed",
      actions: "leave",
    },
    SYNC: {
      target: ".invalidated",
      guard: ({ context }) => !!context.proposal && !context.proposal.current(),
    },
  },
  states: {
    applying: {
      entry: "commit",
      on: {
        COMMITTED: "applied",
        REJECTED: {
          target: "transport.paused",
          actions: assign({ failure: "Unable to apply the cut. Review your choices and retry." }),
        },
      },
    },
    applied: { type: "final" },
    invalidated: {},
    empty: {},
    confirmingExit: {
      // Invalidate any MCP approval in flight, even if the editor stays open.
      entry: assign({ batchId: () => uid() }),
      on: {
        KEEP_REVIEWING: { target: "transport.paused", actions: "restart" },
        LEAVE: { target: "closed", actions: "leave" },
      },
    },
    closed: { type: "final" },
    transport: {
      initial: "paused",
      always: [
        {
          target: "invalidated",
          guard: ({ context }) => !!context.proposal && !context.proposal.current(),
        },
        { target: "empty", guard: ({ context }) => context.count === 0 },
      ],
      on: {
        ADJUST: {
          target: ".paused",
          guard: ({ context, event }) => {
            const c = context.boundaries[context.index];
            if (!c || !context.proposal?.current()) {
              return false;
            }
            const at = c[event.edge] + event.delta;
            return event.edge === "start"
              ? at >= (context.boundaries[context.index - 1]?.end ?? 0) && at < c.end
              : at > c.start &&
                  at <= (context.boundaries[context.index + 1]?.start ?? context.proposal.duration);
          },
          actions: [
            assign(({ context, event }) => ({
              ...changedSelection(context),
              boundaries: context.boundaries.map((c, i) =>
                i === context.index ? { ...c, [event.edge]: c[event.edge] + event.delta } : c,
              ),
            })),
            "validate",
          ],
        },
        REQUEST_CLOSE: { guard: ({ context }) => !context.timeline, target: "confirmingExit" },
        MARK: {
          guard: and(["stableTarget", ({ context }) => !!context.timeline?.[context.index]]),
          actions: ["mark", "saveProgress"],
        },
        MARK_NEXT: {
          guard: and(["stableTarget", ({ context }) => nextUnreviewed(context) >= 0]),
          target: ".playing",
          actions: [
            "mark",
            "saveProgress",
            assign({
              index: ({ context }) => nextUnreviewed(context),
              mode: "Proposed",
              auto: false,
            }),
            "restart",
          ],
        },
        RESTORE_FOOTAGE: {
          guard: and([
            "stableTarget",
            ({ context, event }) => {
              const cut = context.timeline?.[context.index];
              return !!cut && cut.key === event.key && replayable(cut);
            },
          ]),
          actions: "restoreFootage",
        },
        ORDER: {
          guard: ({ context }) => !!context.timeline,
          target: ".paused",
          actions: [
            assign(({ context }) => {
              const longest = !context.longest;
              const current = context.timeline?.[context.index];
              const timeline = longest
                ? orderJoins(context.timeline ?? [], true)
                : (context.timeline ?? []).toSorted((a, b) => a.position - b.position);
              const index = longest
                ? timeline.findIndex((c) => !context.reviewed.has(c.key))
                : timeline.findIndex((c) => c.key === current?.key);
              return {
                longest,
                timeline,
                index: Math.max(0, index),
                mode: "Proposed" as const,
                auto: false,
              };
            }),
            "restart",
          ],
        },
        NEXT_UNREVIEWED: {
          guard: ({ context }) => nextUnreviewed(context) >= 0,
          target: ".playing",
          actions: [
            assign({ index: ({ context }) => nextUnreviewed(context), mode: "Proposed" }),
            "restart",
          ],
        },
        ALL: {
          target: ".playing",
          actions: [assign({ index: 0, auto: true, mode: "Proposed" }), "restart"],
        },
        FIT: {
          guard: ({ context, event }) =>
            !context.timeline &&
            !context.proposal &&
            event.ranges.length === context.count &&
            Number.isInteger(event.limit) &&
            event.limit >= 0 &&
            event.costs.length === context.count &&
            event.costs.some(
              (cost, i) => cost <= event.limit && decisionFor(context.choices[i]) !== "Keep",
            ) &&
            event.costs.reduce(
              (total, cost, i) => total + (decisionFor(context.choices[i]) === "Keep" ? 0 : cost),
              0,
            ) > event.limit,
          target: ".paused",
          actions: assign(({ context, event }) => {
            const ranked = event.ranges
              .flatMap((range, i) => {
                const decision = decisionFor(context.choices[i]);
                if (decision === "Keep") {
                  return [];
                }
                const { start, end } = adjusted(range, decision);
                return [{ i, frames: end - start }];
              })
              .sort((a, b) => b.frames - a.frames);
            const checked = new Set<number>();
            let remaining = event.limit;
            for (const { i } of ranked) {
              if (event.costs[i] <= remaining) {
                checked.add(i);
                remaining -= event.costs[i];
              }
            }
            return {
              ...changedSelection(context),
              previous: context.choices,
              choices: context.choices.map((c, i) => ({
                included: checked.has(i),
                shorten: !!c?.shorten,
              })),
            };
          }),
        },
        SELECT: {
          target: ".paused",
          guard: ({ context, event }) =>
            !context.timeline &&
            Number.isInteger(event.index) &&
            event.index >= 0 &&
            event.index < context.count,
          actions: [
            assign(({ context, event }) => ({
              ...changedSelection(context),
              choices: context.choices.with(event.index, {
                included: event.included,
                shorten: !!context.choices[event.index]?.shorten,
              }),
            })),
            "validate",
          ],
        },
        SELECT_ALL: {
          target: ".paused",
          guard: ({ context }) => !context.timeline,
          actions: [
            assign(({ context, event }) => ({
              ...changedSelection(context),
              previous: context.previous ?? context.choices,
              choices: context.choices.map((choice) => ({
                included: event.included,
                shorten: !!choice?.shorten,
              })),
            })),
            "validate",
          ],
        },
        RESTORE_SELECTION: {
          target: ".paused",
          guard: ({ context }) => !!context.previous,
          actions: [
            assign(({ context }) => ({
              ...changedSelection(context),
              choices: context.previous ?? context.choices,
              previous: undefined,
            })),
            "validate",
          ],
        },
        GO: {
          guard: ({ context, event }) =>
            Number.isInteger(event.index) &&
            event.index >= 0 &&
            event.index < context.count &&
            canCompare(context, event.index, event.mode),
          target: ".playing",
          actions: [
            assign(({ context, event }) => ({
              index: event.index,
              mode:
                event.mode ??
                (context.timeline || context.mode === "Original" ? "Proposed" : context.mode),
              auto: event.mode ? false : context.auto,
            })),
            "restart",
          ],
        },
        MODE: {
          guard: ({ context, event }) => canCompare(context, context.index, event.mode),
          target: ".playing",
          actions: [assign({ mode: ({ event }) => event.mode }), "restart"],
        },
        DECIDE: {
          guard: ({ context, event }) =>
            !context.timeline &&
            (!context.proposal || event.choice !== "Shorten") &&
            (event.index === undefined ||
              (Number.isInteger(event.index) && event.index >= 0 && event.index < context.count)),
          target: ".playing",
          actions: [
            assign(({ context, event }) => ({
              batchId: uid(),
              index: event.index ?? context.index,
              choices: context.choices.with(event.index ?? context.index, {
                included: event.choice !== "Keep",
                shorten:
                  event.choice === "Keep"
                    ? !!context.choices[event.index ?? context.index]?.shorten
                    : event.choice === "Shorten",
              }),
              mode: event.choice === "Keep" ? ("Original" as const) : ("Proposed" as const),
            })),
            "restart",
            "validate",
          ],
        },
        AUTO: { actions: "toggleAuto" },
        REPLAY: { target: ".playing", actions: "restart" },
      },
      states: {
        playing: {
          always: {
            target: "paused",
            guard: ({ context }) => !canCompare(context, context.index, context.mode),
          },
          on: {
            TOGGLE: "paused",
            STOP: [
              {
                guard: ({ context, event }) =>
                  event.playback === context.playback &&
                  event.ended &&
                  context.auto &&
                  context.mode !== "Original" &&
                  context.index + 1 < context.count,
                target: "between",
              },
              {
                guard: ({ context, event }) => event.playback === context.playback && event.ended,
                target: "finished",
              },
              {
                guard: ({ context, event }) => event.playback === context.playback,
                target: "paused",
              },
            ],
          },
        },
        paused: {
          on: {
            TOGGLE: { target: "playing", guard: "playable" },
            APPLY: { target: "#cutReview.applying", guard: "canApply" },
          },
        },
        finished: {
          on: {
            TOGGLE: { target: "playing", actions: "restart", guard: "playable" },
            APPLY: { target: "#cutReview.applying", guard: "canApply" },
          },
        },
        between: {
          on: { TOGGLE: "finished", AUTO: { target: "finished", actions: "toggleAuto" } },
          after: {
            700: {
              target: "playing",
              actions: [
                assign({
                  index: ({ context }) => context.index + 1,
                  mode: ({ context }) => (context.timeline ? "Proposed" : context.mode),
                }),
                "restart",
              ],
            },
          },
        },
      },
    },
  },
});

export function adjusted(range: Range, choice?: Decision): Range {
  // An edge trim has only one side next to speech.
  return choice === "Shorten"
    ? {
        ...range,
        start: range.start + (range.edge === "start" ? 0 : 3),
        end: range.end - (range.edge === "end" ? 0 : 3),
      }
    : range;
}

export function chosenRanges(ranges: Array<Range>, { choices }: Pick<Context, "choices">) {
  return ranges.flatMap((range, index) => {
    const choice = decisionFor(choices[index]);
    return choice === "Keep" ? [] : [adjusted(range, choice)];
  });
}

// Work in original timeline coordinates. Split the video and its linked
// audio together, retaining their original IDs on the first kept segment.
export function cutProject(p: Project, ranges: Array<Range>) {
  const videos = new Map(
    compile(p)
      .clips.filter((c) => c.kind === "video")
      .map((c) => [c.id, c]),
  );
  const segments = new Map<string, Array<{ from: number; frames: number; id: string }>>();
  for (const [clipId, cuts] of Map.groupBy(ranges, (r) => r.clipId)) {
    const video = videos.get(clipId);
    if (!video || video.fade) {
      throw Error("Choose an available recording without a fade.");
    }
    const parts = [];
    let from = 0;
    for (const cut of cuts) {
      const start = cut.start - video.start;
      const end = cut.end - video.start;
      if (
        !Number.isInteger(start) ||
        !Number.isInteger(end) ||
        start < from ||
        (start === from && start !== 0) ||
        end <= start ||
        end > video.frames ||
        (start === 0) !== (cut.edge === "start") ||
        (end === video.frames) !== (cut.edge === "end")
      ) {
        throw Error("These cuts no longer fit the recording.");
      }
      if (start > from) {
        parts.push({ from, frames: start - from, id: parts.length ? uid() : clipId });
      }
      from = end;
    }
    if (from < video.frames) {
      parts.push({ from, frames: video.frames - from, id: parts.length ? uid() : clipId });
    }
    segments.set(clipId, parts);
  }
  const clips = p.clips.flatMap((c) => {
    const parts = segments.get(c.linkedTo ?? c.id);
    if (!parts) {
      return [c];
    }
    return parts.map(({ from, frames, id }, i) => ({
      ...c,
      id: c.linkedTo ? (i ? uid() : c.id) : id,
      linkedTo: c.linkedTo ? id : undefined,
      offset: c.offset + from,
      frames,
      openingHold: shiftedHold(c, from),
    }));
  });
  return { ...p, clips };
}

// Preview the same selection Apply will use. A kept pause stays in the
// preview, and earlier cuts shift both the join and its surrounding audio.
export function cutExample(p: Project, range: Range, mode: Mode, included: Array<Range> = [range]) {
  const proposed = mode === "Proposed";
  const plan = compile(proposed && included.length ? cutProject(p, included) : p);
  const shift = proposed
    ? included.reduce((total, r) => (r.end <= range.start ? total + r.end - r.start : total), 0)
    : 0;
  const join = range.start - shift;
  const removed = proposed && included.some((r) => r.start === range.start && r.end === range.end);
  const end = removed ? join : join + range.end - range.start;
  const context = mode === "Removed only" ? 0 : 2 * fps;
  return previewWindow(plan, join, end, context);
}

export function previewWindow(
  plan: ReturnType<typeof compile>,
  join: number,
  end = join,
  context = 2 * fps,
) {
  const start = Math.max(0, join - context);
  const duration = Math.min(plan.duration, end + context);
  return {
    start,
    join,
    end,
    plan: {
      ...plan,
      duration,
      clips: plan.clips.filter((c) => c.start < duration && c.start + c.frames > start),
    },
  };
}
