import { assign, setup } from "xstate";
import { compile, fps, shiftedHold, uid } from "./model";
import type { PauseReview, Project } from "./model";

export type Range = PauseReview["ranges"][number];
export type Mode = "Proposed" | "Original" | "Removed only";
type Decision = "Cut" | "Keep" | "Shorten";
type Choice = { included: boolean; shorten: boolean };
type Choices = Array<Choice | undefined>;
export function decisionFor(choice?: Choice): Decision | undefined {
  if (!choice) {
    return undefined;
  }
  return !choice.included ? "Keep" : choice.shorten ? "Shorten" : "Cut";
}
type Join = { key: string; skipped: number };
type ReviewInput = { count: number } | { timeline: Array<Join>; reviewed: ReadonlySet<string> };
type Context = {
  batchId: string;
  timeline?: Array<Join>;
  reviewed: ReadonlySet<string>;
  count: number;
  index: number;
  mode: Mode;
  choices: Choices;
  previous?: Choices;
  auto: boolean;
  playback: number;
};
type Event =
  | { type: "GO"; index: number; mode?: Mode }
  | { type: "SELECT"; index: number; included: boolean }
  | { type: "SELECT_ALL"; included: boolean }
  | { type: "RESTORE_SELECTION" }
  | { type: "MODE"; mode: Mode }
  | { type: "DECIDE"; choice: Decision; index?: number }
  | { type: "STOP"; playback: number; ended: boolean }
  | { type: "MARK" | "NEXT_UNREVIEWED" }
  | { type: "REQUEST_CLOSE" | "KEEP_REVIEWING" | "LEAVE" }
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

function canCompare({ timeline }: Context, index: number, mode?: Mode) {
  return (
    !timeline ||
    !mode ||
    mode === "Proposed" ||
    (mode === "Removed only" && timeline[index]?.skipped > 0)
  );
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
  actions: {
    leave: () => {},
    saveProgress: () => {},
    restart: assign({ playback: ({ context }) => context.playback + 1 }),
    toggleAuto: assign({ auto: ({ context }) => !context.auto }),
  },
}).createMachine({
  initial: "transport",
  context: ({ input }) => {
    const timeline = "timeline" in input ? input.timeline : undefined;
    const reviewed = new Set<string>();
    if ("timeline" in input) {
      for (const { key } of input.timeline) {
        if (input.reviewed.has(key)) {
          reviewed.add(key);
        }
      }
    }
    const count = "count" in input ? input.count : input.timeline.length;
    return {
      batchId: uid(),
      count,
      timeline,
      reviewed,
      index: timeline
        ? Math.max(
            0,
            timeline.findIndex((c) => !reviewed.has(c.key)),
          )
        : 0,
      choices: Array.from({ length: count }, () => undefined),
      mode: "Proposed",
      auto: false,
      playback: 0,
    };
  },
  states: {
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
      on: {
        REQUEST_CLOSE: { guard: ({ context }) => !context.timeline, target: "confirmingExit" },
        MARK: {
          guard: ({ context }) => !!context.timeline?.[context.index],
          actions: [
            assign({
              reviewed: ({ context }) => {
                const key = context.timeline?.[context.index].key;
                const marked = new Set(context.reviewed);
                if (key && !marked.delete(key)) {
                  marked.add(key);
                }
                return marked;
              },
            }),
            "saveProgress",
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
        SELECT: {
          guard: ({ context, event }) =>
            !context.timeline &&
            Number.isInteger(event.index) &&
            event.index >= 0 &&
            event.index < context.count,
          actions: assign(({ context, event }) => ({
            batchId: uid(),
            choices: context.choices.with(event.index, {
              included: event.included,
              shorten: !!context.choices[event.index]?.shorten,
            }),
          })),
        },
        SELECT_ALL: {
          guard: ({ context }) => !context.timeline,
          actions: assign(({ context, event }) => ({
            batchId: uid(),
            previous: context.previous ?? context.choices,
            choices: context.choices.map((choice) => ({
              included: event.included,
              shorten: !!choice?.shorten,
            })),
          })),
        },
        RESTORE_SELECTION: {
          guard: ({ context }) => !!context.previous,
          actions: assign(({ context }) => ({
            batchId: uid(),
            choices: context.previous ?? context.choices,
            previous: undefined,
          })),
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
          ],
        },
        AUTO: { actions: "toggleAuto" },
        REPLAY: { target: ".playing", actions: "restart" },
      },
      states: {
        playing: {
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
        paused: { on: { TOGGLE: "playing" } },
        finished: { on: { TOGGLE: { target: "playing", actions: "restart" } } },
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
  // The scan already leaves three frames at each end. Leave three more per
  // side for a gentler join without widening the proposed removal.
  return choice === "Shorten" ? { start: range.start + 3, end: range.end - 3 } : range;
}

export function chosenRanges(ranges: Array<Range>, { choices }: Context) {
  return ranges.flatMap((range, index) => {
    const choice = decisionFor(choices[index]);
    return choice === "Keep" ? [] : [adjusted(range, choice)];
  });
}

// Split only the affected recording and its linked audio. Work in original
// clip coordinates throughout so earlier cuts cannot shift a later decision.
export function cutProject(p: Project, clipId: string, ranges: Array<Range>) {
  const video = p.clips.find((clip) => clip.id === clipId && clip.track === "video");
  if (!video || !p.assets.some((a) => a.id === video.asset && a.kind === "video")) {
    throw Error("Select a recording to review.");
  }
  if (video.fade) {
    throw Error("Turn off the video fade before reviewing pauses.");
  }
  const parts: Array<{ from: number; frames: number }> = [];
  let from = 0;
  for (const { start, end } of ranges) {
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start <= from ||
      end <= start ||
      end >= video.frames
    ) {
      throw Error("These cuts no longer fit the recording.");
    }
    parts.push({ from, frames: start - from });
    from = end;
  }
  parts.push({ from, frames: video.frames - from });
  const ids = parts.map((_, i) => (i ? uid() : clipId));
  const clips = p.clips.flatMap((c) => {
    if (c.id !== clipId && c.linkedTo !== clipId) {
      return [c];
    }
    return parts.map(({ from, frames }, i) => ({
      ...c,
      id: c.linkedTo ? (i ? uid() : c.id) : ids[i],
      linkedTo: c.linkedTo ? ids[i] : undefined,
      offset: c.offset + from,
      frames,
      openingHold: shiftedHold(c, from),
    }));
  });
  return { ...p, clips };
}

export function cutExample(p: Project, clipId: string, range: Range, mode: Mode) {
  const original = compile(p);
  const clip = original.clips.find((c) => c.id === clipId);
  if (!clip) {
    throw Error("Missing recording.");
  }
  const plan = mode === "Proposed" ? compile(cutProject(p, clipId, [range])) : original;
  const join = clip.start + range.start;
  const end = mode === "Proposed" ? join : clip.start + range.end;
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
