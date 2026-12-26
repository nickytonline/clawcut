import { assign, setup } from "xstate";
import { compile, fps, shiftedHold, uid } from "./model";
import type { PauseReview, Project } from "./model";

export type Range = PauseReview["ranges"][number];
export type Mode = "Proposed" | "Original" | "Removed only";
type Decision = "Cut" | "Keep" | "Shorten";
type Context = {
  batchId: string;
  count: number;
  index: number;
  mode: Mode;
  choices: Record<number, Decision>;
  includePending: boolean;
  auto: boolean;
  playback: number;
};
type Event =
  | { type: "GRANT" | "REVOKE" | "CONSUME" }
  | { type: "GO"; index: number; mode?: Mode }
  | { type: "EXCEPTION"; index: number }
  | { type: "MODE"; mode: Mode }
  | { type: "DECIDE"; choice: Decision }
  | { type: "STOP"; playback: number; ended: boolean }
  | { type: "TOGGLE" | "ALL" | "AUTO" | "INCLUDE" | "REPLAY" };

// A completed example can advance, but comparing the original always waits.
// A new playback ID discards callbacks from a previous example or comparison.
export const cutReview = setup({
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, typescript/no-unnecessary-type-assertion
  types: {} as { input: { count: number }; context: Context; events: Event },
  actions: {
    restart: assign({ playback: ({ context }) => context.playback + 1 }),
    toggleAuto: assign({ auto: ({ context }) => !context.auto }),
  },
}).createMachine({
  type: "parallel",
  context: ({ input }) => ({
    batchId: uid(),
    count: input.count,
    index: 0,
    choices: {},
    mode: "Proposed",
    auto: false,
    includePending: true,
    playback: 0,
  }),
  states: {
    access: {
      initial: "locked",
      on: {
        DECIDE: { target: ".locked", actions: assign({ batchId: () => uid() }) },
        EXCEPTION: { target: ".locked", actions: assign({ batchId: () => uid() }) },
        INCLUDE: { target: ".locked", actions: assign({ batchId: () => uid() }) },
      },
      states: {
        locked: { on: { GRANT: { target: "allowed", actions: assign({ batchId: () => uid() }) } } },
        allowed: { on: { REVOKE: "locked", CONSUME: "locked" } },
      },
    },
    transport: {
      initial: "paused",
      on: {
        ALL: {
          target: ".playing",
          actions: [assign({ index: 0, auto: true, mode: "Proposed" }), "restart"],
        },
        EXCEPTION: {
          guard: ({ context, event }) =>
            Number.isInteger(event.index) && event.index >= 0 && event.index < context.count,
          actions: assign(({ context, event }) => ({
            choices: {
              ...context.choices,
              [event.index]:
                context.choices[event.index] === "Keep" ? ("Cut" as const) : ("Keep" as const),
            },
          })),
        },
        GO: {
          guard: ({ context, event }) =>
            Number.isInteger(event.index) && event.index >= 0 && event.index < context.count,
          target: ".playing",
          actions: [
            assign(({ context, event }) => ({
              index: event.index,
              mode: event.mode ?? (context.mode === "Original" ? "Proposed" : context.mode),
              auto: event.mode ? false : context.auto,
            })),
            "restart",
          ],
        },
        MODE: {
          target: ".playing",
          actions: [assign({ mode: ({ event }) => event.mode }), "restart"],
        },
        DECIDE: {
          target: ".playing",
          actions: [
            assign(({ context, event }) => ({
              choices: { ...context.choices, [context.index]: event.choice },
              mode: event.choice === "Keep" ? ("Original" as const) : ("Proposed" as const),
            })),
            "restart",
          ],
        },
        INCLUDE: { actions: assign({ includePending: ({ context }) => !context.includePending }) },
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
              actions: [assign({ index: ({ context }) => context.index + 1 }), "restart"],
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

export function chosenRanges(ranges: Array<Range>, { choices, includePending }: Context) {
  return ranges.flatMap((range, index) => {
    const choice = choices[index];
    return choice === "Keep" || (!choice && !includePending) ? [] : [adjusted(range, choice)];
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
