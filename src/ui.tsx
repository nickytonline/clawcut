import { useRef, useLayoutEffect } from "react";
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
