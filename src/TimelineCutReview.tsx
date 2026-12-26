import { useQuery } from "@tanstack/react-query";
import { useMachine } from "@xstate/react";
import { Play, LocateFixed, CircleCheck } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { z } from "zod";
import { time, fps } from "./model";
import { timelineExample, restoreFootage } from "./timeline-cuts";
import { navigateCuts } from "./cut-navigation";
import { cutReview } from "./cut-review";
import { Example, NavigateCuts, PlaySequence } from "./ReviewCuts";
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
  if (progress.isPending) {
    return <p role="status">Loading timeline cuts…</p>;
  }
  if (!workspace.cuts.length) {
    return <p role="status">No cuts to review.</p>;
  }
  return (
    <TimelineList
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
}: Props & { storageKey?: string; initial: Set<string> }) {
  const { cuts, preview, p, show, select } = workspace;
  const [reviewed, setReviewed] = useState(initial);
  const [state, send] = useMachine(cutReview, {
    input: {
      count: cuts.length,
      timeline: true,
      initialIndex: Math.max(
        0,
        cuts.findIndex((c) => !initial.has(c.key)),
      ),
    },
  });
  const { index, auto, mode } = state.context;
  const current = cuts[index];
  const example = useMemo(
    () => timelineExample(preview.plan, current, mode === "Removed only"),
    [preview.plan, current, mode],
  );
  const remaining = cuts.filter((c) => !reviewed.has(c.key));
  const next = remaining.find((c) => c.at > current.at) ?? remaining[0];
  const region = useRef<HTMLDivElement>(null);
  const active = useRef<HTMLButtonElement>(null);
  const done = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    region.current?.querySelector<HTMLButtonElement>(".cut-play")?.focus({ preventScroll: true });
  }, []);
  useLayoutEffect(() => {
    const options = { block: "nearest", container: "nearest" } as const;
    active.current?.scrollIntoView?.(options);
  }, [index]);
  function mark(cut: TimelineCut, checked: boolean) {
    const changed = new Set(cuts.flatMap((c) => (reviewed.has(c.key) ? [c.key] : [])));
    if (checked) {
      changed.add(cut.key);
    } else {
      changed.delete(cut.key);
    }
    setReviewed(changed);
    if (storageKey) {
      try {
        localStorage.setItem(storageKey, JSON.stringify([...changed]));
      } catch {
        workspace.fail("Couldn’t save review progress on this device. Your timeline is unchanged.");
      }
    }
  }
  function jump() {
    select(current.clipId);
    preview.seek(Math.min(current.at, preview.duration - 1));
    show("");
  }
  return (
    <div
      className="cut-review cut-body"
      ref={region}
      role="group"
      aria-label="Timeline cut playback"
      onKeyDown={(e) => navigateCuts(e, index, cuts.length, send)}
    >
      <div className="cut-viewer flex min-w-0 flex-col gap-3">
        <div className="row">
          <div className="min-w-0 truncate text-(--dim)">{current.name}</div>
          <PlaySequence {...{ auto, send }} />
        </div>
        <div className="row">
          <strong className="text-[15px]" aria-live="polite">
            Cut {index + 1} of {cuts.length} · {current.kind}
          </strong>
          <span className="font-mono text-(--dim)">{time(current.at)}</span>
        </div>
        <Example
          {...{ session, p, example, state, send }}
          timeline
          mode={current.skipped ? mode : undefined}
          muted={preview.muted}
          mute={preview.mute}
        />
        <NavigateCuts index={index} next={index + 1 < cuts.length} send={send}>
          <button
            type="button"
            className="soft mark-reviewed"
            onClick={() => mark(current, !reviewed.has(current.key))}
          >
            <CircleCheck />
            {reviewed.has(current.key) ? "Mark unreviewed" : "Mark reviewed"}
          </button>
        </NavigateCuts>
        <div className="row text-xs text-(--dim)">
          <span>← → Navigate</span>
          <span>
            {mode === "Removed only"
              ? "Playing skipped source footage"
              : "Playing the current timeline"}
          </span>
        </div>
      </div>
      <section className="cut-queue" aria-label="Timeline cuts">
        <div className="cut-heading">
          <div className="row">
            <strong role="status">
              {cuts.length - remaining.length} of {cuts.length} reviewed
            </strong>
            <button
              type="button"
              className="cut-restore"
              disabled={!next || next === current}
              onClick={() => send({ type: "GO", index: cuts.indexOf(next) })}
            >
              Next unreviewed
            </button>
          </div>
          <div>These cuts are already in your video. Reviewing is optional.</div>
          <button
            type="button"
            className="cut-skip sr-only focus:not-sr-only"
            onClick={() => done.current?.focus()}
          >
            Skip to Done
          </button>
        </div>
        <ol aria-label="Splits and trims">
          {cuts.map((cut, i) => (
            <li key={cut.key} value={i + 1} data-current={i === index}>
              <button
                type="button"
                className="cut-item timeline-cut-item"
                ref={i === index ? active : undefined}
                aria-current={i === index ? "true" : undefined}
                onClick={() => send({ type: "GO", index: i })}
              >
                <span className="sr-only">Play cut </span>
                <span>{i + 1}</span>
                <span>
                  <b>{time(cut.at)}</b>
                  <small>
                    {cut.kind}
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
        <div className="cut-footer">
          {!storageKey && (
            <div role="alert">Progress is only available while this review is open.</div>
          )}
          <RestoreFootage workspace={workspace} cut={current} />
          <div className="flex gap-2">
            <button type="button" className="soft" onClick={jump}>
              <LocateFixed />
              Go to timeline
            </button>
            <button type="button" ref={done} className="primary flex-1" onClick={() => show("")}>
              Done
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}

function RestoreFootage({ workspace, cut }: { workspace: Workspace; cut: TimelineCut }) {
  const { p, projectStore, revision, editTimeline, preview } = workspace;
  if (
    !cut.skipped ||
    (cut.kind === "Trimmed start" && p.clips.find((c) => c.id === cut.clipId)?.openingHold)
  ) {
    return null;
  }
  function restore() {
    const next = restoreFootage(p, cut.key);
    if (!next || projectStore.getState().revision !== revision) {
      workspace.fail("The cut changed. Close and reopen the review.");
      return;
    }
    if (editTimeline(next)) {
      preview.seek(cut.at);
    }
  }
  return (
    <>
      <button
        type="button"
        className="soft restore-footage"
        disabled={!!workspace.files.busy}
        onClick={restore}
      >
        Restore {Number((cut.skipped / fps).toFixed(2))}s of footage
      </button>
      {p.clips.some((c) => c.track !== "video" && !c.linkedTo) && (
        <div className="text-xs text-(--warning)">
          Restoring shifts later video. Independent audio stays in place.
        </div>
      )}
    </>
  );
}
