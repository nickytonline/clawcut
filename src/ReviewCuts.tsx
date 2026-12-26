import { useMachine } from "@xstate/react";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronRight,
  Circle,
  ListVideo,
  Pause,
  Play,
  RotateCcw,
  Scissors,
  Volume2,
  VolumeX,
} from "lucide-react";
import { isElement } from "./dom";
import {
  useImperativeHandle,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { KeyboardEvent } from "react";
import { createStore, useStore } from "zustand";
import type { ActorRefFrom } from "xstate";
import { adjusted, chosenRanges, cutExample, cutProject, cutReview } from "./cut-review";
import type { Range } from "./cut-review";
import { compile, fps, pauseReview, time, uid } from "./model";
import type { Project, PauseReview } from "./model";
import { TimelinePreview } from "./TimelinePreview";
import { Button } from "./ui";
import type { Workspace } from "./useEditorWorkspace";

type Props = { workspace: Workspace; session: string };
type Send = ActorRefFrom<typeof cutReview>["send"];
const seconds = (frames: number) => Number((frames / fps).toFixed(2)) + "s";
const elapsed = (frames: number) =>
  frames < 60 * fps
    ? seconds(frames)
    : Math.floor(frames / (60 * fps)) + "m " + seconds(frames % (60 * fps));
const duration = (range: Range) => seconds(range.end - range.start);
const modes = ["Proposed", "Original", "Removed only"] as const;

export function ReviewCuts({ workspace, session }: Props) {
  const { revision, preview, p, selected, clientClipId } = workspace;
  const [source] = useState(() => ({
    revision,
    at: preview.clock.getState(),
    selected: clientClipId ?? selected,
    proposal:
      !clientClipId && preview.pending?.revision === revision && preview.pending.cuts
        ? preview.pending
        : undefined,
  }));
  const scan = useQuery({
    queryKey: [
      "reviewPauses",
      session,
      source.revision,
      source.selected,
      source.at,
      source.proposal?.request,
    ],
    retry: false,
    gcTime: 0,
    staleTime: Infinity,
    enabled: revision === source.revision && !source.proposal,
    queryFn: async ({ signal }) => {
      const request = uid();
      const cancel = () =>
        void window.desktop.invoke("cancelPauseScan", { id: session, request }).catch(() => {});
      signal.addEventListener("abort", cancel, { once: true });
      try {
        return pauseReview.parse(
          await window.desktop.invoke("reviewPauses", {
            id: session,
            request,
            project: p,
            selected: source.selected,
            at: source.at,
          }),
        );
      } finally {
        signal.removeEventListener("abort", cancel);
      }
    },
  });
  if (revision !== source.revision) {
    return <p role="alert">The timeline changed. Close and reopen Review cuts.</p>;
  }
  const cuts = source.proposal?.cuts ?? scan.data;
  if (!cuts) {
    if (scan.error) {
      return (
        <div role="alert">
          {scan.error.message.replace(/^Error invoking remote method 'editor': (?:Error: )?/, "")}
          <button type="button" className="soft mt-4" onClick={() => void scan.refetch()}>
            Retry scan
          </button>
        </div>
      );
    }
    return <p role="status">Finding pauses locally… Close to cancel.</p>;
  }
  if (!cuts.ranges.length) {
    return (
      <p role="status">
        No pauses of at least half a second inside this clip. Your timeline is unchanged.
      </p>
    );
  }
  return (
    <CutList
      workspace={workspace}
      session={session}
      cuts={cuts}
      request={source.proposal?.request}
    />
  );
}

function CutList({
  workspace,
  session,
  cuts,
  request,
}: Props & { cuts: PauseReview; request?: string }) {
  const { p, edit, history, show, preview, revision, projectStore, clientClipId } = workspace;
  const { ranges, clipId } = cuts;
  const [state, send, actor] = useMachine(cutReview, { input: { count: ranges.length } });
  const { index, mode, choices, auto, includePending, playback } = state.context;
  const playing = state.matches({ transport: "playing" });
  const between = state.matches({ transport: "between" });
  const clip = useMemo(() => compile(p).clips.find((c) => c.id === clipId), [p, clipId]);
  const active = useRef<HTMLButtonElement>(null);
  const region = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    region.current?.focus();
  }, []);
  useLayoutEffect(() => {
    active.current?.scrollIntoView?.({ block: "nearest" });
  }, [index]);

  const asset = p.assets.find((a) => a.id === clip?.asset);
  const included = chosenRanges(ranges, state.context);
  const removed = included.reduce((total, r) => total + r.end - r.start, 0);
  const pending = ranges.length - Object.keys(choices).length;
  const limit = Math.floor(
    (500 - p.clips.length) / (p.clips.some((c) => c.linkedTo === clipId) ? 2 : 1),
  );
  const independent = p.clips.some((c) => c.track !== "video" && !c.linkedTo);
  const current = adjusted(ranges[index], choices[index]);
  const allowed = state.matches({ access: "allowed" });
  useImperativeHandle(workspace.cutControls, () => ({
    status: {
      batchId: state.context.batchId,
      clipId,
      count: ranges.length,
      current: index + 1,
      included: included.length,
      canApply: allowed,
    },
    control(input) {
      const live = actor.getSnapshot();
      if (
        !clip ||
        live.context.batchId !== input.batchId ||
        state.context.batchId !== input.batchId ||
        projectStore.getState().revision !== revision
      ) {
        return { status: "review_changed" };
      }
      if (input.action === "apply") {
        if (!live.can({ type: "CONSUME" })) {
          return { status: "permission_required" };
        }
        send({ type: "CONSUME" });
        return { status: apply() ? "applied" : "review_changed" };
      }
      const i = (input.cut ?? 0) - 1;
      if (!ranges[i]) {
        return { status: "review_changed" };
      }
      const decision = choices[i];
      const range = adjusted(ranges[i], decision);
      if (input.action === "play") {
        send({ type: "GO", index: i, mode: input.mode ?? "Proposed" });
      }
      return {
        status: input.action === "play" ? "playing" : "inspected",
        cut: i + 1,
        start: clip.start + range.start,
        end: clip.start + range.end,
        decision: decision ?? "undecided",
        included: decision ? decision !== "Keep" : includePending,
      };
    },
  }));
  if (!clip) {
    return <p role="alert">This recording is no longer available.</p>;
  }
  function apply() {
    if (
      !included.length ||
      included.length > limit ||
      projectStore.getState().revision !== revision
    ) {
      return;
    }
    if (!edit(cutProject(p, clipId, included))) {
      return false;
    }
    if (request) {
      history.recordEdit(request);
      preview.sendReview({ type: "RESET" });
    }
    return true;
  }
  function shortcuts(event: KeyboardEvent) {
    if (
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      (isElement(event.target) && event.target.matches("input"))
    ) {
      return;
    }
    switch (event.key.toLowerCase()) {
      case "arrowright":
      case "arrowdown":
        send({ type: "GO", index: index + 1 });
        break;
      case "arrowleft":
      case "arrowup":
        send({ type: "GO", index: index - 1 });
        break;
      case "k":
        send({ type: "DECIDE", choice: "Keep" });
        break;
      case "c":
        send({ type: "DECIDE", choice: "Cut" });
        break;
      case "o":
        send({ type: "MODE", mode: mode === "Original" ? "Proposed" : "Original" });
        break;
      case " ":
        if (isElement(event.target) && event.target.closest("button")) {
          return;
        }
        send({ type: "TOGGLE" });
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
  }
  const next = ranges[index + 1];
  const currentStart = clip.start + current.start;
  return (
    <div
      className="cut-review"
      role="group"
      aria-label="Cut review controls"
      tabIndex={-1}
      ref={region}
      onKeyDown={shortcuts}
    >
      <div className="row mb-4">
        <div className="min-w-0 truncate text-(--dim)">
          {clientClipId ? "MCP request · " : request ? "Agent suggestion · " : ""}
          {asset?.name} · {ranges.length} {ranges.length === 1 ? "pause" : "pauses"} found
        </div>
        <div className="flex items-center gap-4">
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={auto} onChange={() => send({ type: "AUTO" })} />{" "}
            Auto-advance
          </label>
          <button type="button" className="soft" onClick={() => send({ type: "ALL" })}>
            <ListVideo />
            Review all
          </button>
        </div>
      </div>
      <div className="cut-body">
        <div className="flex min-w-0 flex-col gap-3">
          <div className="row">
            <strong className="text-[15px]" aria-live="polite">
              Cut {index + 1} of {ranges.length}
            </strong>
            <span className="font-mono text-(--dim)">
              {time(currentStart)} – {time(clip.start + current.end)} · {duration(current)}
            </span>
          </div>
          <Example
            key={[playback, current.start, current.end].join("-")}
            {...{ session, mode, playing, between, send, playback, clipId, p }}
            range={current}
            muted={preview.muted}
            mute={preview.mute}
            finished={state.matches({ transport: "finished" })}
          />
          <div className="row">
            <button
              type="button"
              className="soft"
              title="Previous cut (←)"
              disabled={!index}
              onClick={() => send({ type: "GO", index: index - 1 })}
            >
              <ArrowLeft />
              Previous
            </button>
            <div className="cut-options" role="group" aria-label="Decision for this cut">
              {(["Keep", "Shorten", "Cut"] as const).map((choice) => (
                <button
                  key={choice}
                  type="button"
                  title={
                    choice === "Keep"
                      ? "Keep the entire pause (K)"
                      : choice === "Shorten"
                        ? "Leave 0.4s of the pause"
                        : "Leave 0.2s of the pause (C)"
                  }
                  aria-pressed={choices[index] === choice}
                  onClick={() => send({ type: "DECIDE", choice })}
                >
                  {choice === "Keep"
                    ? "Keep footage"
                    : choice === "Shorten"
                      ? "Leave 0.4s"
                      : "Cut to 0.2s"}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="soft"
              title="Next cut (→)"
              disabled={!next}
              onClick={() => send({ type: "GO", index: index + 1 })}
            >
              Next
              <ArrowRight />
            </button>
          </div>
          <div className="row text-xs text-(--dim)">
            <span>← → Navigate · K Keep · C Cut · O Compare</span>
            <span>{next ? "Up next · " + time(clip.start + next.start) : "Last cut"}</span>
          </div>
        </div>
        <div className="cut-queue">
          <div className="row border-b border-(--line) px-3 py-2 text-xs font-semibold text-(--dim)">
            <span>Original timeline</span>
            <span>{pending} undecided</span>
          </div>
          <ol aria-label="Proposed cuts">
            {ranges.map((range, i) => {
              const choice = choices[i];
              const keep = choice === "Keep";
              const adjustedRange = adjusted(range, choice);
              return (
                <li key={range.start} data-current={i === index} data-kept={keep}>
                  <button
                    className="cut-item"
                    ref={i === index ? active : undefined}
                    type="button"
                    aria-current={i === index ? "true" : undefined}
                    onClick={() => send({ type: "GO", index: i })}
                  >
                    <span>{i + 1}</span>
                    <span>
                      <b>{time(clip.start + adjustedRange.start)}</b>
                      <small>
                        {keep
                          ? "Kept"
                          : choice === "Shorten"
                            ? "Shortened"
                            : choice
                              ? "Cut"
                              : "Pause"}{" "}
                        · {duration(adjustedRange)}
                      </small>
                    </span>
                    {i === index ? <ChevronRight /> : choice ? <Check /> : <Circle />}
                  </button>
                  <button
                    type="button"
                    className="cut-keep"
                    aria-label={(keep ? "Restore cut " : "Keep footage ") + (i + 1)}
                    onClick={() => send({ type: "EXCEPTION", index: i })}
                  >
                    {keep ? "Restore" : "Keep"}
                  </button>
                </li>
              );
            })}
          </ol>
        </div>
      </div>
      {independent && (
        <p className="mt-3 text-xs text-(--warning)">
          Independent audio stays at its original time and may go out of sync.
        </p>
      )}
      {included.length > limit && (
        <p role="alert" className="mt-3 text-(--warning)">
          This project has room for {limit} cuts. Exclude undecided cuts or keep more footage.
        </p>
      )}
      <div className="cut-footer">
        <div>
          <strong className="flex items-center gap-2" aria-live="polite">
            <Scissors />
            {elapsed(removed)} removed · Clip {elapsed(clip.frames)} →{" "}
            {elapsed(clip.frames - removed)}
          </strong>
          <label className="mt-1 flex items-center gap-2 text-(--dim)">
            <input
              type="checkbox"
              checked={includePending}
              disabled={!pending}
              onChange={() => send({ type: "INCLUDE" })}
            />
            Include {pending} undecided {pending === 1 ? "cut" : "cuts"}
          </label>
        </div>
        <label
          className="ml-auto flex items-center gap-2 text-xs"
          title="Any local MCP client may apply this exact selection once. Changing a decision revokes access."
        >
          <input
            type="checkbox"
            aria-label="Allow MCP to apply once"
            checked={allowed}
            disabled={!included.length || included.length > limit}
            onChange={() => send({ type: allowed ? "REVOKE" : "GRANT" })}
          />
          Allow MCP to apply once
        </label>
        <button type="button" className="soft" onClick={() => show("")}>
          Cancel
        </button>
        <button
          type="button"
          className="primary"
          disabled={!included.length || included.length > limit}
          onClick={apply}
        >
          Apply {included.length} {included.length === 1 ? "cut" : "cuts"}
        </button>
      </div>
    </div>
  );
}

function Example({
  session,
  p,
  clipId,
  range,
  mode,
  playing,
  between,
  finished,
  playback,
  send,
  muted,
  mute,
}: {
  session: string;
  p: Project;
  clipId: string;
  range: Range;
  mode: (typeof modes)[number];
  playing: boolean;
  between: boolean;
  finished: boolean;
  playback: number;
  send: Send;
  muted: boolean;
  mute: (value: boolean) => void;
}) {
  const [example] = useState(() => cutExample(p, clipId, range, mode));
  const { plan, start, join, end } = example;
  const [clock] = useState(() => createStore(() => start));
  const at = useStore(clock);
  const stop = useCallback(
    () => send({ type: "STOP", playback, ended: clock.getState() === plan.duration - 1 }),
    [clock, plan, playback, send],
  );
  const percent = (value: number) => (100 * (value - start)) / (plan.duration - start) + "%";
  return (
    <>
      <div className="cut-stage">
        <TimelinePreview
          id={session}
          playing={playing}
          plan={plan}
          clock={clock}
          muted={muted}
          stop={stop}
        />
        {between && (
          <span className="absolute inset-0 grid place-items-center bg-black/65 font-semibold text-white">
            Next cut…
          </span>
        )}
      </div>
      <div className="cut-progress" aria-hidden="true">
        <div className="absolute inset-y-0 left-0 bg-(--dim)" style={{ width: percent(at + 1) }} />
        <div
          className="cut-mark"
          style={{
            left: percent(join),
            width: (100 * (end - join)) / (plan.duration - start) + "%",
          }}
        />
        <div className="absolute -inset-y-1 w-0.5 bg-(--text)" style={{ left: percent(at) }} />
      </div>
      <div className="row">
        <div className="flex items-center">
          <Button
            label={playing || between ? "Pause review" : finished ? "Replay cut" : "Play cut"}
            onClick={() => send({ type: "TOGGLE" })}
          >
            {playing || between ? <Pause /> : finished ? <RotateCcw /> : <Play />}
          </Button>
          <Button label={muted ? "Unmute review" : "Mute review"} onClick={() => mute(!muted)}>
            {muted ? <VolumeX /> : <Volume2 />}
          </Button>
        </div>
        <div className="cut-options" role="group" aria-label="Playback comparison">
          {modes.map((item) => (
            <button
              key={item}
              type="button"
              aria-pressed={item === mode}
              onClick={() => send({ type: "MODE", mode: item })}
            >
              {item}
            </button>
          ))}
        </div>
        <span className="min-w-16 text-right font-mono text-xs">
          {seconds(plan.duration - start)}
        </span>
      </div>
    </>
  );
}
