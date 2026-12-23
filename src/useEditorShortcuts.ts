import { useEffect, useEffectEvent } from "react";
import { isElement } from "./ui";

export const shortcuts: Record<string, string> = {
  s: "split",
  n: "note",
  m: "beat",
  Enter: "clip",
  Backspace: "delete",
  Delete: "delete",
  ArrowLeft: "back",
  ArrowRight: "forward",
  " ": "play",
  Home: "home",
  End: "end",
  "?": "shortcuts",
};

export function useEditorShortcuts(
  blocked: boolean,
  onCommand: (action: string) => void,
  exitFullScreen: () => void,
) {
  const key = useEffectEvent((e: KeyboardEvent) => {
    const target = isElement(e.target) ? e.target : null;
    if (
      e.defaultPrevented ||
      blocked ||
      target?.closest('dialog, [role="menu"], input, textarea, select, [contenteditable=true]')
    ) {
      return;
    }
    if (e.key === "Escape") {
      exitFullScreen();
      return;
    }
    if (target?.matches("button") && [" ", "Enter"].includes(e.key)) {
      return;
    }
    if (e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === "s") {
      e.preventDefault();
      if (!e.repeat) {
        onCommand("scrubAudio");
      }
      return;
    }
    const action =
      e.metaKey || e.ctrlKey
        ? e.key.toLowerCase() === "z"
          ? e.shiftKey
            ? "redo"
            : "undo"
          : ""
        : shortcuts[e.key];
    if (action) {
      e.preventDefault();
      onCommand(action);
    }
  });
  useEffect(() => {
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
}
