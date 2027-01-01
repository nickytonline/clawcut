import { useMachine } from "@xstate/react";
import type { TimelineCut } from "./timeline-cuts";
import { timelineGesture } from "./timeline-gesture";
import { useStore } from "zustand";
import type { ComponentProps } from "react";
import { Timecode } from "./TimelinePreview";
import type { Playhead } from "./TimelinePreview";
import { ContextMenu } from "@base-ui/react/context-menu";
import { Tooltip } from "@base-ui/react/tooltip";
import { useRef, useState, useEffect, useMemo } from "react";
import {
  AudioLines,
  Link2,
  Unlink,
  Scissors,
  ScanSearch,
  ListChecks,
  Trash2,
  Magnet,
  MessageSquarePlus,
  Flag,
  ZoomIn,
  ZoomOut,
  Maximize,
  Film,
  Mic,
  Music2,
  Volume2,
  VolumeX,
  SlidersHorizontal,
  Type,
  Diamond,
} from "lucide-react";
import { audioRows } from "./audio";
import {
  updateClip,
  fps,
  time,
  reorder,
  shiftedHold,
  pauseTargets,
  samePauseTargets,
} from "./model";
import type { Project, Clip, Asset, LibraryAsset, compile, PauseReview } from "./model";
import { Button, Wave } from "./ui";
import { isElement } from "./dom";
function PlayheadSlider({ clock, ...props }: ComponentProps<"div"> & { clock: Playhead }) {
  const at = useStore(clock);
  return <div {...props} aria-valuetext={time(at)} aria-valuenow={at} />;
}

function PlayheadLine({ clock, total, zoom }: { clock: Playhead; total: number; zoom: number }) {
  const at = useStore(clock);
  const line = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const scroll = line.current?.parentElement?.parentElement;
    if (!scroll) {
      return;
    }
    const x = (scroll.scrollWidth * at) / total;
    if (x < scroll.scrollLeft || x >= scroll.scrollLeft + scroll.clientWidth) {
      scroll.scrollLeft = Math.max(0, x - scroll.clientWidth / 3);
    }
  }, [at, total, zoom]);

  return <div ref={line} className="head" style={{ left: (at / total) * 100 + "%" }} />;
}
function indexTimeline(plan: ReturnType<typeof compile>) {
  const clipsById = new Map<string, (typeof plan.clips)[number]>();
  const links = new Map<string, string>();
  for (const clip of plan.clips) {
    clipsById.set(clip.id, clip);
    if (clip.linkedTo) {
      links.set(clip.id, clip.linkedTo);
      links.set(clip.linkedTo, clip.id);
    }
  }
  return { clipsById, links };
}

function selectedClips(picked: Clip | undefined, batch: Array<string>) {
  if (!picked) {
    return [];
  }
  return batch.includes(picked.id) ? batch : [picked.id];
}

function timelineLanes(plan: ReturnType<typeof compile>) {
  const rows = audioRows(plan.clips);
  return [
    {
      track: "video",
      label: "Video",
      Icon: Film,
      clips: plan.clips.filter((c) => c.track === "video"),
    },
    ...rows.map((clips, i) => ({
      track: "clipAudio" as const,
      label: i ? "Audio " + (i + 1) : "Clip audio",
      Icon: AudioLines,
      clips,
    })),
    {
      track: "voice",
      label: "Voice",
      Icon: Mic,
      clips: plan.clips.filter((c) => c.track === "voice"),
    },
    {
      track: "music",
      label: "Music",
      Icon: Music2,
      clips: plan.clips.filter((c) => c.track === "music"),
    },
  ] as const;
}

type TimelineProps = {
  passage?: { start: number; end: number };
  p: Project;
  plan: ReturnType<typeof compile>;
  proposed?: Project;
  working?: string;
  canReviewCuts?: boolean;
  cuts?: Array<TimelineCut>;
  suggestions?: PauseReview;
  clock: Playhead;
  seek: (f: number) => void;
  scrub: (phase: "start" | "move" | "end", frame: number) => void;
  cancelScrub: () => void;
  select: (id: string | undefined, batch?: Array<string>) => void;
  batch: Array<string>;
  extract: (clipIds: Array<string>) => void;
  openNote: (id: string) => void;
  activeNoteId?: string;
  selected?: string;
  command: (s: string) => void;
  thumb: (a: Asset) => string;
  add: (a: LibraryAsset, t: Clip["track"], at?: number) => void;
  edit: (p: Project) => void;
};

function useTimelineCanvas({ p, plan, proposed }: Pick<TimelineProps, "p" | "plan" | "proposed">) {
  const [zoom, setZoom] = useState(1),
    [snap, setSnap] = useState(true);
  const ref = useRef<HTMLDivElement>(null);
  const { clipsById, links } = useMemo(() => indexTimeline(plan), [plan]);
  const assets = useMemo(() => new Map(p.assets.map((a) => [a.id, a])), [p.assets]);
  const proposedClips = useMemo(() => new Map(proposed?.clips.map((c) => [c.id, c])), [proposed]);
  const noteFrames = useMemo(
    () => p.notes.map((n) => (n.clip ? clipsById.get(n.clip)?.start : undefined) ?? n.at),
    [p.notes, clipsById],
  );
  const snapFrames = useMemo(
    () => [...plan.clips.map((c) => c.start), ...p.markers.map((m) => m.at), ...noteFrames],
    [plan, p.markers, noteFrames],
  );
  const total = Math.max(plan.duration, ...plan.clips.map((c) => c.start + c.frames), fps * 5);
  const percent = (n: number) => (n / total) * 100 + "%";
  const step = Math.max(1, Math.ceil(total / fps / (zoom * 8)));
  function position(x: number) {
    const box = ref.current?.getBoundingClientRect();
    if (!box) {
      return 0;
    }
    const f = Math.max(0, Math.round(((x - box.left) / box.width) * total));
    if (!snap) {
      return f;
    }
    return snapFrames.find((t) => (Math.abs(t - f) * box.width) / total < 6) ?? f;
  }

  return {
    ref,
    position,
    percent,
    total,
    step,
    zoom,
    setZoom,
    snap,
    setSnap,
    clipsById,
    links,
    assets,
    proposedClips,
    noteFrames,
  };
}

function useTimelineGestures(
  { p, edit, cancelScrub }: Pick<TimelineProps, "p" | "edit" | "cancelScrub">,
  clipsById: ReturnType<typeof indexTimeline>["clipsById"],
) {
  const [gesture, send, pointer] = useMachine(timelineGesture);
  const { trim } = gesture.context;
  function scrubbing(id: number) {
    const current = pointer.getSnapshot();
    return current.matches("scrubbing") && current.context.pointer === id;
  }
  function cancelDrag({ pointerId }: React.PointerEvent) {
    const active = scrubbing(pointerId);
    send({ type: "END", pointer: pointerId });
    if (active) {
      cancelScrub();
    }
  }
  function finishTrim({ pointerId }: React.PointerEvent) {
    const { trim: change, pointer: owner } = pointer.getSnapshot().context;
    if (!change || owner !== pointerId) {
      return;
    }
    send({ type: "END", pointer: pointerId });
    const c = clipsById.get(change.id);
    if (!c || (change.from === c.start && change.to === c.start + c.frames)) {
      return;
    }
    const item = p.clips.find((clip) => clip.id === change.id);
    if (!item) {
      return;
    }
    edit(
      updateClip(p, {
        ...item,
        start: c.track === "video" || c.linkedTo ? 0 : change.from,
        offset: c.card || c.kind === "image" ? 0 : item.offset + change.from - c.start,
        frames: change.to - change.from,
        openingHold: shiftedHold(item, change.from - c.start),
      }),
    );
  }

  return { pointer, send, trim, scrubbing, cancelDrag, finishTrim };
}

type CanvasProps = {
  canvas: ReturnType<typeof useTimelineCanvas>;
  gestures: ReturnType<typeof useTimelineGestures>;
};

function TimelineRuler({
  canvas,
  gestures,
  p,
  plan,
  clock,
  scrub,
  seek,
  openNote,
  activeNoteId,
  cuts,
}: CanvasProps &
  Pick<
    TimelineProps,
    "p" | "plan" | "clock" | "scrub" | "seek" | "openNote" | "activeNoteId" | "cuts"
  >) {
  const { total, step, position, percent, noteFrames } = canvas;
  const { pointer, send, scrubbing, cancelDrag } = gestures;
  return (
    <div className="ruler">
      <PlayheadSlider
        clock={clock}
        className="scrub"
        role="slider"
        aria-label="Playhead"
        aria-haspopup="menu"
        aria-keyshortcuts="Shift+F10"
        tabIndex={0}
        aria-valuemin={0}
        aria-valuemax={Math.max(0, plan.duration - 1)}
        onPointerDown={(e) => {
          if (e.button !== 0 || e.ctrlKey || !pointer.getSnapshot().matches("idle")) {
            return;
          }
          e.currentTarget.setPointerCapture(e.pointerId);
          send({ type: "SCRUB", pointer: e.pointerId });
          scrub("start", position(e.clientX));
        }}
        onPointerMove={(e) => {
          if (scrubbing(e.pointerId)) {
            scrub("move", position(e.clientX));
          }
        }}
        onPointerUp={(e) => {
          if (scrubbing(e.pointerId)) {
            send({ type: "END", pointer: e.pointerId });
            scrub("end", position(e.clientX));
          }
        }}
        onPointerCancel={cancelDrag}
        onLostPointerCapture={cancelDrag}
      >
        {Array.from({ length: Math.ceil(total / fps / step) }, (_, i) => i * step * fps).map(
          (frame) => (
            <span key={frame} style={{ left: percent(frame) }}>
              {time(frame).slice(3, 8)}
            </span>
          ),
        )}
      </PlayheadSlider>
      {cuts?.map((cut) => (
        <i
          key={cut.key}
          className="timeline-cut-mark"
          aria-hidden="true"
          style={{ left: percent(cut.at) }}
        />
      ))}
      {p.markers.map((m) => (
        <button
          type="button"
          key={m.id}
          data-frame={m.at}
          title={m.text}
          aria-label={m.text}
          style={{ left: percent(m.at) }}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => seek(m.at)}
        >
          <Diamond fill="currentColor" />
        </button>
      ))}
      {p.notes.map((n, i) => (
        <button
          type="button"
          key={n.id}
          className="pin"
          data-frame={noteFrames[i]}
          aria-current={n.id === activeNoteId ? "true" : undefined}
          title={"Edit note · " + n.text}
          aria-label={n.text}
          style={{ left: "clamp(10px, " + percent(noteFrames[i]) + ", 100% - 10px)" }}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => {
            seek(noteFrames[i]);
            openNote(n.id);
          }}
        >
          <Flag fill="currentColor" />
        </button>
      ))}
    </div>
  );
}

function TimelineTrack({
  lane: { track: t, label, clips },
  canvas,
  gestures,
  selection,
  selectedIds,
  p,
  plan,
  selected,
  working,
  select,
  clock,
  seek,
  add,
  edit,
  command,
  thumb,
}: CanvasProps &
  Pick<
    TimelineProps,
    | "p"
    | "plan"
    | "selected"
    | "working"
    | "select"
    | "clock"
    | "seek"
    | "add"
    | "edit"
    | "command"
    | "thumb"
  > & {
    lane: ReturnType<typeof timelineLanes>[number];
    selection: Array<string>;
    selectedIds: Set<string>;
  }) {
  const { position, percent, total, clipsById, links, assets, proposedClips } = canvas;
  const { pointer, send, trim, cancelDrag, finishTrim } = gestures;
  return (
    <div
      className={"lane " + t}
      role="group"
      aria-label={label + " track"}
      tabIndex={0}
      aria-keyshortcuts="ArrowLeft ArrowRight"
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        seek(clock.getState() + (e.key === "ArrowLeft" ? -1 : 1));
      }}
      onClick={(e) => seek(position(e.clientX))}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        const assetId = e.dataTransfer.getData("asset");
        const a = assets.get(assetId) ?? p.cards?.find((a) => a.id === assetId);
        const f = position(e.clientX);
        if (a) {
          add(a, t, f);
          return;
        }
        const id = e.dataTransfer.getData("clip"),
          clip = p.clips.find((c) => c.id === id);
        if (!clip) {
          return;
        }
        if (!clip.linkedTo && clip.track !== "video" && t !== "video") {
          edit({
            ...p,
            clips: p.clips.map((c) => (c.id === id ? { ...c, start: f, track: t } : c)),
          });
        }
        if (
          (clip.track === "video" || clip.linkedTo) &&
          (t === "video" || (clip.linkedTo && t === "clipAudio"))
        ) {
          const order = plan.clips.filter(
            (c) =>
              c.track === "video" && c.id !== (clip.linkedTo ?? id) && c.start + c.frames / 2 < f,
          ).length;
          edit(reorder(p, clip.linkedTo ?? id, order));
        }
      }}
    >
      {clips.map((c) => {
        const linked = links.get(c.id);
        const a = c.asset ? assets.get(c.asset) : undefined;
        const name = a?.name ?? c.card;
        const next = proposedClips.get(c.id);
        const shorter = next && next.frames < c.frames;
        const left = shorter ? (100 * (next.offset - c.offset)) / c.frames : 0;
        const right = shorter ? 100 - left - (100 * next.frames) / c.frames : 0;
        const bounds =
          trim && (trim.id === c.id || trim.id === linked)
            ? trim
            : { from: c.start, to: c.start + c.frames };
        const still = !a || a.kind === "image";
        return (
          <button
            type="button"
            key={c.id}
            data-clip={c.id}
            aria-haspopup="menu"
            aria-keyshortcuts="Shift+F10"
            className={
              "clip " +
              (selectedIds.has(c.id)
                ? "selected "
                : linked && linked === selected
                  ? "paired "
                  : "") +
              (c.muted && t !== "video" ? "muted" : "")
            }
            aria-label={
              name +
              " · " +
              time(c.start) +
              (linked ? " · Linked" : "") +
              (shorter ? " · Proposed duration " + time(next.frames) : "")
            }
            aria-busy={working === c.id}
            title={
              name +
              (linked ? " · Linked" : "") +
              " · Double-click to edit" +
              (c.kind === "video" ? " · Shift-click to select multiple clips" : "")
            }
            style={{
              left: percent(bounds.from),
              width: percent(bounds.to - bounds.from),
            }}
            draggable={!trim}
            onDragStart={(e) => e.dataTransfer.setData("clip", c.id)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && selected === c.id) {
                e.preventDefault();
                command("clip");
              }
            }}
            onDoubleClick={() => command("clip")}
            onClick={(e) => {
              if ((e.shiftKey || e.metaKey || e.ctrlKey) && c.kind === "video") {
                const ids = selection.filter((id) => clipsById.get(id)?.kind === "video");
                const next = ids.includes(c.id) ? ids.filter((id) => id !== c.id) : [...ids, c.id];
                select(next.at(-1), next);
              } else {
                select(c.id);
              }
              if (!e.detail) {
                e.stopPropagation();
                seek(c.start);
              }
            }}
          >
            <span>
              {linked && <Link2 />}
              {c.muted && (!linked || c.linkedTo) && <VolumeX />}
              {working === c.id
                ? "Analyzing…"
                : trim?.id === c.id
                  ? time(bounds.to - bounds.from)
                  : name}
            </span>
            {shorter && (
              <>
                {left > 0 && (
                  <i aria-hidden className="cut-away start" style={{ width: left + "%" }} />
                )}
                {right > 0.001 && (
                  <i aria-hidden className="cut-away end" style={{ width: right + "%" }} />
                )}
              </>
            )}
            {a && t === "video" ? (
              <div className="strip" style={{ backgroundImage: 'url("' + thumb(a) + '")' }} />
            ) : a ? (
              <Wave
                peaks={a.peaks.slice(
                  Math.floor((c.offset / a.frames) * a.peaks.length),
                  Math.ceil(((c.offset + c.frames) / a.frames) * a.peaks.length),
                )}
              />
            ) : null}
            {selected === c.id &&
              (["in", "out"] as const).map((edge) => (
                <b
                  key={edge}
                  className={"handle " + edge}
                  title={"Drag to trim " + edge + " point or press Enter for clip settings"}
                  onPointerDown={(e) => {
                    if (e.button !== 0 || e.ctrlKey || !pointer.getSnapshot().matches("idle")) {
                      return;
                    }
                    e.preventDefault();
                    e.stopPropagation();
                    e.currentTarget.setPointerCapture(e.pointerId);
                    send({
                      type: "TRIM",
                      pointer: e.pointerId,
                      trim: { id: c.id, from: c.start, to: c.start + c.frames },
                    });
                  }}
                  onPointerMove={(e) => {
                    if (!e.currentTarget.hasPointerCapture(e.pointerId)) {
                      return;
                    }
                    const f = position(e.clientX);
                    const from =
                      edge === "in"
                        ? Math.max(
                            0,
                            still ? 0 : c.start - c.offset,
                            Math.min(c.start + c.frames - 1, f),
                          )
                        : c.start;
                    const to =
                      edge === "out"
                        ? Math.min(
                            still ? total : c.start + a.frames - c.offset,
                            Math.max(c.start + 1, f),
                          )
                        : c.start + c.frames;
                    send({
                      type: "MOVE",
                      pointer: e.pointerId,
                      trim: { id: c.id, from, to },
                    });
                  }}
                  onPointerCancel={cancelDrag}
                  onLostPointerCapture={cancelDrag}
                  onPointerUp={finishTrim}
                  onClick={(e) => e.stopPropagation()}
                />
              ))}
          </button>
        );
      })}
    </div>
  );
}

function CutTools({
  plan,
  batch,
  selected,
  cutCount,
  suggestions,
  command,
}: { cutCount?: number } & Pick<
  TimelineProps,
  "plan" | "batch" | "selected" | "suggestions" | "command"
>) {
  const ids = pauseTargets(plan.clips, selected, batch);
  const count = suggestions && samePauseTargets(suggestions, ids) ? suggestions.ranges.length : 0;
  const audible = new Set(plan.clips.filter((c) => c.audio).map((c) => c.linkedTo ?? c.id));
  const targets = new Set(ids);
  const available = plan.clips.some((c) => targets.has(c.id) && !c.fade && audible.has(c.id));
  const scan = count ? "Review " + count + (count === 1 ? " pause" : " pauses") : "Find pauses";
  const review = cutCount ? "Review cuts (" + cutCount + ")" : "Review cuts";
  return (
    <>
      <Button
        label={scan}
        variant="secondary"
        className="pause-trigger"
        disabled={!count && !available}
        title={
          count
            ? "Review suggested pause removals"
            : selected
              ? "Find pauses in selected recordings with audible sound and no fade"
              : "Find pauses across the video timeline"
        }
        onClick={() => command("reviewCuts")}
      >
        <ScanSearch />
        <span>{scan}</span>
      </Button>
      <Tooltip.Root>
        <Tooltip.Trigger
          render={
            <Button
              label={review}
              title={undefined}
              className="cut-trigger"
              variant="secondary"
              disabled={!cutCount}
              focusableWhenDisabled
              onClick={() => command("timelineCuts")}
            >
              <ListChecks />
              <span>{review}</span>
            </Button>
          }
        />
        <Tooltip.Portal>
          <Tooltip.Positioner side="top" sideOffset={6} className="z-50">
            <Tooltip.Popup className="max-w-72 rounded-md border border-(--border) bg-(--raised) p-2 text-xs text-(--text) shadow-md">
              {cutCount
                ? "Play across cuts and restore skipped footage when available."
                : "No timeline cuts to review. Split or trim a recording, or choose Find pauses for suggestions."}
            </Tooltip.Popup>
          </Tooltip.Positioner>
        </Tooltip.Portal>
      </Tooltip.Root>
    </>
  );
}

function TimelineTools({
  command,
  canReviewCuts,
  plan,
  batch,
  selected,
  cutCount,
  suggestions,
  snap,
  setSnap,
}: { cutCount?: number } & Pick<
  TimelineProps,
  "command" | "canReviewCuts" | "plan" | "batch" | "selected" | "suggestions"
> &
  Pick<ReturnType<typeof useTimelineCanvas>, "snap" | "setSnap">) {
  return (
    <>
      <Button label="Snap to cuts and markers" aria-pressed={snap} onClick={() => setSnap(!snap)}>
        <Magnet />
      </Button>
      {canReviewCuts && <CutTools {...{ plan, batch, selected, cutCount, suggestions, command }} />}
      <Button label="Add story beat (M)" onClick={() => command("beat")}>
        <Flag />
      </Button>
      <Button label="Add note (N)" onClick={() => command("note")}>
        <MessageSquarePlus />
      </Button>
    </>
  );
}

export function Timeline({
  passage,
  canReviewCuts,
  cuts,
  suggestions,
  p,
  plan,
  proposed,
  working,
  clock,
  seek,
  scrub,
  cancelScrub,
  select,
  openNote,
  activeNoteId,
  selected,
  batch,
  extract,
  command,
  thumb,
  add,
  edit,
}: TimelineProps) {
  const canvas = useTimelineCanvas({ p, plan, proposed });
  const { zoom, setZoom, snap, setSnap, ref, total, clipsById, links, assets, position } = canvas;
  const gestures = useTimelineGestures({ p, edit, cancelScrub }, clipsById);
  const at = clock.getState();
  const picked = selected ? clipsById.get(selected) : undefined;
  const pickedPair = picked && links.has(picked.id);
  const SettingsIcon = picked?.card ? Type : SlidersHorizontal;
  const settingsLabel = picked?.card ? "Edit card" : "Clip settings";
  const lanes = timelineLanes(plan);
  const layout = { gridTemplateRows: "35px 1.4fr repeat(" + (lanes.length - 1) + ", 1fr)" };
  const selection = selectedClips(picked, batch);
  const selectedIds = new Set(selection);
  const extractable = plan.clips.some(
    (c) =>
      selectedIds.has(c.id) &&
      c.kind === "video" &&
      c.asset &&
      assets.get(c.asset)?.audio &&
      !links.has(c.id),
  );
  const keyboardMenu = useRef<MouseEvent | null>(null);
  function targetMenu(event: ContextMenu.Root.ChangeEventDetails["event"]) {
    if (!isElement(event.target)) {
      return;
    }
    const target = event.target.closest<HTMLElement>("[data-clip],[data-frame]");
    const clip = target?.dataset.clip ? clipsById.get(target.dataset.clip) : undefined;
    const x =
      "clientX" in event
        ? event.clientX
        : "touches" in event
          ? event.touches[0]?.clientX
          : undefined;
    const frame =
      event === keyboardMenu.current || x === undefined ? clock.getState() : position(x);
    const marker = target?.dataset.frame;
    select(clip?.id, clip && batch.includes(clip.id) ? batch : undefined);
    if (clip) {
      // A snap at a cut must never split or annotate the neighbouring clip.
      seek(
        frame >= clip.start && frame < clip.start + clip.frames
          ? frame
          : event === keyboardMenu.current
            ? clip.start
            : Math.max(clip.start, Math.min(frame, clip.start + clip.frames - 1)),
      );
    } else {
      seek(marker === undefined ? frame : Number(marker));
    }
  }
  return (
    <section className="timeline">
      <div className="bar row">
        <div className="flex items-center gap-1">
          <span className="tc">
            <Timecode clock={clock} />
          </span>
          <Button
            label="Split at playhead (S)"
            onClick={() => command("split")}
            disabled={!selected}
          >
            <Scissors />
          </Button>
          <Button
            label={pickedPair ? "Delete linked pair (Backspace)" : "Delete clip (Backspace)"}
            disabled={!selected}
            onClick={() => command("delete")}
          >
            <Trash2 />
          </Button>
          <Button
            label={settingsLabel + " (Enter)"}
            disabled={!selected}
            onClick={() => command("clip")}
          >
            <SettingsIcon />
          </Button>
          <i />
          <TimelineTools
            {...{
              command,
              canReviewCuts,
              plan,
              batch,
              selected,
              cutCount: cuts?.length,
              suggestions,
              snap,
              setSnap,
            }}
          />
        </div>
        <div className="flex items-center gap-2">
          <Button label="Zoom out" onClick={() => setZoom(Math.max(1, zoom - 0.5))}>
            <ZoomOut />
          </Button>
          <input
            aria-label="Timeline zoom"
            type="range"
            min="1"
            max="8"
            step=".25"
            value={zoom}
            onChange={(e) => setZoom(Number(e.target.value))}
          />
          <Button label="Zoom in" onClick={() => setZoom(Math.min(8, zoom + 0.5))}>
            <ZoomIn />
          </Button>
          <Button label="Fit timeline" onClick={() => setZoom(1)}>
            <Maximize />
          </Button>
        </div>
      </div>
      <div className="lanes">
        <div className="labels" style={layout}>
          <div className="ruler" />
          {lanes.map(({ track: t, label, Icon, clips }) => {
            const ids = new Set(
              clips.filter((c) => t !== "video" || !links.has(c.id)).map((c) => c.id),
            );
            const muted = clips.filter((c) => ids.has(c.id)).every((c) => c.muted);
            return (
              <div className={"lane " + t} key={label}>
                <Icon />
                {label}
                <Button
                  disabled={!ids.size}
                  label={(muted ? "Unmute " : "Mute ") + label.toLowerCase()}
                  onClick={() =>
                    edit({
                      ...p,
                      clips: p.clips.map((c) => (ids.has(c.id) ? { ...c, muted: !muted } : c)),
                    })
                  }
                >
                  {muted ? <VolumeX /> : <Volume2 />}
                </Button>
              </div>
            );
          })}
        </div>
        <div className="scroll">
          <ContextMenu.Root
            onOpenChange={(open, details) => {
              if (open) {
                targetMenu(details.event);
              }
            }}
          >
            <ContextMenu.Trigger
              className="canvas"
              ref={ref}
              style={{ ...layout, width: zoom * 100 + "%" }}
              onKeyDown={(e) => {
                if (e.key !== "ContextMenu" && !(e.shiftKey && e.key === "F10")) {
                  return;
                }
                if (!isElement(e.target)) {
                  return;
                }
                e.preventDefault();
                const rect = e.target.getBoundingClientRect();
                const line = ref.current?.querySelector(".head")?.getBoundingClientRect();
                const x =
                  line && line.left >= rect.left && line.left <= rect.right
                    ? line.left
                    : rect.left + rect.width / 2;
                const event = new MouseEvent("contextmenu", {
                  bubbles: true,
                  cancelable: true,
                  clientX: x,
                  clientY: rect.top + rect.height / 2,
                });
                keyboardMenu.current = event;
                e.target.dispatchEvent(event);
                keyboardMenu.current = null;
              }}
            >
              <TimelineRuler
                canvas={canvas}
                gestures={gestures}
                cuts={cuts}
                p={p}
                plan={plan}
                clock={clock}
                scrub={scrub}
                seek={seek}
                openNote={openNote}
                activeNoteId={activeNoteId}
              />
              {lanes.map((lane) => (
                <TimelineTrack
                  key={lane.label}
                  lane={lane}
                  canvas={canvas}
                  gestures={gestures}
                  selection={selection}
                  selectedIds={selectedIds}
                  p={p}
                  plan={plan}
                  selected={selected}
                  working={working}
                  select={select}
                  clock={clock}
                  seek={seek}
                  add={add}
                  edit={edit}
                  command={command}
                  thumb={thumb}
                />
              ))}
              {passage && (
                <div
                  className="transcript-range"
                  aria-hidden="true"
                  style={{
                    left: (100 * passage.start) / total + "%",
                    width: (100 * (passage.end - passage.start)) / total + "%",
                  }}
                />
              )}
              <PlayheadLine clock={clock} total={total} zoom={zoom} />
            </ContextMenu.Trigger>
            <ContextMenu.Portal>
              <ContextMenu.Positioner className="timeline-menu-position" collisionPadding={8}>
                <ContextMenu.Popup className="timeline-menu" aria-label="Timeline actions">
                  <div className="menu-time">{time(at)}</div>
                  <ContextMenu.Item onClick={() => command("note")}>
                    <MessageSquarePlus />
                    Add note<kbd aria-hidden="true">N</kbd>
                  </ContextMenu.Item>
                  <ContextMenu.Item onClick={() => command("beat")}>
                    <Flag />
                    Add story beat<kbd aria-hidden="true">M</kbd>
                  </ContextMenu.Item>
                  {picked && (
                    <>
                      <ContextMenu.Separator />
                      <ContextMenu.Item
                        disabled={at <= picked.start || at >= picked.start + picked.frames}
                        onClick={() => command("split")}
                      >
                        <Scissors />
                        Split clip<kbd aria-hidden="true">S</kbd>
                      </ContextMenu.Item>
                      {picked.kind === "video" && (
                        <ContextMenu.Item
                          disabled={!extractable}
                          onClick={() => extract(selection)}
                        >
                          <AudioLines />
                          Extract audio
                          {selection.length > 1 ? " (" + selection.length + " clips)" : ""}
                        </ContextMenu.Item>
                      )}
                      {pickedPair && (
                        <ContextMenu.Item onClick={() => command("unlink")}>
                          <Unlink />
                          Unlink
                        </ContextMenu.Item>
                      )}
                      <ContextMenu.Item onClick={() => command("clip")}>
                        <SettingsIcon />
                        {settingsLabel}
                        {picked.card && "…"}
                        <kbd aria-hidden="true">Enter</kbd>
                      </ContextMenu.Item>
                      <ContextMenu.Item onClick={() => command("delete")}>
                        <Trash2 />
                        {pickedPair ? "Delete linked pair" : "Delete clip"}
                        <kbd aria-hidden="true">⌫</kbd>
                      </ContextMenu.Item>
                    </>
                  )}
                </ContextMenu.Popup>
              </ContextMenu.Positioner>
            </ContextMenu.Portal>
          </ContextMenu.Root>
        </div>
      </div>
    </section>
  );
}
