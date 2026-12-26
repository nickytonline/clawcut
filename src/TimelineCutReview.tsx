import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMachine } from "@xstate/react";
import { Play, LocateFixed, CircleCheck } from "lucide-react";
import { useLayoutEffect, useMemo, useRef } from "react";
import { z } from "zod";
import { time, fps } from "./model";
import { timelineExample, restoreFootage, frameInCut, withFootage } from "./timeline-cuts";
import { isElement } from "./dom";
import { navigateCuts, useActiveCutRow } from "./cut-navigation";
import { cutRestoration } from "./cut-restoration";
import type { Restoration } from "./cut-restoration";
import type { ActorRefFrom, SnapshotFrom } from "xstate";
import type { ReactNode } from "react";
import { cutReview } from "./cut-review";
import { Example, NavigateCuts, PlaySequence, JumpToCut } from "./ReviewCuts";
import type { Workspace } from "./useEditorWorkspace";
import type { TimelineCut } from "./timeline-cuts";

type Props = { workspace: Workspace; session: string };
const marks = z.array(z.string().max(340)).max(501);

// Progress belongs to this editor on this device. It never enters the project,
// invalidates an MCP revision, or consumes a timeline undo step.
function readMarks(key: string) {
  try {
    return new Set(marks.parse(JSON.parse(localStorage.getItem(key) ?? "[]")));
  } catch {
    return new Set<string>();
  }
}

export function TimelineCutReview({ workspace, session }: Props) {
  const progress = useQuery({
    queryKey: ["timelineReview", session],
    gcTime: 0,
    retry: false,
    staleTime: Infinity,
    queryFn: async () => {
      const { folder } = z
        .object({ folder: z.string().min(1) })
        .parse(await window.desktop.invoke("projectSettings", { id: session }));
      const key = "clawcut.reviewedCuts:" + folder;
      return { key, reviewed: readMarks(key) };
    },
  });
  const [status, send] = useMachine(
    cutRestoration.provide({
      actions: {
        undo: ({ context }) => {
          const target = workspace.history.restore("undo");
          if (target && context.change) {
            workspace.preview.seek(context.change.at);
          }
        },
      },
    }),
  );
  const change = status.context.change;
  const restored = status.matches("restored");
  const notice = restored && change && change.revision === workspace.revision && (
    <div className="row gap-2 text-xs">
      <span role="status">
        Restored {Number((change.frames / fps).toFixed(2))}s at {time(change.at)}
      </span>
      <button
        type="button"
        className="cut-restore undo-restore"
        disabled={!!workspace.files.busy}
        onClick={() => send({ type: "UNDO", revision: workspace.projectStore.getState().revision })}
      >
        Undo restore
      </button>
    </div>
  );
  if (progress.isPending) {
    return <p role="status">Loading timeline cuts…</p>;
  }
  if (!workspace.cuts.length) {
    return (
      <div className="grid gap-3">
        {notice}
        <p role="status">No cuts left to review.</p>
        <button type="button" className="primary" onClick={() => workspace.show("")}>
          Done
        </button>
      </div>
    );
  }
  return (
    <TimelineList
      key={workspace.revision}
      notice={notice}
      onRestored={(change) => send({ type: "RESTORED", change })}
      longestFirst={change?.longest}
      anchor={
        restored && change
          ? workspace.cuts[Math.min(change.position, workspace.cuts.length - 1)].key
          : change?.key
      }
      workspace={workspace}
      session={session}
      storageKey={progress.data?.key}
      initial={progress.data?.reviewed ?? new Set<string>()}
    />
  );
}

function TimelineList({
  workspace,
  session,
  storageKey,
  initial,
  notice,
  onRestored,
  anchor,
  longestFirst,
}: Props & {
  storageKey?: string;
  initial: Set<string>;
  notice: ReactNode;
  onRestored: (change: Restoration) => void;
  anchor?: string;
  longestFirst?: boolean;
}) {
  const client = useQueryClient();
  const { preview, p } = workspace;
  const resume = workspace.cuts.find(
    (c) =>
      c.clipId === workspace.selected && frameInCut(preview.plan, c) === preview.clock.getState(),
  );
  function restore(key: string, sorted: boolean) {
    const next = restoreFootage(p, key);
    const cut = workspace.cuts.find((c) => c.key === key);
    if (!cut || !next || workspace.projectStore.getState().revision !== workspace.revision) {
      workspace.fail("The cut changed. Close and reopen the review.");
      return;
    }
    if (workspace.editTimeline(next)) {
      preview.seek(cut.at);
      onRestored({
        key,
        revision: workspace.projectStore.getState().revision,
        at: cut.at,
        position: workspace.cuts.indexOf(cut),
        frames: cut.skipped,
        longest: sorted,
      });
    }
  }
  const [state, send] = useMachine(
    cutReview.provide({
      actions: {
        restoreFootage: ({ event, context }) => {
          if (event.type === "RESTORE_FOOTAGE" && !workspace.files.busy) {
            restore(event.key, context.longest);
          }
        },
        saveProgress: ({ context }) => {
          if (storageKey) {
            try {
              // Keep recent marks across a restore/undo cycle without letting
              // old joins inflate the current reviewed count.
              const recent = readMarks(storageKey);
              for (const cut of workspace.cuts) {
                recent.delete(cut.key);
              }
              const keys = [...recent, ...context.reviewed].slice(-501);
              localStorage.setItem(storageKey, JSON.stringify(keys));
              client.setQueryData(["timelineReview", session], {
                key: storageKey,
                reviewed: new Set(keys),
              });
            } catch {
              workspace.fail(
                "Couldn’t save review progress on this device. Your timeline is unchanged.",
              );
            }
          }
        },
      },
    }),
    {
      input: {
        timeline: workspace.cuts,
        reviewed: initial,
        resume: anchor ?? resume?.key,
        longest: longestFirst,
      },
    },
  );
  const { index, auto, mode, reviewed } = state.context;
  const cuts = state.context.timeline?.map((c) => workspace.cuts[c.position]) ?? workspace.cuts;
  const stable = state.can({ type: "MARK" });
  const hasNext = state.can({ type: "NEXT_UNREVIEWED" });
  const current = cuts[index];
  const example = useMemo(
    () =>
      (mode === "Original" && withFootage(p, current)) ||
      timelineExample(preview.plan, current, mode === "Removed only"),
    [p, preview.plan, current, mode],
  );
  const region = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    region.current?.querySelector<HTMLButtonElement>(".cut-play")?.focus({ preventScroll: true });
  }, []);
  return (
    <div
      className="cut-review cut-body"
      ref={region}
      role="group"
      aria-label="Timeline cut playback"
      onKeyDown={(e) => {
        if (isElement(e.target) && e.target.closest(".cut-jump")) {
          return;
        }
        if (e.key.toLowerCase() === "m" && !e.ctrlKey && !e.altKey && !e.metaKey) {
          e.preventDefault();
          if (!e.repeat && (hasNext || !reviewed.has(current.key))) {
            send({ type: hasNext ? "MARK_NEXT" : "MARK" });
          }
          return;
        }
        navigateCuts(e, index, cuts.length, send);
      }}
    >
      <div className="cut-viewer flex min-w-0 flex-col gap-3">
        <div className="row">
          <div className="min-w-0 truncate text-(--dim)">{current.name}</div>
          <PlaySequence {...{ auto, send }} />
        </div>
        <div className="row">
          <strong className="text-[15px]" aria-live="polite">
            Cut {index + 1} of {cuts.length} · {kind(current)}
            <span className="sr-only">
              {" "}
              at {time(current.at)}. {reviewed.has(current.key) ? "Reviewed" : "Unreviewed"}
            </span>
          </strong>
          <span className="font-mono text-(--dim)">{time(current.at)}</span>
        </div>
        <Example
          {...{ session, p, example, state, send }}
          timeline
          mode={current.skipped ? mode : undefined}
          blocked={current.blocked}
          muted={preview.muted}
          mute={preview.mute}
        />
        <NavigateCuts index={index} next={index + 1 < cuts.length} send={send}>
          <div className="flex gap-2 flex-wrap justify-center">
            <button
              type="button"
              disabled={!stable}
              className="soft mark-reviewed"
              onClick={() => send({ type: "MARK" })}
            >
              <CircleCheck />
              {reviewed.has(current.key) ? "Mark unreviewed" : "Mark reviewed"}
            </button>
            {cuts.length > 1 && (
              <button
                className="soft mark-next"
                type="button"
                aria-disabled={!state.can({ type: "MARK_NEXT" })}
                aria-keyshortcuts="M"
                onClick={() => send({ type: "MARK_NEXT" })}
              >
                Mark &amp; next
              </button>
            )}
          </div>
        </NavigateCuts>
        <div className="row text-xs text-(--dim)">
          <span>
            {stable ? (
              <>← → Navigate · M {hasNext ? "Mark & next" : "Mark reviewed"}</>
            ) : (
              "Pause to mark or restore a cut"
            )}
          </span>
          <span>
            {mode === "Removed only"
              ? "Playing skipped source footage"
              : mode === "Original"
                ? "Preview with footage restored"
                : "Current timeline"}
          </span>
        </div>
      </div>
      <TimelineQueue {...{ workspace, notice, storageKey, cuts, state, send }} />
    </div>
  );
}

function TimelineQueue({
  workspace,
  notice,
  storageKey,
  cuts,
  state,
  send,
}: {
  workspace: Workspace;
  notice: ReactNode;
  storageKey?: string;
  cuts: Array<TimelineCut>;
  state: SnapshotFrom<typeof cutReview>;
  send: ActorRefFrom<typeof cutReview>["send"];
}) {
  const { preview, p, select, show } = workspace;
  const { index, reviewed, longest } = state.context;
  const active = useActiveCutRow(index);
  const current = cuts[index];
  const hasNext = state.can({ type: "NEXT_UNREVIEWED" });
  const footer = useRef<HTMLDivElement>(null);
  function jump() {
    select(current.clipId);
    preview.seek(frameInCut(preview.plan, current));
    show("");
  }
  return (
    <section className="cut-queue" aria-label="Timeline cuts">
      <div className="cut-heading">
        <div className="row">
          <strong role="status">
            {reviewed.size} of {cuts.length} reviewed
          </strong>
          <button
            type="button"
            className="cut-restore"
            aria-disabled={!hasNext}
            onClick={() => send({ type: "NEXT_UNREVIEWED" })}
          >
            Next unreviewed
          </button>
        </div>
        <div>These cuts are already in your video. Reviewing is optional.</div>
        <button
          type="button"
          className="cut-skip sr-only focus:not-sr-only"
          onClick={() =>
            footer.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus()
          }
        >
          Skip to timeline actions
        </button>
        {cuts.length > 10 && (
          <label className="flex items-center gap-1">
            <input type="checkbox" checked={longest} onChange={() => send({ type: "ORDER" })} />
            Longest removals first
          </label>
        )}
        <JumpToCut count={cuts.length} send={send} />
      </div>
      <ol aria-label="Splits and trims">
        {cuts.map((cut, i) => (
          <li key={cut.key} value={i + 1} data-current={i === index}>
            <button
              type="button"
              className="cut-item timeline-cut-item"
              tabIndex={index === i ? 0 : -1}
              ref={i === index ? active : undefined}
              aria-current={i === index ? "true" : undefined}
              onClick={() => send({ type: "GO", index: i })}
            >
              <span className="sr-only">Play cut </span>
              <span>{i + 1}</span>
              <span>
                <b>{time(cut.at)}</b>
                <small>
                  {kind(cut)}
                  {reviewed.has(cut.key) && " · Reviewed"}
                </small>
              </span>
              <span className="font-mono text-xs">
                {cut.skipped > 0 ? Number((cut.skipped / fps).toFixed(2)) + "s skipped" : ""}
              </span>
              {reviewed.has(cut.key) ? (
                <CircleCheck aria-hidden="true" />
              ) : (
                <Play aria-hidden="true" />
              )}
            </button>
          </li>
        ))}
      </ol>
      <div ref={footer} className="cut-footer">
        {notice}
        {!storageKey && (
          <div role="alert">Progress is only available while this review is open.</div>
        )}
        {current.skipped > 0 && !current.blocked && (
          <>
            <button
              type="button"
              className="soft restore-footage"
              disabled={
                !state.can({ type: "RESTORE_FOOTAGE", key: current.key }) || !!workspace.files.busy
              }
              onClick={() => send({ type: "RESTORE_FOOTAGE", key: current.key })}
            >
              Restore {Number((current.skipped / fps).toFixed(2))}s at cut {index + 1}
            </button>
            {p.clips.some((c) => c.track !== "video" && !c.linkedTo) && (
              <div className="text-xs text-(--warning)">
                Restoring shifts later video. Independent audio stays in place.
              </div>
            )}
          </>
        )}
        {current.blocked && (
          <div className="text-xs">Remove the opening hold before restoring this footage.</div>
        )}
        <div className="flex gap-2">
          <button type="button" className="soft" onClick={jump}>
            <LocateFixed />
            Go to timeline
          </button>
          <button type="button" className="primary flex-1" onClick={() => show("")}>
            Done
          </button>
        </div>
      </div>
    </section>
  );
}

function kind(cut: TimelineCut) {
  return cut.kind === "Source gap" ? "Footage removed" : cut.kind;
}
