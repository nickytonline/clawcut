// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { useChatScroll } from "./useChatScroll";

function Chat({ history }: { history: Array<string> }) {
  const { list, readingHistory, onScroll, followLatest } = useChatScroll({
    history,
    chat: "one",
    inProgress: false,
    proposal: undefined,
    error: "",
  });
  return (
    <>
      <div ref={list} onScroll={onScroll}>
        {history.join(" ")}
      </div>
      {readingHistory && (
        <button type="button" onClick={followLatest}>
          Latest
        </button>
      )}
    </>
  );
}

it("preserves a reader's position during updates and resumes following when requested or the chat fits", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let resize: () => void;
  const disconnect = vi.fn();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resize = callback;
      }
      observe() {}
      disconnect = disconnect;
    },
  );
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Chat history={["first"]} />));
    const view = container.querySelector("div")!;
    Object.defineProperties(view, {
      scrollHeight: { value: 500 },
      clientHeight: { value: 100, writable: true },
    });
    const scrollUp = () => {
      view.scrollTop = 50;
      view.dispatchEvent(new Event("scroll"));
    };
    await act(async () => scrollUp());
    await act(async () => root.render(<Chat history={["first", "second"]} />));
    await act(async () => resize());
    expect(view.scrollTop).toBe(50);
    await act(async () => container.querySelector("button")!.click());
    expect(view.scrollTop).toBe(500);
    await act(async () => scrollUp());
    Object.defineProperty(view, "clientHeight", { value: 500 });
    await act(async () => resize());
    expect(container.querySelector("button")).toBeNull();
    expect(disconnect).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
  expect(disconnect).toHaveBeenCalledTimes(1);
});
