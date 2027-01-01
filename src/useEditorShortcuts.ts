import { useHotkeys } from "@tanstack/react-hotkeys";
import { isElement } from "./dom";

const bindings = [
  ["S", "split"],
  ["N", "note"],
  ["M", "beat"],
  ["Enter", "clip"],
  ["Backspace", "delete"],
  ["Delete", "delete"],
  ["ArrowLeft", "back"],
  ["ArrowRight", "forward"],
  ["Space", "play"],
  ["Home", "home"],
  ["End", "end"],
  ["?", "shortcuts"],
] as const;

export const shortcuts = Object.fromEntries(bindings);

export function useEditorShortcuts(
  blocked: boolean,
  onCommand: (action: string) => void,
  exitFullScreen: () => void,
) {
  function command(action: string) {
    return (event: KeyboardEvent) => {
      const target = isElement(event.target) ? event.target : null;
      // Dialogs and menus own every key, including printable shortcuts.
      if (
        target?.closest('dialog, [role="menu"], input, textarea, select, [contenteditable=true]')
      ) {
        return;
      }
      if (
        target?.closest(".script-editor, .script-tab") &&
        ["delete", "clip", "play"].includes(action)
      ) {
        return;
      }
      if (action === "exitFullScreen") {
        exitFullScreen();
        return;
      }
      event.preventDefault();
      onCommand(action);
    };
  }
  useHotkeys(
    [
      ...bindings.map(([hotkey, action]) => ({ hotkey, callback: command(action) })),
      { hotkey: "Shift+S", callback: command("scrubAudio"), options: { requireReset: true } },
      { hotkey: { default: "Control+Z", alternates: ["Meta+Z"] }, callback: command("undo") },
      {
        hotkey: { default: "Control+Shift+Z", alternates: ["Shift+Meta+Z"] },
        callback: command("redo"),
      },
      { hotkey: "Escape", callback: command("exitFullScreen") },
    ],
    {
      target: window,
      enabled: !blocked,
      ignoreInputs: true,
      ignoreDefaultPrevented: true,
      preventDefault: false,
      stopPropagation: false,
    },
  );
}
