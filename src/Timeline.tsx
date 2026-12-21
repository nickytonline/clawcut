import { useStore } from "zustand";
import type { ComponentProps } from "react";
import { Timecode } from "./TimelinePreview";
import type { Playhead } from "./TimelinePreview";
import { ContextMenu } from "@base-ui/react/context-menu";
import { useRef, useState, useEffect } from "react";
import {
  Scissors,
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
  Diamond,
} from "lucide-react";
import { compile, fps, noteFrame, time, reorder, shiftedHold } from "./model";
import type { Project, Clip, Asset } from "./model";
import { Button, Wave, isElement } from "./ui";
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
export function Timeline({
  p,
  proposed,
  working,
  clock,
  seek,
  select,
  openNote,
  activeNoteId,
  selected,
  command,
  thumb,
  add,
  edit,
}: {
  p: Project;
  proposed?: Project;
  working?: string;
  clock: Playhead;
  seek: (f: number) => void;
  select: (id: string | undefined) => void;
  openNote: (id: string) => void;
  activeNoteId?: string;
  selected?: string;
  command: (s: string) => void;
  thumb: (a: Asset) => string;
  add: (a: Asset, t: Clip["track"], at?: number) => void;
  edit: (p: Project) => void;
}) {
  const [zoom, setZoom] = useState(1),
    [snap, setSnap] = useState(true);
  const ref = useRef<HTMLDivElement>(null);
  const plan = compile(p);
  const [trim, setTrim] = useState<{ id: string; from: number; to: number }>();
  const total = Math.max(plan.duration, ...plan.clips.map((c) => c.start + c.frames), fps * 5);
  const at = clock.getState();
  const percent = (n: number) => (n / total) * 100 + "%";
  const step = Math.max(1, Math.ceil(total / fps / (zoom * 8)));
  function position(x: number) {
    const box = ref.current?.getBoundingClientRect();
    if (!box) {
      return 0;
    }
    const f = Math.max(0, Math.round(((x - box.left) / box.width) * total));
    const near = [
      ...plan.clips.map((c) => c.start),
      ...p.markers.map((m) => m.at),
      ...p.notes.map((n) => noteFrame(p, n)),
    ].find((t) => (Math.abs(t - f) * box.width) / total < 6);
    return snap ? (near ?? f) : f;
  }
  const picked = plan.clips.find((c) => c.id === selected);
  const keyboardMenu = useRef<MouseEvent | null>(null);
  function targetMenu(event: ContextMenu.Root.ChangeEventDetails["event"]) {
    if (!isElement(event.target)) {
      return;
    }
    const target = event.target.closest<HTMLElement>("[data-clip],[data-frame]");
    const clip = plan.clips.find((c) => c.id === target?.dataset.clip);
    const x =
      "clientX" in event
        ? event.clientX
        : "touches" in event
          ? event.touches[0]?.clientX
          : undefined;
    const frame =
      event === keyboardMenu.current || x === undefined ? clock.getState() : position(x);
    const marker = target?.dataset.frame;
    select(clip?.id);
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
  function finishTrim() {
    if (!trim) {
      return;
    }
    const change = trim;
    setTrim(undefined);
    const c = plan.clips.find((c) => c.id === change.id);
    if (!c || (change.from === c.start && change.to === c.start + c.frames)) {
      return;
    }
    edit({
      ...p,
      clips: p.clips.map((item) =>
        item.id === change.id
          ? {
              ...item,
              start: c.track === "video" ? 0 : change.from,
              offset: c.card || c.kind === "image" ? 0 : item.offset + change.from - c.start,
              frames: change.to - change.from,
              openingHold: shiftedHold(item, change.from - c.start),
            }
          : item,
      ),
    });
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
            label="Delete clip (Backspace)"
            disabled={!selected}
            onClick={() => command("delete")}
          >
            <Trash2 />
          </Button>
          <Button
            label="Clip settings (Enter)"
            disabled={!selected}
            onClick={() => command("clip")}
          >
            <SlidersHorizontal />
          </Button>
          <i />
          <Button
            label="Snap to cuts and markers"
            aria-pressed={snap}
            onClick={() => setSnap(!snap)}
          >
            <Magnet />
          </Button>
          <Button label="Add story beat (M)" onClick={() => command("beat")}>
            <Flag />
          </Button>
          <Button label="Add note (N)" onClick={() => command("note")}>
            <MessageSquarePlus />
          </Button>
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
        <div className="labels">
          <div className="ruler" />
          {(["video", "voice", "music"] as const).map((t, i) => {
            const muted = p.clips.filter((c) => c.track === t).every((c) => c.muted);
            const Icon = [Film, Mic, Music2][i];
            return (
              <div className={"lane " + t} key={t}>
                <Icon />
                {["Video", "Voice", "Music"][i]}
                <Button
                  label={(muted ? "Unmute " : "Mute ") + t}
                  onClick={() =>
                    edit({
                      ...p,
                      clips: p.clips.map((c) => (c.track === t ? { ...c, muted: !muted } : c)),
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
              style={{ width: zoom * 100 + "%" }}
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
                    if (e.button !== 0 || e.ctrlKey) {
                      return;
                    }
                    e.currentTarget.setPointerCapture(e.pointerId);
                    seek(position(e.clientX));
                  }}
                  onPointerMove={(e) => {
                    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                      seek(position(e.clientX));
                    }
                  }}
                >
                  {Array.from({ length: Math.ceil(total / fps / step) }, (_, i) => (
                    <span key={i} style={{ left: percent(i * step * fps) }}>
                      {time(i * step * fps).slice(3, 8)}
                    </span>
                  ))}
                </PlayheadSlider>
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
                {p.notes.map((n) => (
                  <button
                    type="button"
                    key={n.id}
                    className="pin"
                    data-frame={noteFrame(p, n)}
                    aria-current={n.id === activeNoteId ? "true" : undefined}
                    title={"Edit note · " + n.text}
                    aria-label={n.text}
                    style={{ left: "clamp(10px, " + percent(noteFrame(p, n)) + ", 100% - 10px)" }}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={() => {
                      seek(noteFrame(p, n));
                      openNote(n.id);
                    }}
                  >
                    <Flag fill="currentColor" />
                  </button>
                ))}
              </div>
              {(["video", "voice", "music"] as const).map((t) => (
                <div
                  className={"lane " + t}
                  key={t}
                  onClick={(e) => seek(position(e.clientX))}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    const a = p.assets.find((a) => a.id === e.dataTransfer.getData("asset"));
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
                    if (clip.track !== "video" && t !== "video") {
                      edit({
                        ...p,
                        clips: p.clips.map((c) => (c.id === id ? { ...c, start: f, track: t } : c)),
                      });
                    }
                    if (clip.track === "video" && t === "video") {
                      const order = plan.clips.filter(
                        (c) => c.track === "video" && c.id !== id && c.start + c.frames / 2 < f,
                      ).length;
                      edit(reorder(p, id, order));
                    }
                  }}
                >
                  {plan.clips
                    .filter((c) => c.track === t)
                    .map((c) => {
                      const a = p.assets.find((a) => a.id === c.asset);
                      const name = a?.name ?? c.card;
                      const next = proposed?.clips.find((item) => item.id === c.id);
                      const shorter = next && next.frames < c.frames;
                      const left = shorter ? (100 * (next.offset - c.offset)) / c.frames : 0;
                      const right = shorter ? 100 - left - (100 * next.frames) / c.frames : 0;
                      const bounds =
                        trim?.id === c.id ? trim : { from: c.start, to: c.start + c.frames };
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
                            (selected === c.id ? "selected " : "") +
                            (c.muted && t !== "video" ? "muted" : "")
                          }
                          aria-label={
                            name +
                            " · " +
                            time(c.start) +
                            (shorter ? " · Proposed duration " + time(next.frames) : "")
                          }
                          aria-busy={working === c.id}
                          title={name + " · Double-click to edit"}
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
                            select(c.id);
                            if (!e.detail) {
                              e.stopPropagation();
                              seek(c.start);
                            }
                          }}
                        >
                          <span>
                            {c.muted && <VolumeX />}
                            {working === c.id
                              ? "Analyzing…"
                              : trim?.id === c.id
                                ? time(bounds.to - bounds.from)
                                : name}
                          </span>
                          {shorter && (
                            <>
                              {left > 0 && (
                                <i
                                  aria-hidden
                                  className="cut-away start"
                                  style={{ width: left + "%" }}
                                />
                              )}
                              {right > 0.001 && (
                                <i
                                  aria-hidden
                                  className="cut-away end"
                                  style={{ width: right + "%" }}
                                />
                              )}
                            </>
                          )}
                          {a && t === "video" ? (
                            <div
                              className="strip"
                              style={{ backgroundImage: 'url("' + thumb(a) + '")' }}
                            />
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
                                title={
                                  "Drag to trim " + edge + " point or press Enter for clip settings"
                                }
                                onPointerDown={(e) => {
                                  if (e.button !== 0 || e.ctrlKey) {
                                    return;
                                  }
                                  e.preventDefault();
                                  e.stopPropagation();
                                  e.currentTarget.setPointerCapture(e.pointerId);
                                  setTrim({ id: c.id, from: c.start, to: c.start + c.frames });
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
                                  setTrim({ id: c.id, from, to });
                                }}
                                onPointerCancel={() => setTrim(undefined)}
                                onPointerUp={finishTrim}
                                onClick={(e) => e.stopPropagation()}
                              />
                            ))}
                        </button>
                      );
                    })}
                </div>
              ))}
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
                      <ContextMenu.Item onClick={() => command("clip")}>
                        <SlidersHorizontal />
                        Clip settings<kbd aria-hidden="true">Enter</kbd>
                      </ContextMenu.Item>
                      <ContextMenu.Item onClick={() => command("delete")}>
                        <Trash2 />
                        Delete clip<kbd aria-hidden="true">⌫</kbd>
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
