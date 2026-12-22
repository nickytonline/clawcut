import { useEffect, useEffectEvent, useRef, useLayoutEffect, useState } from "react";
import type { ReactNode } from "react";
import { X } from "lucide-react";
import { createMachine, createActor } from "xstate";
import { Button } from "./components/ui/button";
export { Button };
export function isElement(target: EventTarget | null): target is Element {
  return !!target && "nodeType" in target && target.nodeType === Node.ELEMENT_NODE;
}
export const playback = () =>
  createActor(
    createMachine({
      initial: "paused",
      states: {
        paused: { on: { PLAY: "playing", SCRUB: "scrubbingPaused" } },
        playing: { on: { STOP: "paused", SCRUB: "scrubbingPlaying" } },
        scrubbingPaused: { on: { RELEASE: "paused", STOP: "paused" } },
        scrubbingPlaying: { on: { RELEASE: "playing", STOP: "paused" } },
      },
    }),
  ).start();
export function SeekButton({
  label,
  frames,
  step,
  children,
}: {
  label: string;
  frames: number;
  step: (frames: number) => boolean;
  children: ReactNode;
}) {
  const [held, setHeld] = useState<number | string | null>(null);
  const interval = Math.abs(frames) === 1 ? 125 : 250;
  const repeat = useEffectEvent(() => step(frames));
  useEffect(() => {
    if (held === null) {
      return;
    }
    function release() {
      window.clearTimeout(timer);
      setHeld(null);
    }
    function tick() {
      if (repeat()) {
        timer = window.setTimeout(tick, interval);
      } else {
        release();
      }
    }
    let timer = window.setTimeout(tick, 350);
    window.addEventListener("blur", release);
    document.addEventListener("visibilitychange", release);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("blur", release);
      document.removeEventListener("visibilitychange", release);
    };
  }, [held, interval]);

  function release(input: number | string) {
    if (held === input) {
      setHeld(null);
    }
  }
  return (
    <Button
      label={label}
      title={label + " · Hold to repeat"}
      className="touch-none"
      onPointerDown={(event) => {
        if (event.button !== 0 || event.ctrlKey || held !== null) {
          return;
        }
        event.currentTarget.setPointerCapture(event.pointerId);
        if (step(frames)) {
          setHeld(event.pointerId);
        }
      }}
      onPointerUp={(event) => release(event.pointerId)}
      onPointerCancel={(event) => release(event.pointerId)}
      onLostPointerCapture={(event) => release(event.pointerId)}
      onBlur={() => setHeld(null)}
      onKeyDown={(event) => {
        if (event.key === " " || event.key === "Enter") {
          event.preventDefault();
          if (!event.repeat && held === null && step(frames)) {
            setHeld(event.key);
          }
        }
      }}
      onKeyUp={(event) => release(event.key)}
      onClick={(event) => {
        // Pointer presses already stepped on down. Keep assistive clicks working.
        if (event.detail === 0) {
          step(frames);
        }
      }}
    >
      {children}
    </Button>
  );
}

export function Modal({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    // Close before unmount so the browser can return focus to the trigger.
    return () => dialog?.close?.();
  }, []);
  return (
    <dialog aria-label={title} ref={ref} onCancel={close}>
      <div className="row mb-4">
        <h2>{title}</h2>
        <Button label="Close" onClick={close}>
          <X />
        </Button>
      </div>
      {children}
    </dialog>
  );
}
export function Wave({ peaks }: { peaks: Array<number> }) {
  return (
    <svg className="wave" viewBox="0 0 600 100" preserveAspectRatio="none" aria-hidden="true">
      {peaks.map((p, i) => (
        <rect
          key={i}
          x={(600 * i) / peaks.length}
          y={49 - 48 * p}
          width={Math.max(0.7, 465 / peaks.length)}
          height={2 + 96 * p}
          fill="currentColor"
        />
      ))}
    </svg>
  );
}
export function Divider({
  axis,
  value,
  min,
  max,
  change,
  label,
}: {
  axis: "left" | "right" | "bottom";
  value: number;
  min: number;
  max: number;
  change: (v: number) => void;
  label: string;
}) {
  const direction = axis === "left" ? 1 : -1;
  const bound = (v: number) => change(Math.max(min, Math.min(v, max)));
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-orientation={axis === "bottom" ? "horizontal" : "vertical"}
      className={"divider " + axis}
      onKeyDown={(e) => {
        if (e.key.startsWith("Arrow")) {
          e.preventDefault();
          e.stopPropagation();
          bound(value + direction * (["ArrowLeft", "ArrowUp"].includes(e.key) ? -12 : 12));
        }
      }}
      onPointerDown={(e) => {
        const start = axis === "bottom" ? e.clientY : e.clientX;
        const move = (m: PointerEvent) =>
          bound(value + direction * ((axis === "bottom" ? m.clientY : m.clientX) - start));
        window.addEventListener("pointermove", move);
        window.addEventListener(
          "pointerup",
          () => window.removeEventListener("pointermove", move),
          { once: true },
        );
      }}
    />
  );
}
