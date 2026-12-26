import { useMachine } from "@xstate/react";
import { useEffect, useRef, useLayoutEffect } from "react";
import type { ReactNode } from "react";
import { X } from "lucide-react";
import { assign, setup } from "xstate";
import { Button } from "./components/ui/button";
export { Button };

type HoldEvent = { type: "PRESS" | "RELEASE"; input: string | number } | { type: "CANCEL" };
const seekHold = setup<{ input?: string | number }, HoldEvent>({})
  .extend({
    actions: { repeat: () => {} },
    delays: { interval: 125 },
  })
  .createMachine({
    context: {},
    initial: "idle",
    states: {
      idle: {
        entry: assign({ input: undefined }),
        on: { PRESS: { target: "held", actions: assign({ input: ({ event }) => event.input }) } },
      },
      held: {
        initial: "waiting",
        states: {
          waiting: { after: { 350: "repeating" } },
          repeating: {
            entry: "repeat",
            after: { interval: { target: "repeating", reenter: true } },
          },
        },
        on: {
          CANCEL: "idle",
          RELEASE: { guard: ({ context, event }) => event.input === context.input, target: "idle" },
        },
      },
    },
  });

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
  const [state, send] = useMachine(
    seekHold.provide({
      delays: { interval: Math.abs(frames) === 1 ? 125 : 250 },
      actions: {
        repeat: ({ self }) => {
          if (!step(frames)) {
            self.send({ type: "CANCEL" });
          }
        },
      },
    }),
  );
  const held = state.matches("held");
  useEffect(() => {
    if (!held) {
      return;
    }
    const cancel = () => send({ type: "CANCEL" });
    window.addEventListener("blur", cancel);
    document.addEventListener("visibilitychange", cancel);
    return () => {
      window.removeEventListener("blur", cancel);
      document.removeEventListener("visibilitychange", cancel);
    };
  }, [held, send]);
  function release(input: number | string) {
    send({ type: "RELEASE", input });
  }
  return (
    <Button
      label={label}
      title={label + " · Hold to repeat"}
      className="touch-none"
      onPointerDown={(event) => {
        if (event.button !== 0 || event.ctrlKey || held) {
          return;
        }
        event.currentTarget.setPointerCapture(event.pointerId);
        if (step(frames)) {
          send({ type: "PRESS", input: event.pointerId });
        }
      }}
      onPointerUp={(event) => release(event.pointerId)}
      onPointerCancel={(event) => release(event.pointerId)}
      onLostPointerCapture={(event) => release(event.pointerId)}
      onBlur={() => send({ type: "CANCEL" })}
      onKeyDown={(event) => {
        if (event.key === " " || event.key === "Enter") {
          event.preventDefault();
          if (!event.repeat && !held && step(frames)) {
            send({ type: "PRESS", input: event.key });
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
  descriptionId,
  close,
  dismissible = true,
  guardEscape = false,
  children,
}: {
  title: string;
  descriptionId?: string;
  close: () => void;
  dismissible?: boolean;
  guardEscape?: boolean;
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
    <dialog
      aria-label={title}
      aria-describedby={descriptionId}
      ref={ref}
      onKeyDown={(event) => {
        // Chromium can issue a non-cancelable dialog cancel after repeated Escapes.
        // Let the review machine decide before the browser tries to close it.
        if (
          guardEscape &&
          event.key === "Escape" &&
          !event.defaultPrevented &&
          !event.nativeEvent.isComposing
        ) {
          event.preventDefault();
          event.stopPropagation();
          if (dismissible && !event.repeat) {
            close();
          }
        }
      }}
      onCancel={(event) => {
        // The owner may decline dismissal, e.g. while reviewing changed cuts.
        // The layout cleanup closes the dialog when the owner unmounts it.
        event.preventDefault();
        event.stopPropagation();
        if (dismissible) {
          close();
        }
      }}
    >
      <div className="row mb-4">
        <h2>{title}</h2>
        <Button label="Close" onClick={close} disabled={!dismissible}>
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
type ResizeEvent =
  | { type: "START"; pointer: number; origin: number; value: number }
  | { type: "MOVE"; pointer: number; position: number }
  | { type: "END"; pointer: number };

const resizePanel = setup<{ pointer: number; origin: number; value: number }, ResizeEvent>({})
  .extend({
    guards: { ownsPointer: ({ context, event }) => event.pointer === context.pointer },
    actions: { resize: () => {} },
  })
  .createMachine({
    context: { pointer: -1, origin: 0, value: 0 },
    initial: "idle",
    states: {
      idle: {
        on: {
          START: {
            target: "dragging",
            actions: assign(({ event: { pointer, origin, value } }) => ({
              pointer,
              origin,
              value,
            })),
          },
        },
      },
      dragging: {
        on: {
          MOVE: { guard: "ownsPointer", actions: "resize" },
          END: { guard: "ownsPointer", target: "idle" },
        },
      },
    },
  });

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
  const [state, send] = useMachine(
    resizePanel.provide({
      actions: {
        resize: ({ context, event }) => {
          if (event.type === "MOVE") {
            bound(context.value + direction * (event.position - context.origin));
          }
        },
      },
    }),
  );
  const position = (e: React.PointerEvent) => (axis === "bottom" ? e.clientY : e.clientX);
  const end = (e: React.PointerEvent) => send({ type: "END", pointer: e.pointerId });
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
        if (e.button !== 0 || !state.matches("idle")) {
          return;
        }
        e.currentTarget.setPointerCapture(e.pointerId);
        send({ type: "START", pointer: e.pointerId, origin: position(e), value });
      }}
      onPointerMove={(e) => send({ type: "MOVE", pointer: e.pointerId, position: position(e) })}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
    />
  );
}
