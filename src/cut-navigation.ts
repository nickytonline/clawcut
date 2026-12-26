import type { KeyboardEvent } from "react";
import type { ActorRefFrom } from "xstate";
import type { cutReview } from "./cut-review";
import { isElement } from "./dom";
type Send = ActorRefFrom<typeof cutReview>["send"];

export function navigateCuts(event: KeyboardEvent, index: number, count: number, send: Send) {
  const row = isElement(event.target) ? event.target.closest<HTMLLIElement>(".cut-queue li") : null;
  const focused = row ? row.value - 1 : index;
  const step =
    event.key === "ArrowRight" || event.key === "ArrowDown"
      ? 1
      : event.key === "ArrowLeft" || event.key === "ArrowUp"
        ? -1
        : 0;
  if (!step || event.ctrlKey || event.metaKey || event.altKey) {
    return focused;
  }
  event.preventDefault();
  event.stopPropagation();
  const target = focused + step;
  if (row && target >= 0 && target < count) {
    const sibling = step > 0 ? row.nextElementSibling : row.previousElementSibling;
    const selector = isElement(event.target) && event.target.matches("input") ? "input" : "button";
    sibling?.querySelector<HTMLElement>(selector)?.focus();
  }
  send({ type: "GO", index: target });
  return focused;
}
