import { useMachine } from "@xstate/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  ArrowRight,
  Captions,
  ListVideo,
  Pause,
  Play,
  RotateCcw,
  Scissors,
  Volume2,
  VolumeX,
} from "lucide-react";
import {
  useImperativeHandle,
  useId,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { createStore, useStore } from "zustand";
import type { ActorRefFrom, SnapshotFrom } from "xstate";
import {
  decisionFor,
  adjusted,
  chosenRanges,
  cutExample,
  cutProject,
  cutReview,
} from "./cut-review";
import type { Range } from "./cut-review";
import { navigateCuts, useActiveCutRow } from "./cut-navigation";
import { isElement } from "./dom";
import {
  compile,
  fps,
  pauseReview,
  pauseTargets,
  samePauseTargets,
  pauseCost,
  time,
  uid,
} from "./model";
import type { Project, PauseReview } from "./model";
import { TimelinePreview } from "./TimelinePreview";
import { Button, Modal } from "./ui";
import type { Workspace } from "./useEditorWorkspace";

type Props = { workspace: Workspace; session: string };
type Send = ActorRefFrom<typeof cutReview>["send"];
const seconds = (frames: number) => Number((frames / fps).toFixed(2)) + "s";
const elapsed = (frames: number) =>
  frames < 60 * fps
    ? seconds(frames)
    : Math.floor(frames / (60 * fps)) + "m " + seconds(frames % (60 * fps));
const duration = (range: { start: number; end: number }) => seconds(range.end - range.start);
const padding = (range: Range, shorten: boolean) =>
  seconds((range.edge ? 3 : 6) * (shorten ? 2 : 1));
const modes = ["Proposed", "Original", "Removed only"] as const;

export function ReviewCuts({ workspace, session }: Props) {
  const { revision, preview, p, selected, batch, pauseSource } = workspace;
  const [source] = useState(() => {
    const mcp = pauseSource?.kind === "mcp" ? pauseSource : undefined;
    const clipIds = pauseTargets(
      compile(p).clips,
      mcp?.clipId ?? selected,
      mcp?.clipId ? [] : batch,
    );
    const pending = preview.pending;
    // Opening the Agent's proposal keeps its exact snapshot even if the user
    // has since selected another clip. Toolbar scans follow the live selection.
    const proposal =
      !mcp &&
      pending?.revision === revision &&
      pending.cuts &&
      (pauseSource?.kind === "agent" || samePauseTargets(pending.cuts, clipIds))
        ? pending
        : undefined;
    const cached =
      !pauseSource && samePauseTargets(workspace.lastScan, clipIds)
        ? workspace.lastScan
        : undefined;
    return {
      revision,
      clipIds,
      includeEdges: mcp?.includeEdges ?? false,
      cuts: mcp?.prepared ?? proposal?.cuts ?? cached,
      request: proposal?.request,
    };
  });
  const scan = useQuery({
    queryKey: [
      "reviewPauses",
      session,
      source.revision,
      source.clipIds,
      source.includeEdges,
      source.request,
    ],
    retry: false,
    gcTime: 0,
    staleTime: Infinity,
    enabled: revision === source.revision && !source.cuts && pauseSource?.kind !== "agent",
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
            clipIds: source.clipIds,
            includeEdges: source.includeEdges,
          }),
        );
      } finally {
        signal.removeEventListener("abort", cancel);
      }
    },
  });
  if (revision !== source.revision || (pauseSource?.kind === "agent" && !source.cuts)) {
    return <p role="alert">The timeline changed. Close and reopen Review cuts.</p>;
  }
  const cuts = source.cuts ?? scan.data;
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
    return <p role="status">No pauses found. Your timeline is unchanged.</p>;
  }
  return <CutList workspace={workspace} session={session} cuts={cuts} request={source.request} />;
}

function CutList({
  workspace,
  session,
  cuts,
  request,
}: Props & { cuts: PauseReview; request?: string }) {
  const { p, edit, history, show, preview, revision, projectStore, pauseSource } = workspace;
  const { ranges } = cuts;
  const client = useQueryClient();
  const [state, send, actor] = useMachine(
    cutReview.provide({
      actions: {
        leave: () => {
          if (!request) {
            client.setQueryData(["lastPauseScan", revision], cuts);
          }
          workspace.fail("");
          show("");
        },
      },
    }),
    { input: { count: ranges.length } },
  );
  const { index, mode, choices, auto } = state.context;
  const clipId = ranges[index].clipId;
  const clips = useMemo(() => compile(p).clips, [p]);
  const clip = clips.find((c) => c.id === clipId);
  const targets = new Set(cuts.clipIds);
  const frames = clips.reduce((sum, c) => sum + (targets.has(c.id) ? c.frames : 0), 0);
  const asset = p.assets.find((a) => a.id === clip?.asset);
  const included = useMemo(() => chosenRanges(ranges, { choices }), [ranges, choices]);
  const removed = included.reduce((total, r) => total + r.end - r.start, 0);
  const cost = useMemo(() => pauseCost(p), [p]);
  const limit = 500 - p.clips.length;
  const withinLimit = included.reduce((sum, range) => sum + cost(range), 0) <= limit;
  const independent = p.clips.some((c) => c.track !== "video" && !c.linkedTo);
  const current = adjusted(ranges[index], decisionFor(choices[index]));
  const kept = decisionFor(choices[index]) === "Keep";
  const example = useMemo(() => {
    const range = adjusted(ranges[index], decisionFor(choices[index]));
    return clip && cutExample(p, range, mode, included);
  }, [clip, p, ranges, index, choices, mode, included]);
  const busy = !!workspace.files.busy;
  function requestClose() {
    send({ type: "REQUEST_CLOSE" });
  }
  useImperativeHandle(workspace.cutControls, () => ({
    requestClose,
    status: state.matches("transport")
      ? {
          batchId: state.context.batchId,
          clipId,
          count: ranges.length,
          current: index + 1,
          included: included.length,
          removedFrames: removed,
          withinLimit,
        }
      : undefined,
    control(input) {
      const live = actor.getSnapshot();
      if (
        !live.matches("transport") ||
        !clip ||
        live.context.batchId !== input.batchId ||
        state.context.batchId !== input.batchId ||
        projectStore.getState().revision !== revision
      ) {
        return { status: "review_changed" };
      }
      if (input.action === "apply") {
        if (busy) {
          return { error: "busy" };
        }
        return { status: apply() ? "applied" : "review_changed" };
      }
      const i = (input.cut ?? 0) - 1;
      if (!ranges[i]) {
        return { status: "review_changed" };
      }
      const decision = decisionFor(choices[i]);
      const range = adjusted(ranges[i], decision);
      if (input.action === "play") {
        send({ type: "GO", index: i, mode: input.mode ?? "Proposed" });
      }
      return {
        status: input.action === "play" ? "playing" : "inspected",
        cut: i + 1,
        start: range.start,
        end: range.end,
        decision: decision ?? "undecided",
        included: decision !== "Keep",
      };
    },
  }));
  if (!clip || !example) {
    return <p role="alert">This recording is no longer available.</p>;
  }
  function apply() {
    if (busy || !included.length || !withinLimit || projectStore.getState().revision !== revision) {
      return;
    }
    if (!edit(cutProject(p, included))) {
      return false;
    }
    if (request) {
      history.recordEdit(request);
      preview.sendReview({ type: "RESET" });
    }
    return true;
  }
  const next = ranges[index + 1];
  const shorter = padding(current, true);
  const normal = padding(current, false);
  return (
    <CutReviewLayout
      state={state}
      send={send}
      queue={
        <CutQueue
          rows={ranges.map((range, i) => {
            const choice = decisionFor(choices[i]);
            return {
              ...adjusted(range, choice),
              included: choice !== "Keep",
              description:
                choice === "Keep" ? "Kept" : "Leave " + padding(range, choice === "Shorten"),
            };
          })}
          frames={frames}
          context={state.context}
          {...{ send, removed }}
          apply={!busy && included.length && withinLimit ? apply : undefined}
          cancel={requestClose}
        >
          {busy && (
            <div role="status">Waiting for the file operation to finish before applying cuts.</div>
          )}
          {independent && (
            <div className="text-xs text-(--warning)">
              Independent audio stays in place and may go out of sync.
            </div>
          )}
          {!withinLimit && (
            <div role="alert" className="text-(--warning)">
              These cuts would exceed the 500-clip limit. Uncheck some cuts
              {ranges.some(
                (range, i) => decisionFor(choices[i]) !== "Keep" && cost(range) <= limit,
              ) && (
                <>
                  {" "}
                  or{" "}
                  <button
                    type="button"
                    className="cut-restore"
                    onClick={(event) => {
                      send({ type: "FIT", ranges, limit, costs: ranges.map(cost) });
                      event.currentTarget
                        .closest(".cut-queue")
                        ?.querySelector<HTMLInputElement>(".cut-heading input")
                        ?.focus();
                    }}
                  >
                    select the longest checked cuts that fit
                  </button>
                </>
              )}
              .
            </div>
          )}
        </CutQueue>
      }
      confirmation={
        state.matches("confirmingExit") && (
          <LeaveReview
            changed={choices.some((choice) => choice && (!choice.included || choice.shorten))}
            send={send}
          />
        )
      }
    >
      <div className="row">
        <div className="min-w-0 truncate text-(--dim)">
          {pauseSource?.kind === "mcp"
            ? "MCP proposal · "
            : request
              ? "Agent proposal · "
              : "Proposed · "}
          {asset?.name} · {ranges.length} {ranges.length === 1 ? "pause" : "pauses"} found
          {cuts.skipped > 0 && " · " + cuts.skipped + " skipped"}
        </div>
        <PlaySequence {...{ auto, send }} />
      </div>
      <div className="row">
        <strong className="text-[15px]" aria-live="polite">
          Cut {index + 1} of {ranges.length}
        </strong>
        <span className="font-mono text-(--dim)">
          {time(current.start)} – {time(current.end)} · {duration(current)}
        </span>
      </div>
      <Example
        {...{ session, mode, state, send, example, p, kept }}
        muted={preview.muted}
        mute={preview.mute}
      />
      <NavigateCuts index={index} next={!!next} send={send}>
        <div className="cut-options" role="group" aria-label="Decision for this cut">
          {(["Keep", "Shorten", "Cut"] as const).map((choice) => (
            <button
              key={choice}
              type="button"
              title={
                choice === "Keep"
                  ? "Keep the entire pause (K)"
                  : choice === "Shorten"
                    ? "Leave " + shorter + " of the pause"
                    : "Leave " + normal + " of the pause (C)"
              }
              aria-keyshortcuts={choice === "Keep" ? "K" : choice === "Cut" ? "C" : undefined}
              aria-pressed={(decisionFor(choices[index]) ?? "Cut") === choice}
              onClick={() => send({ type: "DECIDE", choice })}
            >
              {choice === "Keep"
                ? "Keep footage"
                : choice === "Shorten"
                  ? "Leave " + shorter
                  : "Leave " + normal}
            </button>
          ))}
        </div>
      </NavigateCuts>
      <div className="row text-xs text-(--dim)">
        <span>← → Navigate · K Keep · C Cut · O Compare</span>
        <span>{next ? "Up next · " + time(next.start) : "Last cut"}</span>
      </div>
    </CutReviewLayout>
  );
}

export function CutReviewLayout({
  state,
  send,
  queue,
  confirmation,
  children,
}: {
  state: SnapshotFrom<typeof cutReview>;
  send: Send;
  queue: ReactNode;
  confirmation?: ReactNode;
  children: ReactNode;
}) {
  const region = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    region.current?.querySelector<HTMLButtonElement>(".cut-play")?.focus({ preventScroll: true });
  }, []);
  return (
    <div
      className="cut-review"
      role="group"
      aria-label="Cut review controls"
      ref={region}
      onKeyDown={(event) => cutShortcuts(event, state, send)}
    >
      <div className="cut-body">
        <div className="cut-viewer flex min-w-0 flex-col gap-3">{children}</div>
        {queue}
      </div>
      {confirmation}
    </div>
  );
}

function cutShortcuts(event: KeyboardEvent, state: SnapshotFrom<typeof cutReview>, send: Send) {
  if (
    !state.matches("transport") ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    (isElement(event.target) && event.target.closest(".cut-jump"))
  ) {
    return;
  }
  const { index, mode, count } = state.context;
  const focused = navigateCuts(event, index, count, send);
  if (event.defaultPrevented) {
    return;
  }
  switch (event.key.toLowerCase()) {
    case "k":
      send({ type: "DECIDE", index: focused, choice: "Keep" });
      break;
    case "c":
      send({ type: "DECIDE", index: focused, choice: "Cut" });
      break;
    case "o": {
      const compare = mode === "Original" && focused === index ? "Proposed" : "Original";
      send(
        focused === index
          ? { type: "MODE", mode: compare }
          : { type: "GO", index: focused, mode: compare },
      );
      break;
    }
    case " ":
      if (isElement(event.target) && event.target.closest("button,input")) {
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

export function LeaveReview({
  changed,
  send,
  cached = true,
}: {
  changed: boolean;
  send: Send;
  cached?: boolean;
}) {
  const description = useId();
  const keep = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    keep.current?.focus();
  }, []);
  const stay = () => send({ type: "KEEP_REVIEWING" });
  return (
    <Modal guardEscape title="Leave cut review?" descriptionId={description} close={stay}>
      <p id={description}>
        {changed && "Leaving discards your cut choices. "}
        Your timeline will stay unchanged.{" "}
        {cached
          ? "Reopen these suggestions from the same selection."
          : "You can start a new transcript review later."}
      </p>
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <button type="button" className="primary" ref={keep} onClick={stay}>
          Keep reviewing
        </button>
        <button
          type="button"
          className="soft"
          onClick={(event) => {
            // Close the inner dialog first so the outer dialog can restore focus.
            event.currentTarget.closest("dialog")?.close?.();
            send({ type: "LEAVE" });
          }}
        >
          Leave review
        </button>
      </div>
    </Modal>
  );
}

export function CutQueue({
  rows,
  frames,
  context,
  send,
  removed,
  apply,
  cancel,
  children,
}: {
  rows: Array<{ start: number; end: number; included: boolean; description: ReactNode }>;
  frames: number;
  context: SnapshotFrom<typeof cutReview>["context"];
  send: Send;
  removed: number;
  apply?: () => void;
  cancel: () => void;
  children?: ReactNode;
}) {
  const { index, previous } = context;
  const page = Math.floor(index / 100) * 100;
  const first = Math.max(0, page - 10),
    end = Math.min(rows.length, page + 110);
  const selected = rows.filter((r) => r.included).length;
  const all = useRef<HTMLInputElement>(null);
  const active = useActiveCutRow(index);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const help = useId();
  const summary = useId();
  useLayoutEffect(() => {
    if (all.current) {
      all.current.indeterminate = selected > 0 && selected < rows.length;
    }
  }, [selected, rows.length]);
  return (
    <section className="cut-queue" aria-label="Cut selection">
      <div className="cut-heading">
        <div className="row">
          <label className="flex items-center font-semibold">
            <input
              ref={all}
              type="checkbox"
              checked={selected === rows.length}
              aria-describedby={help}
              onChange={(e) => send({ type: "SELECT_ALL", included: e.currentTarget.checked })}
            />
            Select all cuts
          </label>
          {previous ? (
            <button
              type="button"
              className="cut-restore"
              title="Restore your choices from before the bulk change"
              onClick={() => {
                send({ type: "RESTORE_SELECTION" });
                all.current?.focus();
              }}
            >
              Restore selection
            </button>
          ) : (
            <span className="text-xs font-semibold text-(--dim)">
              {selected} of {rows.length}
            </span>
          )}
        </div>
        <div id={help}>Check to cut on Apply. Uncheck to keep the footage.</div>
        <button
          type="button"
          className="cut-skip sr-only focus:not-sr-only"
          onClick={() => cancelButton.current?.focus()}
        >
          Skip to batch actions
        </button>
        <JumpToCut count={rows.length} send={send} />
      </div>
      {rows.length > 110 && (
        <div className="row px-3 text-xs">
          <button
            type="button"
            disabled={!page}
            onClick={() => send({ type: "GO", index: Math.max(0, page - 100) })}
          >
            Previous cuts
          </button>
          <span>
            {first + 1}–{end} of {rows.length}
          </span>
          <button
            type="button"
            disabled={end === rows.length}
            onClick={() => send({ type: "GO", index: page + 100 })}
          >
            Next cuts
          </button>
        </div>
      )}
      <ol tabIndex={-1} aria-label="Proposed cuts on the original timeline">
        {rows.slice(first, end).map((removal, row) => {
          const i = first + row;
          const keep = !removal.included;
          const at = time(removal.start);
          const name = "cut " + (i + 1) + " at " + at;
          return (
            <li key={i} value={i + 1} data-current={i === index} data-kept={keep}>
              <label
                className="cut-toggle"
                title={keep ? "Check to include this cut" : "Uncheck to keep this footage"}
              >
                <input
                  type="checkbox"
                  tabIndex={i === index ? 0 : -1}
                  checked={!keep}
                  aria-label={"Include " + name}
                  aria-describedby={help}
                  onChange={(e) =>
                    send({ type: "SELECT", index: i, included: e.currentTarget.checked })
                  }
                />
              </label>
              <button
                className="cut-item"
                ref={i === index ? active : undefined}
                type="button"
                aria-current={i === index ? "true" : undefined}
                tabIndex={i === index ? 0 : -1}
                title={"Preview " + name}
                onClick={() => send({ type: "GO", index: i })}
              >
                <span className="sr-only">Preview cut </span>
                <span>{i + 1} </span>
                <span>
                  <b>{at} </b>
                  <small>{removal.description} </small>
                </span>
                <span className="font-mono text-xs" title={keep ? "Time kept" : "Time removed"}>
                  {!keep && "−"}
                  {duration(removal)}
                </span>
                <Play aria-hidden="true" />
              </button>
            </li>
          );
        })}
      </ol>
      <div className="cut-footer" role="group" aria-label="Batch actions">
        <div id={summary} role="status" aria-atomic="true">
          <strong className="flex items-center gap-2">
            <Scissors aria-hidden="true" />
            {elapsed(removed)} saved
          </strong>
          <div className="mt-1 text-(--dim)">
            <span className="sr-only">
              {selected} of {rows.length} cuts selected. Video length changes from{" "}
            </span>
            {elapsed(frames)} <span aria-hidden="true">→</span>
            <span className="sr-only">to</span> {elapsed(frames - removed)}
          </div>
        </div>
        {children}
        <div className="flex gap-2">
          <button ref={cancelButton} type="button" className="soft" onClick={cancel}>
            Cancel
          </button>
          <button
            type="button"
            className="primary flex-1"
            disabled={!apply}
            aria-describedby={summary}
            onClick={apply}
          >
            {!selected
              ? "No cuts selected"
              : "Apply " + selected + (selected === 1 ? " cut" : " cuts")}
          </button>
        </div>
      </div>
    </section>
  );
}

export function JumpToCut({ count, send }: { count: number; send: Send }) {
  if (count <= 10) {
    return null;
  }
  return (
    <form
      className="cut-jump"
      onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const field = form.querySelector("input");
        if (field?.validity.valid) {
          const index = field.valueAsNumber - 1;
          send({ type: "GO", index });
          form.reset();
          form.closest(".cut-review")?.querySelector<HTMLButtonElement>(".cut-play")?.focus();
        }
      }}
    >
      <label>
        Jump to cut <input type="number" min={1} max={count} required placeholder={"1–" + count} />
      </label>
      <button type="submit" className="soft">
        Go
      </button>
    </form>
  );
}

export function PlaySequence({ auto, send }: { auto: boolean; send: Send }) {
  return (
    <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-4">
      <label
        className="flex items-center gap-2"
        title="Play the next preview when this one finishes. Playback pauses for the original."
      >
        <input type="checkbox" checked={auto} onChange={() => send({ type: "AUTO" })} /> Play next
        automatically
      </label>
      <button type="button" className="soft" onClick={() => send({ type: "ALL" })}>
        <ListVideo />
        Play all from start
      </button>
    </div>
  );
}

export function NavigateCuts({
  index,
  next,
  send,
  children,
}: {
  index: number;
  next: boolean;
  send: Send;
  children: ReactNode;
}) {
  return (
    <div className="row cut-navigation">
      <button
        type="button"
        className="soft"
        title="Previous cut (←)"
        aria-keyshortcuts="ArrowLeft ArrowUp"
        aria-disabled={!index}
        onClick={() => send({ type: "GO", index: index - 1 })}
      >
        <ArrowLeft />
        Previous
      </button>
      {children}
      <button
        type="button"
        className="soft"
        title="Next cut (→)"
        aria-keyshortcuts="ArrowRight ArrowDown"
        aria-disabled={!next}
        onClick={() => send({ type: "GO", index: index + 1 })}
      >
        Next
        <ArrowRight />
      </button>
    </div>
  );
}

export function Example({
  session,
  p,
  example,
  mode,
  timeline = false,
  kept = false,
  blocked = false,
  state,
  send,
  muted,
  mute,
  keptLabel,
}: {
  session: string;
  p: Project;
  example: ReturnType<typeof cutExample>;
  mode?: (typeof modes)[number];
  timeline?: boolean;
  kept?: boolean;
  blocked?: boolean;
  state: SnapshotFrom<typeof cutReview>;
  send: Send;
  muted: boolean;
  mute: (value: boolean) => void;
  keptLabel?: string;
}) {
  const { playback } = state.context;
  const playing = state.matches({ transport: "playing" });
  const between = state.matches({ transport: "between" });
  const finished = state.matches({ transport: "finished" });
  const [showCaptions, setShowCaptions] = useState(false);
  const sourceOnly = timeline && mode === "Removed only";
  const hasCaptions = !sourceOnly && p.markers.some((m) => m.kind === "phrase" && m.text.trim());
  // Only the player restarts. Remounting the controls would drop keyboard focus.
  return (
    <>
      <ExamplePlayer
        key={[playback, example.join, example.end, example.plan.duration].join("-")}
        markers={sourceOnly ? [] : p.markers}
        {...{ session, example, playing, between, playback, send, muted, showCaptions }}
      />
      <div className="row">
        <div className="flex items-center">
          <Button
            className="cut-play"
            label={playing || between ? "Pause review" : finished ? "Replay cut" : "Play cut"}
            disabled={!state.can({ type: "TOGGLE" })}
            onClick={() => send({ type: "TOGGLE" })}
          >
            {playing || between ? <Pause /> : finished ? <RotateCcw /> : <Play />}
          </Button>
          <Button label={muted ? "Unmute review" : "Mute review"} onClick={() => mute(!muted)}>
            {muted ? <VolumeX /> : <Volume2 />}
          </Button>
          {hasCaptions && (
            <Button
              label="Toggle review captions"
              aria-pressed={showCaptions}
              onClick={() => setShowCaptions(!showCaptions)}
            >
              <Captions />
            </Button>
          )}
        </div>
        {mode && (
          <PlaybackComparison
            {...{ timeline, mode, send, kept, blocked, keptLabel }}
            canCompare={(mode) => state.can({ type: "MODE", mode })}
          />
        )}
        <span className="min-w-16 text-right font-mono text-xs">
          {seconds(example.plan.duration - example.start)}
        </span>
      </div>
    </>
  );
}

function PlaybackComparison({
  blocked,
  kept,
  timeline,
  mode,
  send,
  keptLabel = "Pause only",
  canCompare,
}: {
  blocked: boolean;
  kept: boolean;
  timeline: boolean;
  mode: (typeof modes)[number];
  send: Send;
  keptLabel?: string;
  canCompare: (mode: (typeof modes)[number]) => boolean;
}) {
  const labels = {
    Proposed: timeline ? "Timeline" : "After cuts",
    Original: timeline ? "With footage" : "Original",
    "Removed only": kept ? keptLabel : "Removed only",
  };
  return (
    <div className="cut-options" role="group" aria-label="Playback comparison">
      {modes.map((item) =>
        timeline && blocked && item === "Original" ? null : (
          <button
            key={item}
            type="button"
            disabled={!canCompare(item)}
            aria-pressed={item === mode}
            onClick={() => send({ type: "MODE", mode: item })}
          >
            {labels[item]}
          </button>
        ),
      )}
    </div>
  );
}

function ExamplePlayer({
  markers,
  showCaptions,
  session,
  example,
  playing,
  between,
  playback,
  send,
  muted,
}: {
  session: string;
  markers: Project["markers"];
  showCaptions: boolean;
  example: ReturnType<typeof cutExample>;
  playing: boolean;
  between: boolean;
  playback: number;
  send: Send;
  muted: boolean;
}) {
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
          markers={markers}
          showCaptions={showCaptions}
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
    </>
  );
}
