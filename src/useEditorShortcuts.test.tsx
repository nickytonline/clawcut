// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { useEditorShortcuts } from "./useEditorShortcuts";

function press(key: string, modifiers: KeyboardEventInit = {}, target: EventTarget = window) {
  const init = { bubbles: true, cancelable: true, key, ...modifiers };
  const event = new KeyboardEvent("keydown", init);
  target.dispatchEvent(event);
  target.dispatchEvent(new KeyboardEvent("keyup", init));
  return event.defaultPrevented;
}

it("routes editor shortcuts while respecting focused controls, dialogs and handled keys", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const command = vi.fn();
  const exit = vi.fn();
  function Host({ blocked = false }: { blocked?: boolean }) {
    useEditorShortcuts(blocked, command, exit);
    return (
      <>
        <textarea />
        <button type="button">Play</button>
        <div role="menu">
          <span />
        </div>
        <dialog open />
      </>
    );
  }
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  try {
    await act(async () => root.render(<Host />));
    for (const modifiers of [{ ctrlKey: true }, { metaKey: true }]) {
      expect(press("z", modifiers)).toBe(true);
      expect(press("Z", { ...modifiers, shiftKey: true })).toBe(true);
      expect(press("z", modifiers, el.querySelector("textarea")!)).toBe(false);
    }
    expect(press("?", { shiftKey: true })).toBe(true);
    expect(press("Escape")).toBe(false);
    expect(exit).toHaveBeenCalledTimes(1);
    expect(command.mock.calls).toEqual([["undo"], ["redo"], ["undo"], ["redo"], ["shortcuts"]]);
    command.mockClear();
    const shiftS = { key: "S", shiftKey: true, cancelable: true };
    window.dispatchEvent(new KeyboardEvent("keydown", shiftS));
    window.dispatchEvent(new KeyboardEvent("keydown", { ...shiftS, repeat: true }));
    window.dispatchEvent(new KeyboardEvent("keyup", shiftS));
    expect(command).toHaveBeenCalledExactlyOnceWith("scrubAudio");
    command.mockClear();
    expect(press("Enter", {}, el.querySelector("button")!)).toBe(false);
    expect(press(" ", {}, el.querySelector("button")!)).toBe(false);
    expect(press("s", {}, el.querySelector("span")!)).toBe(false);
    expect(press("s", {}, el.querySelector("dialog")!)).toBe(false);
    const handled = new KeyboardEvent("keydown", { key: "ArrowRight", cancelable: true });
    handled.preventDefault();
    window.dispatchEvent(handled);
    await act(async () => root.render(<Host blocked />));
    expect(press("n")).toBe(false);
    expect(command).not.toHaveBeenCalled();
    await act(async () => root.render(<Host />));
    expect(press("n")).toBe(true);
    expect(command).toHaveBeenCalledExactlyOnceWith("note");
  } finally {
    await act(async () => root.unmount());
    el.remove();
    vi.unstubAllGlobals();
  }
  expect(press("s")).toBe(false);
  expect(command).toHaveBeenCalledTimes(1);
});
