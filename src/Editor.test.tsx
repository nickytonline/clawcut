// @vitest-environment jsdom
import { it, expect, vi, beforeEach } from "vite-plus/test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider, QueryClient } from "@tanstack/react-query";
import { Editor } from "./Editor";

beforeEach(() => {
  const original = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  return () => {
    HTMLDialogElement.prototype.showModal = original;
  };
});

it("edits, undoes, adds a note and inspects local context in the sample workspace", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  const key = (key: string, ctrlKey = false) =>
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key, ctrlKey }));
    });
  const click = (selector: string) =>
    act(() => {
      el.querySelector<HTMLButtonElement>(selector)!.click();
    });
  try {
    await act(async () => {
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <Editor />
        </QueryClientProvider>,
      );
    });
    expect(el.querySelectorAll(".clip")).toHaveLength(6);
    await key("s");
    expect(el.querySelectorAll(".clip")).toHaveLength(7);
    await key("z", true);
    expect(el.querySelectorAll(".clip")).toHaveLength(6);
    await key("ArrowRight");
    expect(el.querySelector(".tc")?.textContent).toBe("00:00:04:13");
    await key("n");
    el.querySelector<HTMLTextAreaElement>("dialog textarea")!.value = "Tighten this section";
    await click("dialog form .primary");
    expect(el.textContent).toContain("Tighten this section");
    await click(".context");
    expect(el.querySelector("pre")?.textContent).toContain("Tighten this section");
    await click("dialog .btn");
    await click('[aria-label="Play"]');
    expect(el.querySelector('[aria-label="Pause"]')).toBeTruthy();
    await click('[aria-label="Pause"]');
  } finally {
    await act(async () => root.unmount());
    el.remove();
    vi.unstubAllGlobals();
  }
});

it("shows agent proposals for review and makes applied edits undoable", async () => {
  const { sample } = await import("./sample");
  const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const invoke = vi.fn(async (action: string) => {
    switch (action) {
      case "open":
        return { id: "folder", project: sample() };
      case "models":
        return ["offline:1b", "other:2b"];
      case "reports":
      case "conversation":
        return [];
      case "changed":
        return false;
      case "preview":
        return "test.mp4";
      case "ask":
        return {
          answer: "Remove one second",
          edits: [{ op: "trim", id: "c0", offset: 30, frames: 330 }],
        };
      default:
        return null;
    }
  });
  let dispatch: (action: string) => void = () => {};
  vi.stubGlobal("desktop", {
    invoke,
    listen: (fn: typeof dispatch) => {
      dispatch = fn;
      return () => {};
    },
  });
  const { Editor: Desktop } = await import("./Editor");
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  const settle = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <Desktop />
        </QueryClientProvider>,
      ),
    );
    await act(async () => dispatch("open"));
    await settle();
    expect(el.textContent).toContain("offline:1b");
    await act(() => {
      el.querySelector<HTMLButtonElement>(".suggest")!.click();
    });
    await act(() => {
      el.querySelector<HTMLButtonElement>(".send")!.click();
    });
    await settle();
    expect(el.querySelector(".timer")?.textContent).toContain("00:00:36:00");
    expect(el.textContent).toContain("Apply edits");
    await act(() => {
      el.querySelector<HTMLButtonElement>(".proposal .primary")!.click();
    });
    expect(el.querySelector(".timer")?.textContent).toContain("00:00:35:00");
    await act(() => dispatch("undo"));
    expect(el.querySelector(".timer")?.textContent).toContain("00:00:36:00");
  } finally {
    await act(async () => root.unmount());
    el.remove();
    pause.mockRestore();
    vi.unstubAllGlobals();
  }
});

it("opens a timeline flag directly and saves changes to that note only", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <Editor />
        </QueryClientProvider>,
      ),
    );
    const flags = el.querySelectorAll<HTMLButtonElement>(".ruler .pin");
    await act(() => flags[1].click());
    expect(el.querySelector(".tc")?.textContent).toBe("00:00:23:15");
    const dialog = el.querySelector('dialog[aria-label="Review note"]')!;
    const text = dialog.querySelector("textarea")!;
    expect(text.value).toBe("Check the narration timing here.");
    text.value = "Aligned with narration.";
    dialog.querySelector("select")!.value = "addressed";
    await act(() => dialog.querySelector<HTMLButtonElement>(".primary")!.click());
    expect(el.querySelector("dialog")).toBeNull();
    expect(flags[0].getAttribute("aria-label")).toContain("Hold on the revenue");
    expect(flags[1].getAttribute("aria-label")).toBe("Aligned with narration.");
    expect(el.querySelectorAll("article select")[1]).toHaveProperty("value", "addressed");
    await act(() => el.querySelector<HTMLButtonElement>('[aria-label^="Undo"]')!.click());
    expect(flags[1].getAttribute("aria-label")).toBe("Check the narration timing here.");
  } finally {
    await act(async () => root.unmount());
    el.remove();
    vi.unstubAllGlobals();
  }
});

it("targets the clicked clip and frame, and opens the keyboard menu at the playhead", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  const items = () => Array.from(document.querySelectorAll<HTMLElement>("[role=menuitem]"));
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <Editor />
        </QueryClientProvider>,
      ),
    );
    const canvas = el.querySelector<HTMLElement>(".canvas")!;
    vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(new DOMRect(-200, 400, 2160, 260));
    const clip = canvas.querySelector<HTMLElement>("[data-clip=c1] .strip")!;
    await act(async () => {
      clip.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          button: 2,
          clientX: 700,
          clientY: 450,
          cancelable: true,
        }),
      );
    });
    expect(el.querySelector(".tc")?.textContent).toBe("00:00:15:00");
    expect(el.querySelector(".clip.selected")?.textContent).toContain("Projects.mov");
    expect(document.querySelector("[role=menu]")?.textContent).toContain("Split clip");
    await act(async () =>
      items()
        .find((i) => i.textContent?.includes("Add note"))!
        .click(),
    );
    expect(el.querySelector("dialog")?.textContent).toContain("frame 450");
    el.querySelector<HTMLTextAreaElement>("dialog textarea")!.value = "New flag";
    await act(() => el.querySelector<HTMLButtonElement>("dialog .primary")!.click());
    expect(el.querySelector('.pin[aria-label="New flag"]')?.getAttribute("data-frame")).toBe("450");
    const ruler = canvas.querySelector<HTMLElement>("[role=slider]")!;
    await act(async () => {
      ruler.focus();
      ruler.dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          key: "F10",
          shiftKey: true,
          cancelable: true,
        }),
      );
    });
    expect(document.querySelector("[role=menu]")?.textContent).toContain("00:00:15:00");
    expect(document.querySelector("[role=menu]")?.textContent).not.toContain("Delete clip");
    await act(async () =>
      items()
        .find((i) => i.textContent?.includes("Add story beat"))!
        .click(),
    );
    expect(el.querySelector("dialog")?.textContent).toContain("frame 450");
  } finally {
    await act(async () => root.unmount());
    el.remove();
    vi.unstubAllGlobals();
  }
});
