import { useLayoutEffect, useRef } from "react";
import type { KeyboardEvent } from "react";
import type { ActorRefFrom } from "xstate";
import type { cutReview } from "./cut-review";
import { isElement } from "./dom";
type Send = ActorRefFrom<typeof cutReview>["send"];

export function navigateCuts(event: KeyboardEvent, index: number, count: number, send: Send) {
  const row = isElement(event.target) ? event.target.closest<HTMLLIElement>(".cut-queue li") : null;
  const focused = row ? row.value - 1 : index;
  const boundary = event.key === "Home" ? 0 : event.key === "End" ? count - 1 : undefined;
  const step =
    event.key === "ArrowRight" || event.key === "ArrowDown"
      ? 1
      : event.key === "ArrowLeft" || event.key === "ArrowUp"
        ? -1
        : 0;
  if ((!step && boundary === undefined) || event.ctrlKey || event.metaKey || event.altKey) {
    return focused;
  }
  event.preventDefault();
  event.stopPropagation();
  const target = boundary ?? focused + step;
  if (row && target >= 0 && target < count) {
    const list = row.parentElement;
    const sibling = list?.querySelector(`li[value="${target + 1}"]`);
    const selector = isElement(event.target) && event.target.matches("input") ? "input" : "button";
    if (sibling) {
      sibling.querySelector<HTMLElement>(selector)?.focus();
    } else {
      list?.focus();
    }
  }
  send({ type: "GO", index: target });
  return focused;
}

// Keep one tab stop per column. When a key or continuous playback advances
// the list, follow it only if focus was already inside the rows.
export function useActiveCutRow(index: number) {
  const active = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const button = active.current;
    const list = button?.closest("ol");
    if (!button || !list) {
      return;
    }
    const focus = button.ownerDocument.activeElement;
    if (focus && list.contains(focus) && !button.closest("li")?.contains(focus)) {
      const control = focus.matches("input")
        ? button.closest("li")?.querySelector("input")
        : button;
      control?.focus({ preventScroll: true });
    }
    const options = { block: "nearest", container: "nearest" } as const;
    const reveal = () => button.scrollIntoView?.(options);
    reveal();
    window.addEventListener("resize", reveal);
    return () => window.removeEventListener("resize", reveal);
  }, [index]);
  return active;
}
