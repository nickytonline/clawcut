// @vitest-environment jsdom
import { it, expect, vi, beforeEach } from "vite-plus/test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import {
  defaultScheduler,
  notifyManager,
  onlineManager,
  QueryClientProvider,
} from "@tanstack/react-query";
import { createDesktopQueryClient } from "./desktop-query";
import type { DeviceSettings } from "./device-settings";
import type { RenderLimitFailure } from "./render-limits";
import type { Extraction } from "./model";
import { Editor } from "./Editor";
// Load the lazy settings dialog up front so opening it never waits on a module import.
import "./ProjectSettings";

const preferences: DeviceSettings = {
  projectsDirectory: "/demo",
  globalAssetsDirectory: "/demo/global",
  logging: { level: "info", overridden: false },
  autosave: true,
  exportResolution: "4K",
};

beforeEach(() => {
  const original = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  // Deliver query updates inside the act() that caused them instead of on a later timer.
  notifyManager.setScheduler(queueMicrotask);
  return () => {
    notifyManager.setScheduler(defaultScheduler);
    HTMLDialogElement.prototype.showModal = original;
  };
});

const key = (key: string, ctrlKey = false, shiftKey = false) =>
  act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key, ctrlKey, shiftKey }));
  });

const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

it("edits, undoes, adds a note and inspects local context in the sample workspace", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  const click = (selector: string) =>
    act(async () => {
      el.querySelector<HTMLButtonElement>(selector)!.click();
    });
  try {
    await act(async () => {
      root.render(
        <QueryClientProvider client={createDesktopQueryClient()}>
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
    for (const [id, name, track] of [
      ["c2", "Insights.mov", "video"],
      ["c4", "Voiceover.wav", "voice"],
    ]) {
      await act(async () => el.querySelector<HTMLButtonElement>(`[data-clip="${id}"]`)!.click());
      await act(async () => el.querySelector<HTMLButtonElement>(".composer .context")!.click());
      expect(el.querySelector("dialog")?.textContent).toContain(name);
      const prompt = el.querySelector("pre")!.textContent;
      expect(prompt).not.toContain(name);
      expect(JSON.parse(prompt)).toMatchObject({
        selected: id,
        clips: expect.arrayContaining([expect.objectContaining({ id, track })]),
      });
      await act(async () => el.querySelector<HTMLButtonElement>("dialog .btn")!.click());
    }
    await click('[aria-label="Play"]');
    expect(el.querySelector('[aria-label="Pause"]')).toBeTruthy();
    await click('[aria-label="Pause"]');
  } finally {
    await act(async () => root.unmount());
    el.remove();
    vi.unstubAllGlobals();
  }
}, 15_000);

it("navigates project tabs with the keyboard without seeking or editing the timeline", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={createDesktopQueryClient()}>
          <Editor />
        </QueryClientProvider>,
      ),
    );
    const list = el.querySelector('[role="tablist"][aria-label="Project views"]')!;
    const tabs = Array.from(list.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    expect(tabs.map((tab) => tab.querySelector("span")?.textContent)).toEqual([
      "Assets",
      "Global assets",
      "Notes",
      "Transcript",
    ]);
    expect(list.querySelector("svg")).toBeNull();
    expect(list.querySelector("[data-slot=sidebar-trigger]")).toBeNull();
    const time = el.querySelector(".tc")?.textContent;
    const clips = el.querySelectorAll(".clip").length;
    await act(async () => tabs[0].focus());
    for (const [key, index] of [
      ["ArrowRight", 1],
      ["ArrowRight", 2],
      ["End", 3],
      ["ArrowRight", 0],
      ["ArrowLeft", 3],
      ["Home", 0],
      ["Enter", 0],
      [" ", 0],
    ] as const) {
      await act(async () => {
        document.activeElement!.dispatchEvent(
          new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
        );
        document.activeElement!.dispatchEvent(
          new KeyboardEvent("keyup", { key, bubbles: true, cancelable: true }),
        );
      });
      expect(document.activeElement).toBe(tabs[index]);
      expect(tabs[index].getAttribute("aria-selected")).toBe("true");
      expect(tabs.filter((tab) => tab.tabIndex === 0)).toEqual([tabs[index]]);
      const panel = document.getElementById(tabs[index].getAttribute("aria-controls")!)!;
      expect(panel.getAttribute("role")).toBe("tabpanel");
      expect(panel.getAttribute("aria-labelledby")).toBe(tabs[index].id);
      expect(panel.hidden).toBe(false);
      expect(el.querySelector(".tc")?.textContent).toBe(time);
      expect(el.querySelectorAll(".clip")).toHaveLength(clips);
      expect(el.querySelector("dialog")).toBeNull();
      expect(el.querySelector('[aria-label="Pause"]')).toBeNull();
    }
  } finally {
    await act(async () => root.unmount());
    el.remove();
    vi.unstubAllGlobals();
  }
});

it("collapses each sidebar independently and restores its width and draft", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={createDesktopQueryClient()}>
          <Editor />
        </QueryClientProvider>,
      ),
    );
    const button = (label: string) =>
      el.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;
    const library = button("Collapse Project panel");
    const agent = button("Collapse Agent panel");
    expect(library.closest(".library .tabs")).toBeTruthy();
    expect(agent.closest(".agent .panel-title")).toBeTruthy();
    expect(el.querySelector("header [data-slot=sidebar-trigger]")).toBeNull();
    const left = document.getElementById(library.getAttribute("aria-controls")!)!;
    const right = document.getElementById(agent.getAttribute("aria-controls")!)!;
    expect(left.hidden).toBe(false);
    expect(right.hidden).toBe(false);
    await act(async () => {
      left
        .querySelector(".divider")!
        .dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
      right.querySelector<HTMLButtonElement>(".suggest")!.click();
    });
    const draft = () =>
      el.querySelector<HTMLTextAreaElement>('[aria-label="Ask the agent"]')!.value;
    const prompt = draft();
    expect(prompt).toBeTruthy();
    await act(async () => library.click());
    expect(left.hidden).toBe(true);
    expect(right.hidden).toBe(false);
    const expandLibrary = button("Expand Project panel");
    expect(expandLibrary.closest(".viewer .panel-title")).toBeTruthy();
    expect(document.activeElement).toBe(expandLibrary);
    await act(async () => agent.click());
    expect(right.hidden).toBe(true);
    const expandAgent = button("Expand Agent panel");
    expect(expandAgent.closest(".viewer .panel-title")).toBeTruthy();
    expect(expandAgent.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(expandAgent);
    await act(async () => expandLibrary.click());
    expect(left.hidden).toBe(false);
    expect(document.activeElement).toBe(button("Collapse Project panel"));
    expect(left.style.width).toBe("284px");
    expect(right.hidden).toBe(true);
    await act(async () => expandAgent.click());
    expect(right.hidden).toBe(false);
    expect(document.activeElement).toBe(button("Collapse Agent panel"));
    expect(draft()).toBe(prompt);
    const dock = async (label: string) => {
      await act(async () => button("Agent panel layout").click());
      await settle();
      const item = Array.from(
        document.querySelectorAll<HTMLElement>('[role="menuitemradio"]'),
      ).find((option) => option.textContent?.includes(label));
      await act(async () => item!.click());
      await settle();
    };
    const layout = () => el.querySelector("main")?.dataset.agentLayout;
    expect(layout()).toBe("right");
    await dock("Full height on left");
    expect(layout()).toBe("left");
    expect(right.querySelector(".divider.left")).toBeTruthy();
    expect(left.querySelector(".divider.right")).toBeTruthy();
    await act(async () => {
      right
        .querySelector(".divider")!
        .dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    expect(right.style.width).toBe("372px");
    await dock("Above timeline");
    expect(layout()).toBe("above");
    expect(localStorage.getItem("clawcut.agentLayout")).toBe("above");
    expect(right.style.width).toBe("372px");
    expect(draft()).toBe(prompt);
  } finally {
    localStorage.removeItem("clawcut.agentLayout");
    await act(async () => root.unmount());
    el.remove();
    vi.unstubAllGlobals();
  }
});

it("renames an asset and its timeline labels in one undoable edit", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  const click = (selector: string) =>
    act(async () => el.querySelector<HTMLButtonElement>(selector)!.click());
  try {
    await act(async () => {
      root.render(
        <QueryClientProvider client={createDesktopQueryClient()}>
          <Editor />
        </QueryClientProvider>,
      );
    });
    await click('[aria-label="Rename Projects.mov"]');
    const input = el.querySelector<HTMLInputElement>("dialog input")!;
    const submit = el.querySelector<HTMLButtonElement>("dialog .primary")!;
    const type = (text: string) =>
      act(async () => {
        input.setRangeText(text, 0, input.value.length);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    expect(submit.disabled).toBe(true);
    await type("   ");
    expect(submit.disabled).toBe(true);
    await type("  Opening take  ");
    await click("dialog .primary");
    expect(el.querySelector('.clip[aria-label^="Opening take ·"]')).toBeTruthy();
    expect(el.querySelectorAll(".clip")).toHaveLength(6);
    await click('[aria-label^="Undo"]');
    expect(el.querySelector('[aria-label="Rename Projects.mov"]')).toBeTruthy();
    await click('[aria-label^="Redo"]');
    const search = el.querySelector<HTMLInputElement>('[aria-label="Search media"]')!;
    await act(async () => {
      search.setRangeText("projects.mov");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(el.querySelector(".filename span")?.textContent).toBe("Opening take");
  } finally {
    await act(async () => root.unmount());
    el.remove();
    vi.unstubAllGlobals();
  }
});

async function assetMenu(target: HTMLElement, label: string, keyboard = false) {
  await act(async () => {
    target.focus();
    target.dispatchEvent(
      keyboard
        ? new KeyboardEvent("keydown", {
            key: "F10",
            shiftKey: true,
            bubbles: true,
            cancelable: true,
          })
        : new MouseEvent("contextmenu", { button: 2, bubbles: true, cancelable: true }),
    );
  });
  const item = Array.from(
    document.querySelectorAll<HTMLElement>('[aria-label="Asset actions"] [role=menuitem]'),
  ).find((entry) => entry.textContent?.includes(label));
  expect(item).toBeTruthy();
  await act(async () => item!.click());
}

it("places a selected asset by dragging to a track without a click edit", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  const data = new Map<string, string>();
  const drag = (target: Element, type: string) =>
    act(async () => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 20 });
      Object.defineProperty(event, "dataTransfer", {
        value: { setData: data.set.bind(data), getData: data.get.bind(data) },
      });
      target.dispatchEvent(event);
    });
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={createDesktopQueryClient()}>
          <Editor />
        </QueryClientProvider>,
      ),
    );
    const thumbnail = el.querySelector<HTMLButtonElement>('[aria-label="Select Projects.mov"]')!;
    await act(async () => thumbnail.click());
    await drag(thumbnail, "dragstart");
    expect(data.get("asset")).toBe("a1");
    expect(el.querySelectorAll(".clip")).toHaveLength(6);
    vi.spyOn(el.querySelector(".canvas")!, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 1080, 240),
    );
    await drag(el.querySelector(".canvas .lane.video")!, "drop");
    expect(el.querySelectorAll(".clip")).toHaveLength(7);
    expect(el.querySelector(".canvas .lane.video .clip")?.getAttribute("aria-label")).toContain(
      "Projects.mov",
    );
  } finally {
    await act(async () => root.unmount());
    el.remove();
    vi.unstubAllGlobals();
  }
});

it("confirms asset removal and undoes all timeline uses together", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  const button = (selector: string) => el.querySelector<HTMLButtonElement>(selector)!;
  const click = (selector: string) => act(async () => button(selector).click());
  const add = '[aria-label="Select Projects.mov"]';
  try {
    await act(async () => {
      root.render(
        <QueryClientProvider client={createDesktopQueryClient()}>
          <Editor />
        </QueryClientProvider>,
      );
    });
    await act(async () => {
      button(add).dispatchEvent(
        new KeyboardEvent("keydown", { key: "Delete", bubbles: true, cancelable: true }),
      );
    });
    expect(el.querySelector("dialog")?.textContent).toContain("1 timeline clip");
    await click("dialog .soft");
    expect(el.querySelectorAll(".clip")).toHaveLength(6);
    await click(add);
    expect(button(add).getAttribute("aria-pressed")).toBe("true");
    expect(el.querySelectorAll(".clip")).toHaveLength(6);
    expect(button('[aria-label^="Undo"]').disabled).toBe(true);
    expect(button(".asset-action").textContent).toContain("Append to timeline");
    await click(".asset-action");
    await assetMenu(button(add), "Delete asset");
    expect(button("dialog .primary").textContent).toBe("Delete asset");
    expect(el.querySelector("dialog")?.getAttribute("aria-label")).toBe("Delete asset?");
    expect(el.querySelector("dialog")?.textContent).toContain("2 timeline clips");
    await click("dialog .primary");
    expect(button(add)).toBeNull();
    expect(el.querySelectorAll(".clip")).toHaveLength(5);
    await click('[aria-label^="Undo"]');
    expect(button(add)).toBeTruthy();
    expect(el.querySelectorAll(".clip")).toHaveLength(7);
    await click('[aria-label^="Redo"]');
    expect(button(add)).toBeNull();
    expect(el.querySelectorAll(".clip")).toHaveLength(5);
  } finally {
    await act(async () => root.unmount());
    el.remove();
    vi.unstubAllGlobals();
  }
});

it("confirms deleting even hidden assets and restores them and their clips in one undo", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  const button = (selector: string) => el.querySelector<HTMLButtonElement>(selector)!;
  const click = (selector: string) => act(async () => button(selector).click());
  const removeAll = '[aria-label="Delete all assets"]';
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={createDesktopQueryClient()}>
          <Editor />
        </QueryClientProvider>,
      ),
    );
    await assetMenu(button('[aria-label="Select Projects.mov"]'), "Append to timeline", true);
    const input = el.querySelector<HTMLInputElement>('[aria-label="Search media"]')!;
    const search = (value: string) =>
      act(async () => {
        input.setRangeText(value, 0, input.value.length);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    await search("Projects");
    expect(el.querySelectorAll(".asset")).toHaveLength(1);
    await click(removeAll);
    expect(el.querySelector("dialog")?.textContent).toContain("6 assets and 7 timeline clips");
    await click("dialog .soft");
    expect(el.querySelector("dialog")).toBeNull();
    expect(el.querySelectorAll(".clip")).toHaveLength(7);
    await click(removeAll);
    await click("dialog .primary");
    expect(button(removeAll).disabled).toBe(true);
    expect(el.querySelectorAll(".clip")).toHaveLength(0);
    await search("");
    expect(el.querySelectorAll(".asset")).toHaveLength(0);
    await click('[aria-label^="Undo"]');
    expect(el.querySelectorAll(".asset")).toHaveLength(6);
    expect(el.querySelectorAll(".clip")).toHaveLength(7);
    expect(button(removeAll).disabled).toBe(false);
    await click('[aria-label^="Redo"]');
    expect(el.querySelectorAll(".asset")).toHaveLength(0);
    expect(el.querySelectorAll(".clip")).toHaveLength(0);
  } finally {
    await act(async () => root.unmount());
    el.remove();
    vi.unstubAllGlobals();
  }
});

// Flush pending promises and the React updates they cause. No timers involved.
const settle = () => act(async () => {});

it.each(["saved", "unsaved", "unsupported"] as const)(
  "opens transcript editing from its tab and the project menu in a %s project",
  async (mode) => {
    const { sample } = await import("./sample");
    const project = sample();
    project.markers = [];
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    let command: (action: string) => void;
    vi.stubGlobal("desktop", {
      listen: (fn: typeof command) => {
        command = fn;
      },
      onTranscript: mode !== "unsupported" ? vi.fn(() => () => {}) : undefined,
      invoke: async (action: string) => {
        if (action === "bootstrap") {
          return { id: mode === "unsaved" ? undefined : "demo", project };
        }
        return action === "changed" ? false : [];
      },
    });
    const el = document.createElement("div");
    document.body.append(el);
    const root = createRoot(el);
    const click = (selector: string, label: string) =>
      act(async () => {
        const button = Array.from(el.querySelectorAll<HTMLButtonElement>(selector)).find(
          (b) => b.textContent?.trim() === label,
        );
        expect(button).toBeDefined();
        button!.click();
      });
    try {
      await act(async () =>
        root.render(
          <QueryClientProvider client={createDesktopQueryClient()}>
            <Editor />
          </QueryClientProvider>,
        ),
      );
      await settle();
      await click(".script-tab", "Transcript");
      expect(el.querySelector("dialog")).toBeNull();
      expect(el.querySelector('.script-tab[aria-selected="true"]')).toBeTruthy();
      await act(async () => command("file"));
      await click("dialog button", "Edit by transcript");
      expect(el.querySelector("dialog")).toBeNull();
      expect(el.querySelector(".script-editor")).toBeTruthy();
      if (mode === "unsaved") {
        expect(el.querySelector(".script-editor")?.textContent).toContain(
          "Save your project in a folder",
        );
        await click(".script-editor button", "Save project…");
        expect(el.querySelector("dialog")).toBeTruthy();
        return;
      }
      if (mode === "saved") {
        await click(".script-editor button", "Search & settings");
        expect(el.querySelector('dialog[aria-label="Background transcript"]')).toBeTruthy();
        expect(
          el.querySelector('input[type="file"][aria-label="Load timestamped text"]'),
        ).toBeNull();
        await click("dialog button", "Import transcript");
      } else {
        await click(".script-editor button", "Import transcript");
      }
      expect(el.querySelector('dialog[aria-label="Import transcript"] textarea')).toBeTruthy();
      expect(el.querySelector('dialog input[aria-label="Load timestamped text"]')).toBeTruthy();
    } finally {
      await act(async () => root.unmount());
      el.remove();
      vi.unstubAllGlobals();
    }
  },
);

function playhead(el: HTMLElement) {
  const ruler = el.querySelector<HTMLElement>('[aria-label="Playhead"]')!;
  ruler.setPointerCapture = vi.fn();
  vi.spyOn(el.querySelector(".canvas")!, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 1080, 260),
  );
  const pointer = (type: string, clientX: number) =>
    act(async () => {
      ruler.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX }));
    });
  return { pointer, frame: () => Number(ruler.getAttribute("aria-valuenow")) };
}

it("seeks once per arrow key on a focused track and respects pointer position", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={createDesktopQueryClient()}>
          <Editor />
        </QueryClientProvider>,
      ),
    );
    const { frame } = playhead(el);
    const lane = el.querySelector<HTMLElement>('[role="group"][aria-label="Video track"]')!;
    lane.focus();
    await act(async () => {
      lane.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 89 }));
    });
    expect(frame()).toBe(89);
    for (const [key, expected] of [
      ["ArrowRight", 90],
      ["ArrowLeft", 89],
    ] as const) {
      await act(async () => {
        lane.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
      });
      expect(frame()).toBe(expected);
    }
  } finally {
    await act(async () => root.unmount());
    el.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it("repeats held transport steps and stops without an extra release click", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={createDesktopQueryClient()}>
          <Editor />
        </QueryClientProvider>,
      ),
    );
    vi.useFakeTimers();
    const { frame } = playhead(el);
    const [rewind, previous, play, next, forward] = el.querySelectorAll<HTMLButtonElement>(
      ".transport .controls button",
    );
    const capture = vi.fn();
    const pointer = (button: HTMLButtonElement, type: string, id = 1) =>
      act(async () => {
        button.setPointerCapture = capture;
        button.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: id, detail: 1 }));
      });
    await act(async () => play.click());
    await pointer(next, "pointerdown");
    expect(capture).toHaveBeenCalledWith(1);
    expect(play.getAttribute("aria-label")).toBe("Play");
    expect(frame()).toBe(133);
    await advance(300);
    await pointer(next, "pointerup");
    await pointer(next, "click");
    await advance(500);
    expect(frame()).toBe(133);

    await pointer(previous, "pointerdown");
    await advance(600);
    expect(frame()).toBe(129);
    await pointer(previous, "lostpointercapture");
    await advance(500);
    expect(frame()).toBe(129);
    await pointer(forward, "pointerdown");
    await pointer(forward, "pointerup", 2);
    await advance(600);
    expect(frame()).toBe(579);
    await pointer(forward, "pointerup");
    await pointer(forward, "click");
    await advance(500);
    expect(frame()).toBe(579);
    await pointer(rewind, "pointerdown");
    await advance(350);
    await pointer(rewind, "pointercancel");
    await advance(500);
    expect(frame()).toBe(279);

    await pointer(next, "pointerdown");
    await act(async () => {
      window.dispatchEvent(new Event("blur"));
    });
    await advance(500);
    expect(frame()).toBe(280);
    for (const k of [" ", "Enter"]) {
      const press = (type: string, repeat = false) =>
        act(async () => {
          next.dispatchEvent(
            new KeyboardEvent(type, { key: k, bubbles: true, cancelable: true, repeat }),
          );
        });
      const start = frame();
      await press("keydown");
      await press("keydown", true);
      await advance(475);
      await press("keyup");
      await advance(500);
      expect(frame()).toBe(start + 3);
    }
    await pointer(rewind, "pointerdown");
    await advance(2000);
    expect(frame()).toBe(0);
    await pointer(rewind, "pointerup");
    await pointer(forward, "pointerdown");
    await advance(3000);
    expect(frame()).toBe(1079);
    await pointer(forward, "pointerup");
    await act(async () => previous.click());
    expect(frame()).toBe(1078);
  } finally {
    await act(async () => root.unmount());
    el.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it("stays paused after an interrupted scrub or a release at the end", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={createDesktopQueryClient()}>
          <Editor />
        </QueryClientProvider>,
      ),
    );
    vi.useFakeTimers();
    const { pointer, frame } = playhead(el);
    for (const event of ["pointercancel", "lostpointercapture"]) {
      await key(" ");
      await pointer("pointerdown", 300);
      await pointer(event, 0);
      await pointer("pointerup", 420);
      expect(frame()).toBe(300);
      expect(el.querySelector('[aria-label="Play"]')).toBeTruthy();
    }
    await key(" ");
    await pointer("pointerdown", 300);
    await key("ArrowRight");
    await pointer("pointerup", 420);
    expect(frame()).toBe(301);
    expect(el.querySelector('[aria-label="Play"]')).toBeTruthy();

    await key(" ");
    await pointer("pointerdown", 900);
    await pointer("pointerup", 1100);
    expect(frame()).toBe(1079);
    expect(el.querySelector('[aria-label="Play"]')).toBeTruthy();
    await key(" ");
    expect(frame()).toBe(0);
    await pointer("pointerdown", 180);
    await pointer("pointerup", 180);
    await advance(110);
    expect(frame()).toBeGreaterThan(180);
    expect(frame()).toBeLessThan(185);
  } finally {
    await act(async () => root.unmount());
    el.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it("cues frames across a cut without rebuilding the timeline and resumes only a running preview", async () => {
  const { sample } = await import("./sample");
  const project = sample();
  project.clips = project.clips.filter((clip) => clip.track === "video");
  project.markers.push({ id: "transcript", at: 330, kind: "phrase", text: "Across the cut" });
  const agent = Promise.withResolvers<string>();
  const invoke = vi.fn(async (action: string) => {
    if (action === "bootstrap") {
      return { id: "demo", project };
    }
    if (action === "agentStatus") {
      return agent.promise;
    }
    return action === "changed" ? false : [];
  });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("desktop", { invoke, listen: vi.fn() });
  const media = HTMLMediaElement.prototype;
  vi.spyOn(media, "readyState", "get").mockReturnValue(4);
  vi.spyOn(media, "duration", "get").mockReturnValue(60);
  const play = vi.spyOn(media, "play").mockResolvedValue(undefined);
  const model = await import("./model");
  const compile = vi.spyOn(model, "compile");
  const noteFrame = vi.spyOn(model, "noteFrame");
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={createDesktopQueryClient()}>
          <Editor />
        </QueryClientProvider>,
      ),
    );
    await settle();
    vi.useFakeTimers();
    const { pointer, frame } = playhead(el);
    const next = el.querySelectorAll("video")[1];
    const captions = el.querySelector<HTMLButtonElement>('[aria-label="Toggle preview captions"]')!;
    const canvas = el.querySelector(".preview-canvas")!;
    expect(captions.getAttribute("aria-pressed")).toBe("false");
    await act(async () => captions.click());
    expect(captions.getAttribute("aria-pressed")).toBe("true");
    await key(" ");
    await pointer("pointerdown", 300);
    play.mockClear();
    compile.mockClear();
    noteFrame.mockClear();
    await pointer("pointermove", 238);
    expect(frame()).toBe(240);
    expect(canvas.textContent).not.toContain("Across the cut");
    // An IPC reply can redraw the Agent between pointer moves.
    agent.resolve("ready");
    await advance(1);
    expect(el.querySelector('[title="OpenClaw Gateway"]')?.textContent).toBe("Ready");
    for (const x of [330, 359, 375, 390]) {
      await pointer("pointermove", x);
      expect(canvas.textContent).toContain("Across the cut");
    }
    expect(compile).not.toHaveBeenCalled();
    expect(noteFrame).not.toHaveBeenCalled();
    expect(play).not.toHaveBeenCalled();
    expect(el.querySelector('[data-active="true"] video')).toBe(next);
    expect(next.currentTime).toBe(1);
    expect(frame()).toBe(390);
    await pointer("pointerup", 420);
    await pointer("lostpointercapture", 420);
    expect(frame()).toBe(420);
    expect(play).toHaveBeenCalledTimes(1);
    expect(play.mock.contexts[0]).toBe(next);
    await advance(110);
    expect(frame()).toBeGreaterThan(420);
    expect(frame()).toBeLessThan(425);

    await key(" ");
    await act(async () => captions.click());
    expect(canvas.textContent).not.toContain("Across the cut");
    await pointer("pointerdown", 80);
    await pointer("pointermove", 120);
    await pointer("pointerup", 120);
    expect(frame()).toBe(120);
    expect(el.querySelector('[aria-label="Play"]')).toBeTruthy();
    expect(invoke.mock.calls.some(([action]) => action === "preview")).toBe(false);
  } finally {
    await act(async () => root.unmount());
    el.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it("remembers scrub audio, respects mute and stops samples when the playhead is released", async () => {
  const { sample } = await import("./sample");
  const project = sample();
  project.clips[4].muted = true;
  Object.assign(project.clips[5], { offset: 300, frames: 780 });
  const samples = new Int16Array(120_000);
  for (let i = 0; i < samples.length; i++) {
    samples[i] = i % 400;
  }
  const read = vi.fn<(_: object) => Uint8Array>(() => new Uint8Array(samples.buffer));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("desktop", {
    listen: vi.fn(),
    async invoke(action: string, data: object) {
      switch (action) {
        case "bootstrap":
          return { id: "demo", project };
        case "settings":
          return preferences;
        case "scrubAudio":
          return read(data);
        case "changed":
          return false;
        default:
          return [];
      }
    },
  });
  const start = vi.fn();
  const close = vi.fn();
  let channel: Float32Array;
  const playbackRate = { value: 0 };
  vi.stubGlobal(
    "AudioContext",
    class {
      close = close;
      createBuffer(_channels: number, size: number) {
        channel = new Float32Array(size);
        return { getChannelData: () => channel };
      }
      createBufferSource() {
        return { playbackRate, connect: vi.fn(), start };
      }
    },
  );
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  const client = createDesktopQueryClient();
  const render = (key: string) =>
    act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <Editor key={key} />
        </QueryClientProvider>,
      ),
    );
  const click = (label: string) =>
    act(async () => el.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.click());
  const setting = () => el.querySelector<HTMLInputElement>('[aria-keyshortcuts="Shift+S"]')!;
  try {
    await render("first");
    await click("Global settings");
    const restrictions = el.querySelector('[aria-label="Agent web access"]')!;
    expect(restrictions.querySelector("summary")?.textContent).toBe(
      "Blocked IP ranges (read-only)",
    );
    expect(restrictions.textContent).toContain("10.0.0.0/8");
    expect(restrictions.textContent).toContain("fc00::/7");
    expect(restrictions.textContent).toContain("2600::/12");
    expect(restrictions.querySelector("input, textarea, select, button")).toBeNull();
    expect(setting().checked).toBe(true);
    await act(async () => setting().click());
    await render("second");
    await click("Global settings");
    expect(setting().checked).toBe(false);
    await click("Close");
    await settle();
    vi.useFakeTimers();
    expect(el.querySelector('[aria-label="Toggle preview captions"]')).toBeNull();
    const { pointer } = playhead(el);
    await pointer("pointerdown", 30);
    await pointer("pointermove", 60);
    await advance(200);
    expect(read).not.toHaveBeenCalled();
    await key("S", false, true);
    expect(localStorage.getItem("clawcut.scrubAudio")).toBe("true");
    expect(el.textContent).toContain("Scrub audio on");
    await pointer("pointermove", 90);
    await advance(125);
    expect(read).toHaveBeenCalledExactlyOnceWith({ id: "demo", path: "media/a5.mp3", block: 1 });
    expect(start).toHaveBeenCalledOnce();
    expect(playbackRate.value).toBe(3);
    expect(channel![100]).toBeCloseTo((100 * 0.18) / 32_768, 7);
    await pointer("pointermove", 75);
    await advance(65);
    expect(channel![100]).toBeCloseTo((299 * 0.18) / 32_768, 7);
    expect(read).toHaveBeenCalledOnce();
    // Releasing during the throttle window must cancel the queued sample.
    await pointer("pointermove", 76);
    await pointer("pointerup", 76);
    expect(close).toHaveBeenCalledOnce();
    await advance(100);
    expect(start).toHaveBeenCalledTimes(2);
    await click("Toggle preview sound");
    await pointer("pointerdown", 80);
    await pointer("pointermove", 100);
    await advance(250);
    await pointer("pointerup", 100);
    expect(start).toHaveBeenCalledTimes(2);
    await advance(1600);
    expect(el.textContent).not.toContain("Scrub audio on");
  } finally {
    await act(async () => root.unmount());
    client.clear();
    localStorage.removeItem("clawcut.scrubAudio");
    el.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it("plays a reordered cut immediately and preloads the full still across edits and undo", async () => {
  const { sample } = await import("./sample");
  const project = sample();
  Object.assign(project.assets[1], { kind: "image", name: "Frame.png", path: "media/a1.png" });
  Object.assign(project.clips[1], { frames: 6, layout: "inset", fade: true });
  const invoke = vi.fn(async (action: string) => {
    if (action === "bootstrap") {
      return { id: "demo", project };
    }
    return action === "changed" ? false : [];
  });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("desktop", { invoke, listen: vi.fn() });
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  const click = (label: string) =>
    act(async () => el.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.click());
  const active = '.stage [data-active="true"] ';
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={createDesktopQueryClient()}>
          <Editor />
        </QueryClientProvider>,
      ),
    );
    await settle();
    const still = el.querySelector(".stage img");
    expect(still?.getAttribute("src")).toBe("cut://demo/media/a1.png");
    expect(el.querySelector(active + "video")?.getAttribute("src")).toBe("cut://demo/media/a0.mov");
    await act(async () => el.querySelector<HTMLButtonElement>('[data-clip="c0"]')!.click());
    await click("Clip settings (Enter)");
    await click("Move later");
    expect(el.querySelector(active + "img")).toBe(still);
    expect(still?.parentElement?.classList.contains("inset")).toBe(true);
    expect(still?.parentElement?.style.opacity).toBe("0");
    expect(el.querySelector(".stage video")?.getAttribute("src")).toBe("cut://demo/media/a0.mov");
    await click("Play");
    expect(el.querySelector('[aria-label="Pause"]')).toBeTruthy();
    await click("Pause");
    for (let frame = 1; frame <= 6; frame++) {
      await key("ArrowRight");
      expect(el.querySelector(active + "img")).toBe(frame < 6 ? still : null);
      if (frame === 3) {
        expect(still?.parentElement?.style.opacity).toBe("1");
      }
    }
    expect(el.querySelector(active + "video")?.getAttribute("src")).toBe("cut://demo/media/a0.mov");
    await key("ArrowLeft");
    expect(el.querySelector(active + "img")).toBeTruthy();
    await key("z", true);
    expect(el.querySelector(active + "video")?.getAttribute("src")).toBe("cut://demo/media/a0.mov");
    expect(invoke.mock.calls.some(([action]) => action === "preview")).toBe(false);
  } finally {
    await act(async () => root.unmount());
    el.remove();
    vi.unstubAllGlobals();
  }
});

it("previews one sidebar audio asset at a time without selecting, importing or editing", async () => {
  const { sample } = await import("./sample");
  const project = sample();
  const invoke = vi.fn(async (action: string) => {
    if (action === "bootstrap") {
      return { id: "demo", project };
    }
    if (action === "globalAssets") {
      return [project.assets[4]];
    }
    return action === "changed" ? false : [];
  });
  const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("desktop", { invoke, listen: vi.fn() });
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  const button = (label: string) => el.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;
  const click = (label: string) => act(async () => button(label).click());
  const audio = () => el.querySelector<HTMLAudioElement>(".library audio")!;
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={createDesktopQueryClient()}>
          <Editor />
        </QueryClientProvider>,
      ),
    );
    await settle();
    expect(el.querySelectorAll(".asset .preview-asset")).toHaveLength(2);
    expect(audio()).toBeNull();
    await click("Play Voiceover.wav");
    const voice = audio();
    expect(voice.src).toBe("cut://demo/media/a4.wav");
    expect(play.mock.contexts.at(-1)).toBe(voice);
    expect(button("Select Voiceover.wav").getAttribute("aria-pressed")).toBe("false");
    await click("Pause Voiceover.wav");
    expect(pause.mock.contexts.at(-1)).toBe(voice);
    await click("Play Voiceover.wav");
    expect(play.mock.contexts.at(-1)).toBe(voice);
    await click("Play Daybreak.mp3");
    expect(pause.mock.contexts.at(-1)).toBe(voice);
    expect(audio().src).toBe("cut://demo/media/a5.mp3");
    await click("Play");
    expect(audio()).toBeNull();
    await click("Play Voiceover.wav");
    expect(button("Play")).toBeTruthy();
    expect(audio()).toBeTruthy();
    await act(async () =>
      el.querySelector<HTMLButtonElement>(".tabs button:nth-child(2)")!.click(),
    );
    await settle();
    expect(audio()).toBeNull();
    await click("Play Voiceover.wav");
    expect(audio().src).toBe("cut://demo/global/media/a4");
    await act(async () => {
      audio().dispatchEvent(new Event("error"));
    });
    expect(audio().src).toBe("cut://demo/global/proxy/a4");
    const proxy = audio();
    await click("Pause Voiceover.wav");
    await click("Play Voiceover.wav");
    expect(audio()).toBe(proxy);
    await act(async () => {
      proxy.dispatchEvent(new Event("error"));
    });
    expect(audio()).toBeNull();
    expect(el.textContent).toContain("Couldn’t play Voiceover.wav.");
    await click("Play Voiceover.wav");
    expect(audio().src).toBe("cut://demo/global/media/a4");
    await act(async () => {
      audio().dispatchEvent(new Event("ended"));
    });
    expect(audio()).toBeNull();
    await click("Play Voiceover.wav");
    await click("Collapse Project panel");
    expect(audio()).toBeNull();
    expect(invoke.mock.calls.some(([action]) => action === "importGlobalAsset")).toBe(false);
    expect(el.querySelectorAll(".clip")).toHaveLength(6);
    expect(el.querySelector<HTMLButtonElement>('[aria-label^="Undo"]')?.disabled).toBe(true);
  } finally {
    await act(async () => root.unmount());
    el.remove();
    vi.unstubAllGlobals();
    play.mockRestore();
    pause.mockRestore();
  }
});

it("resets the library on open and ignores a late global list from the previous project", async () => {
  const { sample } = await import("./sample");
  const project = sample();
  const previous = Promise.withResolvers<typeof project.assets>();
  const list = vi
    .fn<(id: string) => Promise<typeof project.assets>>()
    .mockResolvedValue([project.assets[1]])
    .mockReturnValueOnce(previous.promise)
    .mockRejectedValueOnce(Error("Library unavailable"));
  const invoke = vi.fn(async (action: string, input: { id: string }) => {
    switch (action) {
      case "bootstrap":
        return { id: "first", project };
      case "open":
        return { id: "second", project };
      case "changed":
        return false;
      case "globalAssets":
        return list(input.id);
      default:
        return [];
    }
  });
  let dispatch!: (action: string) => void;
  vi.stubGlobal("desktop", {
    invoke,
    listen: (handler: typeof dispatch) => {
      dispatch = handler;
    },
  });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  const click = async (selector: string) => {
    await act(async () => el.querySelector<HTMLButtonElement>(selector)!.click());
    await settle();
  };
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={createDesktopQueryClient()}>
          <Editor />
        </QueryClientProvider>,
      ),
    );
    await settle();
    await click(".tabs button:nth-child(2)");
    expect(list).toHaveBeenCalledExactlyOnceWith("first");
    expect(el.querySelector(".library [role=status]")?.textContent).toContain(
      "Loading global assets",
    );
    await act(async () => dispatch("open"));
    await settle();
    expect(el.querySelector(".tabs [aria-selected=true]")?.textContent).toBe("Assets");
    expect(list).toHaveBeenCalledOnce();
    await click(".tabs button:nth-child(2)");
    expect(el.querySelector(".library [role=alert]")?.textContent).toContain("Couldn’t load");
    await click(".library [role=alert] + button");
    expect(list.mock.calls).toEqual([["first"], ["second"], ["second"]]);
    await act(async () => previous.resolve([project.assets[0]]));
    await settle();
    expect(el.querySelectorAll(".asset")).toHaveLength(1);
    expect(el.querySelector('[aria-label="Select Projects.mov"] img')?.getAttribute("src")).toBe(
      "cut://second/global/a1.jpg",
    );
  } finally {
    await act(async () => root.unmount());
    el.remove();
    pause.mockRestore();
    vi.unstubAllGlobals();
  }
});

it("promotes, renames, copies and deletes a global asset independently of the cut", async () => {
  const { sample } = await import("./sample");
  const project = sample();
  const source = project.assets[0];
  const promoted = { ...source, id: "global", path: "media/global.mov" };
  const renamed = { ...promoted, name: "Intro" };
  const copy = { ...renamed, id: "copy", path: "media/copy.mov" };
  let catalog: typeof project.assets = [];
  const invoke = vi.fn(async (action: string) => {
    switch (action) {
      case "bootstrap":
        return { id: "demo", project };
      case "changed":
        return false;
      case "globalAssets":
        return catalog;
      case "promoteAsset":
        catalog = [promoted];
        return promoted;
      case "renameGlobalAsset":
        catalog = [renamed];
        return renamed;
      case "deleteGlobalAsset":
        catalog = [];
        return undefined;
      case "importGlobalAsset":
        return copy;
      default:
        return [];
    }
  });
  const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("desktop", { invoke, listen: vi.fn() });
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  const click = async (selector: string) => {
    await act(async () => el.querySelector<HTMLButtonElement>(selector)!.click());
    await settle();
  };
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={createDesktopQueryClient()}>
          <Editor />
        </QueryClientProvider>,
      ),
    );
    await settle();
    expect(invoke).not.toHaveBeenCalledWith("globalAssets", expect.anything());
    await assetMenu(
      el.querySelector<HTMLElement>('[aria-label="Select Dashboard.mov"]')!,
      "Copy to Global assets",
    );
    await settle();
    expect(invoke).toHaveBeenCalledWith("promoteAsset", { id: "demo", asset: source });
    expect(el.querySelector(".tabs [aria-selected=true]")?.textContent).toBe("Global assets");
    expect(el.querySelector(".thumbnail img")?.getAttribute("src")).toBe(
      "cut://demo/global/global.jpg",
    );
    expect(el.querySelector('[aria-label="Delete all assets"]')).toBeNull();
    await click('[aria-label="Rename Dashboard.mov"]');
    const input = el.querySelector<HTMLInputElement>("dialog input")!;
    await act(async () => {
      input.setRangeText("Intro", 0, input.value.length);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("dialog .primary");
    expect(invoke).toHaveBeenCalledWith("renameGlobalAsset", {
      id: "demo",
      assetId: "global",
      name: "Intro",
    });
    expect(el.querySelector<HTMLButtonElement>('[aria-label^="Undo"]')?.disabled).toBe(true);
    await click('[aria-label="Select Intro"]');
    expect(invoke).not.toHaveBeenCalledWith("importGlobalAsset", expect.anything());
    await click(".asset-action");
    expect(invoke).toHaveBeenCalledWith("importGlobalAsset", { id: "demo", assetId: "global" });
    expect(el.querySelectorAll(".asset")).toHaveLength(7);
    expect(el.querySelectorAll(".clip")).toHaveLength(6);
    await click(".tabs button:nth-child(2)");
    await click('[aria-label="Delete Intro from Global assets"]');
    expect(el.querySelector("dialog")?.textContent).toContain(
      "Copies in projects will stay intact",
    );
    await click("dialog .soft");
    expect(invoke).not.toHaveBeenCalledWith("deleteGlobalAsset", expect.anything());
    await click('[aria-label="Delete Intro from Global assets"]');
    await click("dialog .primary");
    expect(invoke).toHaveBeenCalledWith("deleteGlobalAsset", { id: "demo", assetId: "global" });
    expect(el.querySelectorAll(".asset")).toHaveLength(0);
    await click(".tabs button:first-child");
    expect(el.querySelector('[aria-label="Select Dashboard.mov"]')).toBeTruthy();
    expect(el.querySelector('[aria-label="Select Intro"]')).toBeTruthy();
    await click('[aria-label^="Undo"]');
    expect(el.querySelectorAll(".asset")).toHaveLength(6);
  } finally {
    await act(async () => root.unmount());
    el.remove();
    pause.mockRestore();
    vi.unstubAllGlobals();
  }
});

it.each(["success", "failure", "unmount"])(
  "moves a used asset offline and waits for the project save before deleting the global copy (%s)",
  async (outcome) => {
    const { sample } = await import("./sample");
    const project = sample();
    const source = project.assets[1];
    const global = { ...source, id: "shared", path: "media/shared.mov" };
    const copy = { ...source, id: "returned", path: "media/returned.mov" };
    const writing = Promise.withResolvers<void>();
    const invoke = vi.fn(async (action: string) => {
      switch (action) {
        case "bootstrap":
          return { id: "demo", project };
        case "settings":
          return { ...preferences, autosave: false };
        case "changed":
          return false;
        case "promoteAsset":
          return global;
        case "globalAssets":
          return [global];
        case "importGlobalAsset":
          return copy;
        case "save":
          return writing.promise;
        default:
          return [];
      }
    });
    const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("desktop", { invoke, listen: vi.fn() });
    const el = document.createElement("div");
    document.body.append(el);
    const root = createRoot(el);
    const button = (selector: string) => el.querySelector<HTMLButtonElement>(selector)!;
    const click = async (selector: string) => {
      await act(async () => button(selector).click());
      await settle();
    };
    const wasOnline = onlineManager.isOnline();
    try {
      onlineManager.setOnline(false);
      await act(async () =>
        root.render(
          <QueryClientProvider client={createDesktopQueryClient()}>
            <Editor />
          </QueryClientProvider>,
        ),
      );
      await settle();
      await assetMenu(button('[aria-label="Select Projects.mov"]'), "Move to Global assets");
      expect(button("dialog .primary").textContent).toBe("Move to Global assets");
      expect(el.querySelector("dialog")?.textContent).toContain("Existing clips will keep playing");
      await click("dialog .primary");
      expect(invoke).toHaveBeenCalledWith("promoteAsset", { id: "demo", asset: source });
      await click(".tabs button:first-child");
      expect(el.querySelectorAll(".asset")).toHaveLength(5);
      expect(el.querySelectorAll(".clip")).toHaveLength(6);
      expect(el.querySelector('.clip[aria-label^="Projects.mov"]')).toBeTruthy();
      await click('[aria-label^="Undo"]');
      expect(el.querySelectorAll(".asset")).toHaveLength(6);
      await click('[aria-label^="Redo"]');
      await click(".tabs button:nth-child(2)");
      await assetMenu(button('[aria-label="Select Projects.mov"]'), "Move to project");
      await click("dialog .primary");
      expect(invoke).toHaveBeenCalledWith("save", {
        id: "demo",
        project: expect.objectContaining({ assets: expect.arrayContaining([copy]) }),
      });
      expect(button(".saved").textContent).toBe("Updating assets…");
      expect(invoke).not.toHaveBeenCalledWith("deleteGlobalAsset", expect.anything());
      if (outcome === "unmount") {
        await act(async () => root.render(null));
      }
      await act(async () => {
        if (outcome === "failure") {
          writing.reject(Error("Could not save"));
        } else {
          writing.resolve();
        }
      });
      await settle();
      if (outcome === "success") {
        expect(invoke).toHaveBeenCalledWith("deleteGlobalAsset", { id: "demo", assetId: "shared" });
      } else {
        expect(invoke).not.toHaveBeenCalledWith("deleteGlobalAsset", expect.anything());
      }
      if (outcome === "unmount") {
        return;
      }
      if (outcome === "failure") {
        expect(el.textContent).toContain("Could not save");
      }
      expect(el.querySelectorAll(".clip")).toHaveLength(6);
      expect(el.querySelectorAll(".asset")).toHaveLength(6);
      await click('[aria-label^="Undo"]');
      expect(el.querySelectorAll(".asset")).toHaveLength(5);
    } finally {
      await act(async () => root.unmount());
      onlineManager.setOnline(wasOnline);
      el.remove();
      pause.mockRestore();
      vi.unstubAllGlobals();
    }
  },
);

it("exports offline from the toolbar and File menu and refreshes local history", async () => {
  const { sample } = await import("./sample");
  const project = sample();
  const report = {
    version: "v001",
    created: new Date().toISOString(),
    checks: [],
    beats: [],
    project,
  };
  const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let finish!: (result: typeof report) => void;
  const pending = new Promise<typeof report>((resolve) => {
    finish = resolve;
  });
  const show = vi.fn<(action: string, data: unknown) => void>();
  const remember = vi.fn<(data: unknown) => string>().mockReturnValue("1440p");
  const renderVideo = vi
    .fn<(data: unknown) => Promise<typeof report | null>>()
    .mockResolvedValueOnce(null)
    .mockReturnValueOnce(pending);
  let dispatch!: (action: string) => void;
  vi.stubGlobal("desktop", {
    invoke: async (action: string, data: unknown) => {
      switch (action) {
        case "bootstrap":
          return { id: "demo", project };
        case "settings":
          return preferences;
        case "setExportResolution":
          return remember(data);
        case "export":
          return renderVideo(data);
        case "show":
        case "showLogs":
        case "showOpenShellLogs":
          return show(action, data);
        case "reports":
          return renderVideo.mock.calls.length === 2 ? [report] : [];
        case "changed":
          return false;
        default:
          return [];
      }
    },
    listen: (fn: typeof dispatch) => {
      dispatch = fn;
      return () => {};
    },
  });
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  const wasOnline = onlineManager.isOnline();
  const client = createDesktopQueryClient();
  try {
    onlineManager.setOnline(false);
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <Editor />
        </QueryClientProvider>,
      ),
    );
    await settle();
    expect(client.getQueryData(["reports", "demo"])).toEqual([]);
    await act(async () => dispatch("logs"));
    await act(async () => dispatch("openShellLogs"));
    expect(show).toHaveBeenCalledWith("showLogs", { id: "demo" });
    expect(show).toHaveBeenCalledWith("showOpenShellLogs", { id: "demo" });
    const button = el.querySelector<HTMLButtonElement>('[aria-label="Export video"]')!;
    const choose = async (title: string) => {
      const control = [...el.querySelectorAll<HTMLButtonElement>("dialog button")].find(
        (element) => element.textContent === title,
      )!;
      await act(async () => control.click());
    };
    const resolution = () => el.querySelector<HTMLSelectElement>("dialog select:not(#appearance)")!;
    const changeResolution = (value: string) =>
      act(async () => {
        resolution().value = value;
        resolution().dispatchEvent(new Event("change", { bubbles: true }));
      });
    await act(async () => button.click());
    expect(resolution().value).toBe("4K");
    expect(resolution().textContent).toContain("3840 × 2160");
    const frameRate = () => el.querySelectorAll<HTMLSelectElement>("dialog select")[1];
    expect(frameRate().value).toBe("60");
    await changeResolution("1080p");
    await choose("Cancel");
    expect(renderVideo).not.toHaveBeenCalled();
    await act(async () => button.click());
    expect(el.querySelectorAll("dialog input:checked")).toHaveLength(0);
    expect(resolution().value).toBe("4K");
    await changeResolution("1080p");
    expect(frameRate().value).toBe("60");
    await act(async () => {
      frameRate().value = "30";
      frameRate().dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => el.querySelector<HTMLInputElement>("dialog input")!.click());
    await choose("Choose location…");
    await settle();
    expect(renderVideo).toHaveBeenCalledWith({
      id: "demo",
      project,
      options: { resolution: "1080p", fps: 30, formats: [], source: "audio" },
    });
    expect(el.querySelector("dialog, [role=alert]")).toBeNull();
    expect(button.textContent).toBe("Export");
    await act(async () => dispatch("export"));
    expect(resolution().value).toBe("4K");
    expect(remember).not.toHaveBeenCalled();
    await choose("Select all");
    expect(el.querySelectorAll("dialog input:checked")).toHaveLength(3);
    await choose("Clear all");
    const boxes = el.querySelectorAll<HTMLInputElement>("dialog input");
    await act(async () => boxes[1].click());
    await changeResolution("1440p");
    expect(el.querySelector("dialog")?.textContent).toContain("Make 1440p my default");
    await act(async () => el.querySelector<HTMLInputElement>("dialog input")!.click());
    await choose("Choose location…");
    expect(remember).not.toHaveBeenCalled();
    await settle();
    expect(renderVideo).toHaveBeenLastCalledWith({
      id: "demo",
      project,
      options: { resolution: "1440p", fps: 60, formats: ["vtt"], source: "audio" },
    });
    expect(button.disabled).toBe(true);
    expect(button.textContent).toBe("Exporting…");
    await act(async () => dispatch("export"));
    expect(renderVideo).toHaveBeenCalledTimes(2);
    await act(async () => finish(report));
    await settle();
    expect(remember).toHaveBeenCalledWith({ resolution: "1440p" });
    expect(button.textContent).toBe("Exported");
    expect(el.querySelector("dialog")).toBeNull();
    await act(async () => dispatch("export"));
    expect(resolution().value).toBe("1440p");
    await choose("Cancel");
    await act(async () => dispatch("settings"));
    expect(resolution().value).toBe("1440p");
    remember.mockReturnValueOnce("1080p");
    await changeResolution("1080p");
    await settle();
    expect(remember).toHaveBeenLastCalledWith({ resolution: "1080p" });
    await act(async () => dispatch("export"));
    expect(resolution().value).toBe("1080p");
    await choose("Cancel");
    await act(async () =>
      el.querySelector<HTMLButtonElement>('[aria-label="Export history"]')!.click(),
    );
    expect(el.querySelector("dialog")?.textContent).toContain("v001");
    await choose("Show in folder");
    expect(show).toHaveBeenLastCalledWith("show", { id: "demo", version: "v001" });
    await act(async () => onlineManager.setOnline(true));
    await settle();
    expect(renderVideo).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    client.clear();
    onlineManager.setOnline(wasOnline);
    el.remove();
    pause.mockRestore();
    vi.unstubAllGlobals();
  }
});

it("manages Ollama, ChatGPT and Copilot in Agent Settings without switching or sending until chosen", async () => {
  const { sample } = await import("./sample");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const local = ["test:local"];
  let catalog: Array<string> = [];
  let copilotModels: Array<string> = [];
  const profiles = new Set<string>();
  const copilotSetup = vi.fn<() => string>().mockReturnValue("waiting");
  const setup = vi.fn<() => string>().mockReturnValue("waiting");
  const signOut = vi.fn(async () => true);
  const connect = vi
    .fn<() => Promise<number | null>>()
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce(100)
    .mockResolvedValueOnce(200)
    .mockResolvedValue(300);
  let revision = "";
  const onTranscript = vi.fn((_receive: (message: unknown) => void) => () => {});
  type Input = {
    choice?: string;
    provider?: string;
    enabled?: boolean;
    event?: { revision: string };
  };
  const invoke = vi.fn(async (action: string, data?: Input) => {
    switch (action) {
      case "transcriptControl":
        revision = data?.event?.revision ?? "";
        return;
      case "mediaNameSharing":
        return false;
      case "setMediaNameSharing":
        return data?.enabled;
      case "settings":
        return preferences;
      case "chooseModel":
        return data?.choice;
      case "open":
        return { id: "saved", project: sample() };
      case "models":
        return local.slice();
      case "projectSettings":
        return { folder: "/demo", globalAssetsDirectory: "/library", domains: [], approved: true };
      case "subscriptionProfile":
        return profiles.has(data?.provider ?? "") ? "saved" : "none";
      case "copilotModels":
        return copilotModels;
      case "connectCopilot":
        return 400;
      case "copilotSetupStatus":
        return copilotSetup();
      case "signOutCopilot":
        profiles.delete("copilot");
        copilotModels = [];
        return true;
      case "chatgptModels":
        return catalog;
      case "chatgptSetupStatus":
        return setup();
      case "connectChatGPT":
        return connect();
      case "signOutChatGPT":
        if (await signOut()) {
          profiles.delete("chatgpt");
          return true;
        }
        return false;
      case "agentStatus":
        return "ready";
      case "ask":
        return { answer: "A demo", edits: [] };
      case "conversation":
      case "reports":
      case "skills":
        return [];
      default:
        return null;
    }
  });
  let dispatch: (action: string) => void = vi.fn();
  vi.stubGlobal("desktop", {
    invoke,
    onTranscript,
    listen: (fn: typeof dispatch) => {
      dispatch = fn;
      return () => {};
    },
  });
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  const button = (label: string) =>
    Array.from(el.querySelectorAll<HTMLButtonElement>("dialog button")).find(
      (item) => item.textContent?.trim() === label,
    )!;
  const click = (label: string) => act(async () => button(label).click());
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={createDesktopQueryClient()}>
          <Editor />
        </QueryClientProvider>,
      ),
    );
    await act(async () => dispatch("open"));
    await settle();
    const picker = el.querySelector<HTMLSelectElement>('[aria-label="Model provider"]')!;
    const sharing = () =>
      el.querySelector<HTMLButtonElement>('[aria-label="Sharing & send options"]')!;
    expect(sharing()).toBeNull();
    const choose = (value: string) =>
      act(async () => {
        picker.value = value;
        picker.dispatchEvent(new Event("change", { bubbles: true }));
      });
    const draft = el.querySelector<HTMLTextAreaElement>(".composer textarea")!;
    await act(async () => {
      draft.setRangeText("Summarize this");
      draft.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(picker.value).toBe("test:local");
    expect(picker.textContent).not.toContain("Add ChatGPT subscription");
    await choose("@models");
    await settle();
    expect(
      el
        .querySelector('dialog[aria-label="Agent Settings"] [role="tab"][aria-selected="true"]')
        ?.textContent?.trim(),
    ).toBe("Models");
    expect(button("Ollama").getAttribute("aria-selected")).toBe("true");
    expect(button("Connect to ChatGPT").closest("[hidden]")).not.toBeNull();
    expect(button("test:local").getAttribute("aria-pressed")).toBe("true");
    expect(button("Refresh Ollama models").disabled).toBe(false);
    local.push("added:4b");
    await click("Refresh Ollama models");
    await settle();
    expect(button("added:4b").getAttribute("aria-pressed")).toBe("false");
    expect(picker.textContent).toContain("Ollama · added:4b");
    await click("OpenAI");
    expect(button("test:local").closest("[hidden]")).not.toBeNull();
    expect(button("Connect to ChatGPT").closest("[hidden]")).toBeNull();
    expect(button("Connect to ChatGPT").disabled).toBe(false);
    expect(button("Refresh models")).toBeUndefined();
    expect(button("Sign out")).toBeUndefined();
    expect(el.querySelector("dialog")?.textContent).toContain("not signed in");
    expect(el.querySelector("dialog")?.textContent).not.toContain(
      "Use your plan without an API key",
    );
    expect(picker.value).toBe("test:local");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await click("Connect to ChatGPT");
    await advance(25);
    expect(el.querySelector("dialog")?.textContent).not.toContain("Finish sign-in");
    await click("Connect to ChatGPT");
    await advance(25);
    expect(invoke).toHaveBeenCalledWith("connectChatGPT", { id: "saved" });
    expect(el.querySelector("dialog")?.textContent).toContain("Finish sign-in");
    await click("Ollama");
    await click("OpenAI");
    expect(el.querySelector("dialog")?.textContent).toContain("Finish sign-in");
    expect(button("Connect to ChatGPT").disabled).toBe(true);
    expect(invoke).toHaveBeenCalledWith("chatgptSetupStatus", { id: "saved", since: 100 });
    setup.mockReturnValue("certificate");
    await advance(1500);
    await advance(25);
    expect(
      el.querySelector('dialog [aria-label="ChatGPT subscription"] [role=alert]')?.textContent,
    ).toContain("auth.openai.com");
    expect(el.querySelector("dialog")?.textContent).not.toContain("Finish sign-in");
    expect(picker.value).toBe("test:local");
    setup.mockReturnValue("waiting");
    await click("Connect to ChatGPT");
    await advance(25);
    expect(el.querySelector("dialog")?.textContent).toContain("Finish sign-in");
    expect(invoke).toHaveBeenCalledWith("chatgptSetupStatus", { id: "saved", since: 200 });
    profiles.add("chatgpt");
    catalog = ["gpt-5.5", "gpt-5.6"];
    setup.mockReturnValue("connected");
    await advance(1500);
    await advance(25);
    expect(picker.value).toBe("test:local");
    expect(picker.textContent).toContain("ChatGPT · gpt-5.5");
    expect(button("Check connection").disabled).toBe(false);
    expect(button("Connect to ChatGPT")).toBeUndefined();
    const checks = setup.mock.calls.length;
    await advance(4500);
    expect(setup).toHaveBeenCalledTimes(checks);
    // An earlier model list must not finish a new connection check.
    setup.mockReturnValue("waiting");
    await click("Check connection");
    await advance(25);
    expect(button("Check connection").disabled).toBe(true);
    await click("Stop waiting");
    await advance(25);
    expect(button("Check connection").disabled).toBe(false);
    expect(picker.value).toBe("test:local");
    signOut.mockRejectedValueOnce(Error("busy"));
    await click("Sign out");
    await advance(25);
    expect(
      el.querySelector('dialog [aria-label="ChatGPT subscription"] [role=alert]')?.textContent,
    ).toContain("finish signing out");
    expect(button("gpt-5.6")).toBeDefined();
    const signedInCatalog = catalog;
    catalog = [];
    await click("Sign out");
    await advance(25);
    expect(invoke).toHaveBeenCalledWith("signOutChatGPT", { id: "saved" });
    expect(el.querySelector("dialog")?.textContent).toContain("Signed out");
    expect(button("gpt-5.6")).toBeUndefined();
    expect(button("Refresh models")).toBeUndefined();
    profiles.add("chatgpt");
    catalog = signedInCatalog;
    setup.mockReturnValue("connected");
    await click("Connect to ChatGPT");
    await advance(25);
    await advance(25);
    vi.useRealTimers();
    await click("gpt-5.6");
    expect(el.querySelector("dialog")).toBeNull();
    expect(draft.value).toBe("Summarize this");
    await settle();
    expect(invoke).toHaveBeenCalledWith("chooseModel", { id: "saved", choice: "@chatgpt/gpt-5.6" });
    expect(picker.value).toBe("@chatgpt/gpt-5.6");
    expect(el.querySelector(".composer")?.textContent).toContain("ChatGPT (plan)");
    expect(el.querySelector(".composer input[type=checkbox]")).toBeNull();
    await act(async () => sharing().click());
    expect(el.querySelector("dialog")?.textContent).toContain("clip timings");
    const disclosure = () => el.querySelector("dialog")?.textContent;
    expect(disclosure()).toContain("Checking transcript access");
    expect(disclosure()).not.toContain("Transcript access is off");
    for (const chatgpt of [false, true]) {
      await act(async () => {
        onTranscript.mock.calls.at(-1)![0]({
          id: "saved",
          status: {
            revision,
            chatgpt,
            status: "complete",
            version: 1,
            paused: false,
            shared: false,
            local: true,
            done: 90,
            total: 90,
            sources: 1,
            ready: 1,
          },
        });
      });
      await settle();
      expect(disclosure()).toContain(
        chatgpt ? "Transcript access is on" : "Transcript access is off",
      );
    }
    const direct = () => el.querySelector<HTMLInputElement>('dialog input[type="checkbox"]')!;
    expect(direct().checked).toBe(true);
    const scope = () => el.querySelector<HTMLSelectElement>("dialog select")!;
    const setScope = async (value: string) => {
      await act(async () => {
        scope().value = value;
        scope().dispatchEvent(new Event("change", { bubbles: true }));
      });
      await settle();
    };
    expect(scope().value).toBe("off");
    await setScope("once");
    expect(el.querySelector('[aria-label="Media names to share"]')?.textContent).toContain(
      "Projects.mov",
    );
    expect(invoke.mock.calls.some(([action]) => action === "setMediaNameSharing")).toBe(false);
    await click("Done");
    expect(sharing().textContent).toContain("Media names included");
    expect(draft.value).toBe("Summarize this");
    await act(async () => el.querySelector<HTMLButtonElement>(".composer .context")!.click());
    expect(el.querySelector("dialog")).toBeNull();
    expect(JSON.parse(el.querySelector(".composer pre")!.textContent).question).toBe(
      "Summarize this",
    );
    expect(invoke.mock.calls.some(([action]) => action === "ask")).toBe(false);
    const send = () => el.querySelector<HTMLButtonElement>(".send")!;
    await act(async () => send().click());
    await settle();
    expect(invoke).toHaveBeenCalledWith(
      "ask",
      expect.objectContaining({
        provider: "chatgpt",
        model: "gpt-5.6",
        remote: true,
        names: sample().assets.map((asset) => asset.name),
        question: "Summarize this",
      }),
    );
    await act(async () => sharing().click());
    expect(scope().value).toBe("off");
    await setScope("project");
    expect(invoke).toHaveBeenCalledWith("setMediaNameSharing", { id: "saved", enabled: true });
    await act(async () => direct().click());
    await click("Done");
    const enter = () =>
      act(async () => {
        draft.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
    await act(async () => {
      draft.setRangeText("One more question");
      draft.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await enter();
    expect(el.querySelector("dialog")).toBeNull();
    expect(el.querySelector(".composer")?.textContent).toContain("Send once");
    expect(invoke.mock.calls.filter(([action]) => action === "ask")).toHaveLength(1);
    await act(async () => el.querySelector<HTMLButtonElement>(".composer button.soft")!.click());
    expect(draft.value).toBe("One more question");
    expect(el.querySelector(".composer")?.textContent).not.toContain("Send once");
    await enter();
    await act(async () => el.querySelector<HTMLButtonElement>(".composer button.primary")!.click());
    await settle();
    expect(invoke.mock.calls.filter(([action]) => action === "ask")).toHaveLength(2);
    await act(async () => sharing().click());
    expect(direct().checked).toBe(false);
    expect(scope().value).toBe("project");
    await setScope("off");
    expect(invoke).toHaveBeenCalledWith("setMediaNameSharing", { id: "saved", enabled: false });
    await click("Done");
    catalog = [];
    await act(async () => picker.focus());
    await settle();
    await act(async () => {
      draft.setRangeText("Again");
      draft.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(picker.value).toBe("@chatgpt/gpt-5.6");
    expect(send().disabled).toBe(true);
    await act(async () =>
      el.querySelector<HTMLButtonElement>('.agent [aria-label="Agent settings"]')!.click(),
    );
    await settle();
    expect(button("Models").getAttribute("aria-selected")).toBe("true");
    expect(button("OpenAI").getAttribute("aria-selected")).toBe("true");
    await click("Ollama");
    await click("added:4b");
    await settle();
    expect(el.querySelector("dialog")).toBeNull();
    expect(invoke).toHaveBeenCalledWith("chooseModel", { id: "saved", choice: "added:4b" });
    expect(picker.value).toBe("added:4b");
    expect(draft.value).toBe("Again");
    expect(send().disabled).toBe(false);

    // The same model ID can exist on both plans. A connection never selects it.
    catalog = ["gpt-5.6"];
    await choose("@models");
    await settle();
    await click("GitHub Copilot");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await click("Connect to GitHub Copilot");
    await advance(25);
    expect(invoke).toHaveBeenCalledWith("copilotSetupStatus", { id: "saved", since: 400 });
    expect(el.querySelector("dialog")?.textContent).toContain("one-time code");
    await click("OpenAI");
    profiles.add("copilot");
    copilotModels = ["gpt-5.6", "claude-sonnet-5"];
    copilotSetup.mockReturnValue("connected");
    await advance(1500);
    await advance(25);
    vi.useRealTimers();
    await click("GitHub Copilot");
    expect(picker.value).toBe("added:4b");
    expect(picker.textContent).toContain("GitHub Copilot · gpt-5.6");
    expect(picker.textContent).toContain("ChatGPT · gpt-5.6");
    const copilotButton = (label: string) =>
      Array.from(
        el.querySelectorAll<HTMLButtonElement>(
          'dialog [aria-label="GitHub Copilot subscription"] button',
        ),
      ).find((item) => item.textContent?.trim() === label)!;
    await act(async () => copilotButton("gpt-5.6").click());
    await settle();
    expect(picker.value).toBe("@copilot/gpt-5.6");
    expect(draft.value).toBe("Again");
    expect(sharing().textContent).toContain("GitHub Copilot (plan)");
    expect(sharing().textContent).not.toContain("Transcript allowed");
    await enter();
    await act(async () => el.querySelector<HTMLButtonElement>(".composer button.primary")!.click());
    await settle();
    expect(invoke).toHaveBeenCalledWith(
      "ask",
      expect.objectContaining({
        provider: "copilot",
        model: "gpt-5.6",
        remote: true,
        question: "Again",
      }),
    );
    await choose("@models");
    await settle();
    expect(button("GitHub Copilot").getAttribute("aria-selected")).toBe("true");
    await act(async () => copilotButton("Sign out").click());
    await settle();
    expect(invoke).toHaveBeenCalledWith("signOutCopilot", { id: "saved" });
    expect(picker.value).toBe("@copilot/gpt-5.6");
    expect(picker.textContent).toContain("GitHub Copilot · gpt-5.6 (unavailable)");
    expect(picker.textContent).toContain("ChatGPT · gpt-5.6");
    expect(el.querySelector(".composer")?.textContent).toContain("GitHub Copilot unavailable");
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    localStorage.removeItem("clawcut.sendWithoutAsking");
    el.remove();
    pause.mockRestore();
    vi.unstubAllGlobals();
  }
});

it("opens the project's render limits from a failed request and preserves the draft for retry", async () => {
  const { sample } = await import("./sample");
  const project = sample();
  const message = "The render hit its memory limit.";
  const ask = vi
    .fn<() => Promise<RenderLimitFailure>>()
    .mockResolvedValueOnce({ renderLimit: "memory", message })
    .mockResolvedValueOnce({
      renderLimit: "file",
      limitMiB: 64,
      nextFileMiB: 128,
      message: "Up to 64 MiB per file",
    })
    .mockRejectedValueOnce(Error(message));
  const invoke = vi.fn(async (action: string) => {
    switch (action) {
      case "bootstrap":
        return { id: "demo", project };
      case "agentStatus":
        return "ready";
      case "models":
        return ["test:local"];
      case "settings":
        return preferences;
      case "changed":
        return false;
      case "ask":
        return ask();
      case "projectSettings":
        return { folder: "/demo", globalAssetsDirectory: "/library", domains: [], approved: true };
      case "renderLimits":
        return { limits: { fileMiB: 64, memoryMiB: 2048 }, maxMemoryMiB: 8192 };
      default:
        return [];
    }
  });
  const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  let dispatch!: (action: string) => void;
  vi.stubGlobal("desktop", {
    invoke,
    listen: (fn: typeof dispatch) => {
      dispatch = fn;
    },
  });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  const click = (selector: string) =>
    act(async () => el.querySelector<HTMLButtonElement>(selector)!.click());
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={createDesktopQueryClient()}>
          <Editor />
        </QueryClientProvider>,
      ),
    );
    await settle();
    const draft = el.querySelector<HTMLTextAreaElement>(".composer textarea")!;
    const prompt = "Create a video about the ocean";
    await act(async () => {
      draft.setRangeText(prompt);
      draft.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(".composer .send");
    await settle();
    expect(el.querySelector(".agent [role=alert]")?.textContent).toBe(message);
    expect(el.querySelector(".agent .error button")?.textContent).toContain("Adjust render limits");
    expect(el.querySelector(".agent .error")?.textContent).toContain(
      "send it again for a new render",
    );
    await click(".agent .error button");
    await settle();
    const modal = el.querySelector('dialog[aria-label="Project Settings"]')!;
    expect(modal.querySelector("#render-memory")).toBeTruthy();
    expect(document.activeElement).toBe(
      modal.querySelector('.render-limits button[aria-expanded="true"]'),
    );
    expect(invoke).toHaveBeenCalledWith("renderLimits", { id: "demo" });
    expect(invoke).not.toHaveBeenCalledWith("setRenderLimits", expect.anything());
    const confirm = vi.fn().mockReturnValue(false);
    vi.stubGlobal("confirm", confirm);
    await click('.render-limits button[aria-pressed="false"]');
    expect(modal.textContent).toContain("Unsaved changes");
    await act(async () => dispatch("projectSettings"));
    expect(confirm).not.toHaveBeenCalled();
    for (const action of ["open", "new", "reload"]) {
      confirm.mockReturnValueOnce(false);
      await act(async () => dispatch(action));
      expect(invoke.mock.calls.some(([name]) => name === action)).toBe(false);
      expect(el.querySelector("#render-file")).toHaveProperty("value", "128");
    }
    expect(confirm).toHaveBeenCalledTimes(3);
    confirm.mockClear();
    const escape = () =>
      act(async () => {
        modal.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        );
      });
    await escape();
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("Discard unsaved render limits"));
    expect(el.querySelector("#render-file")).toHaveProperty("value", "128");
    await click('dialog [aria-label="Close"]');
    expect(confirm).toHaveBeenCalledTimes(2);
    confirm.mockReturnValueOnce(true);
    expect(el.querySelector("#render-file")).toHaveProperty("value", "128");
    await escape();
    expect(el.querySelector('dialog[aria-label="Project Settings"]')).toBeNull();
    expect(invoke).not.toHaveBeenCalledWith("setRenderLimits", expect.anything());
    expect(draft.value).toBe(prompt);
    expect(ask).toHaveBeenCalledOnce();
    await click(".composer .send");
    await settle();
    expect(el.querySelector(".agent .error")?.textContent).toContain(
      "Increase to 128 MiB and retry",
    );
    expect(el.querySelector(".agent .error")?.textContent).toContain("Custom limits");
    // Stepping away invalidates the offer even with Timeline context closed.
    await act(async () => dispatch("forward"));
    expect(el.querySelector(".agent .error .primary")).toBeNull();
    expect(ask).toHaveBeenCalledTimes(2);
    await act(async () => dispatch("back"));
    await settle();
    await click(".agent .error .primary");
    await settle();
    expect(invoke).toHaveBeenCalledWith(
      "ask",
      expect.objectContaining({ question: prompt, increase: { fromMiB: 64, toMiB: 128 } }),
    );
    expect(el.querySelector(".agent [role=alert]")?.textContent).toBe(message);
    expect(el.querySelector(".agent .error button")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    el.remove();
    pause.mockRestore();
    vi.unstubAllGlobals();
  }
});

it("shows agent proposals for review and makes applied edits undoable", async () => {
  const { sample } = await import("./sample");
  const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const outcomes = vi.fn<(data: object) => void>();
  const invoke = vi.fn(async (action: string, data: object) => {
    switch (action) {
      case "open":
        return { id: "folder", project: sample() };
      case "reload":
        return sample();
      case "models":
        return ["offline:1b", "other:2b"];
      case "projectSettings":
        return { folder: "/demo", globalAssetsDirectory: "/library", domains: [], approved: true };
      case "reports":
      case "skills":
        return [];
      case "conversation":
        return [
          {
            chatId: "f82f1b51-639e-4beb-a7f8-dcc2f0dc652c",
            question: "Different chat",
            answer: "Other answer",
            model: "test",
          },
          { chatId: "legacy", question: "Recent question", answer: "Recent answer", model: "test" },
        ];
      case "changed":
        return false;
      case "reviewOutcome":
        return outcomes(data);
      case "ask":
        return {
          answer: "Remove one second",
          edits: [{ op: "trim", id: "c0", offset: 30, frames: 330 }],
        };
      default:
        return null;
    }
  });
  let dispatch!: (action: string) => void;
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
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={createDesktopQueryClient()}>
          <Desktop />
        </QueryClientProvider>,
      ),
    );
    await act(async () => dispatch("open"));
    await settle();
    expect(el.textContent).toContain("offline:1b");
    const turn = el.querySelector(".conversation .message")!;
    expect(
      Array.from(turn.querySelectorAll(".speaker strong"), (node) => node.textContent),
    ).toEqual(["You", "Agent"]);
    expect(turn.querySelector(".speaker span")?.textContent).toBe("test");
    expect(turn.querySelector("details")).toBeNull();
    expect(el.querySelector(".suggest")).toBeNull();
    expect(el.querySelector('[aria-label="Prompts"]')).toBeTruthy();
    const gear = el.querySelector<HTMLButtonElement>(
      '.agent .panel-title [aria-label="Agent settings"]',
    )!;
    expect(gear.title).toBe("Agent settings");
    await act(async () => gear.click());
    await settle();
    expect(el.querySelector("dialog .project-settings")).toBeTruthy();
    const agentSettings = el.querySelector('dialog[aria-label="Agent Settings"]')!;
    expect(agentSettings.querySelector("h3")?.textContent).not.toBe("Agent");
    expect(agentSettings.querySelector("input[readonly]")).toBeNull();
    const tabs = agentSettings.querySelectorAll<HTMLButtonElement>(
      '[aria-label="Agent settings"] [role="tab"]',
    );
    expect(Array.from(tabs, (tab) => tab.textContent?.trim())).toEqual([
      "Models",
      "Network",
      "Skills",
      "File access",
    ]);
    expect(tabs[0].getAttribute("aria-selected")).toBe("true");
    await act(async () => tabs[3].click());
    expect(tabs[3].getAttribute("aria-selected")).toBe("true");
    const access = document.getElementById(tabs[3].getAttribute("aria-controls")!)!;
    expect(access.hidden).toBe(false);
    expect(
      Array.from(
        access.querySelectorAll<HTMLTextAreaElement>("textarea[readonly]"),
        (field) => field.value,
      ),
    ).toEqual(["/demo", "/library"]);
    expect(access.querySelector("button")).toBeNull();
    expect(agentSettings.textContent).not.toContain("Show folders");
    await act(async () => el.querySelector<HTMLButtonElement>("dialog .btn")!.click());
    await act(async () => dispatch("projectSettings"));
    await settle();
    const projectSettings = el.querySelector('dialog[aria-label="Project Settings"]')!;
    expect(projectSettings.querySelector<HTMLInputElement>("input[readonly]")?.value).toBe("/demo");
    expect(
      projectSettings.querySelector(".render-limits button")?.getAttribute("aria-expanded"),
    ).toBe("false");
    expect(
      projectSettings.querySelector('[role="tab"][aria-selected="true"]')?.textContent?.trim(),
    ).toBe("Network");
    await act(async () => el.querySelector<HTMLButtonElement>("dialog .btn")!.click());
    expect(el.textContent).not.toContain("Single request");
    expect(el.querySelector(".composer [type=radio]")).toBeNull();
    const inspect = () =>
      act(async () => el.querySelector<HTMLButtonElement>(".composer .context")!.click());
    const close = () =>
      act(async () => el.querySelector<HTMLButtonElement>("dialog .btn")!.click());
    await inspect();
    expect(el.querySelector("dialog")?.textContent).toContain("Recent question");
    expect(el.querySelector("dialog")?.textContent).not.toContain("Different chat");
    await close();
    await act(async () =>
      el.querySelector<HTMLButtonElement>(".chat-picker button:last-child")!.click(),
    );
    await inspect();
    expect(el.querySelector("dialog")?.textContent).toContain("This chat has no previous messages");
    expect(el.querySelector("dialog")?.textContent).not.toContain("Recent question");
    await close();
    await act(async () => {
      el.querySelector<HTMLButtonElement>(".suggest")!.click();
    });
    await act(async () => {
      el.querySelector<HTMLButtonElement>(".send")!.click();
    });
    await settle();
    expect(el.querySelector(".timer")?.textContent).toContain("00:00:36:00");
    expect(el.textContent).toContain("Apply edits");
    await act(async () => {
      el.querySelector<HTMLButtonElement>(".proposal .primary")!.click();
    });
    expect(el.querySelector(".timer")?.textContent).toContain("00:00:35:00");
    expect(outcomes).toHaveBeenCalledExactlyOnceWith({
      id: "folder",
      request: expect.any(String),
      outcome: "applied",
    });
    const applied = outcomes.mock.calls[0][0];
    await act(async () => dispatch("undo"));
    expect(outcomes).toHaveBeenLastCalledWith({ ...applied, outcome: "undone" });
    await act(async () => dispatch("redo"));
    expect(outcomes).toHaveBeenLastCalledWith(applied);
    await act(async () => dispatch("undo"));
    expect(el.querySelector(".timer")?.textContent).toContain("00:00:36:00");
    await act(async () => el.querySelector<HTMLButtonElement>(".ruler .pin")!.click());
    await act(async () => {
      const text = el.querySelector<HTMLTextAreaElement>("article textarea")!;
      text.setRangeText("Temporary draft");
      text.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => dispatch("reload"));
    await settle();
    expect(el.querySelector(".pin[aria-current]")).toBeNull();
    await act(async () => el.querySelector<HTMLButtonElement>(".ruler .pin")!.click());
    expect(el.querySelector<HTMLTextAreaElement>("article textarea")?.value).toBe(
      sample().notes[0].text,
    );
  } finally {
    await act(async () => root.unmount());
    el.remove();
    pause.mockRestore();
    vi.unstubAllGlobals();
  }
});

it("shares inline note selection with timeline flags and saves text and status in one edit", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={createDesktopQueryClient()}>
          <Editor />
        </QueryClientProvider>,
      ),
    );
    const library = el.querySelector<HTMLButtonElement>('[aria-label="Collapse Project panel"]')!;
    await act(async () => library.click());
    const flags = el.querySelectorAll<HTMLButtonElement>(".ruler .pin");
    await act(async () => flags[1].click());
    expect(el.querySelector(".library .tabs [aria-expanded=true]")).toBeTruthy();
    expect(el.querySelector(".tc")?.textContent).toBe("00:00:23:15");
    expect(el.querySelector("dialog")).toBeNull();
    const cards = el.querySelectorAll("article");
    const active = () => el.querySelector('article[aria-current="true"]');
    const flag = () => el.querySelector('.pin[aria-current="true"]');
    expect(active()).toBe(cards[1]);
    expect(flag()).toBe(flags[1]);
    for (const value of ["addressed", "accepted"]) {
      const status = cards[1].querySelector("select")!;
      await act(async () => {
        status.value = value;
        status.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await act(async () => cards[1].querySelector<HTMLButtonElement>('[type="submit"]')!.click());
      expect(cards[1].querySelector("select")?.value).toBe(value);
      expect(el.querySelector('dialog[aria-label="Note reopened"]')).toBeNull();
      await act(async () => el.querySelector<HTMLButtonElement>('[aria-label^="Undo"]')!.click());
      expect(cards[1].querySelector("select")?.value).toBe("open");
      await act(async () => flags[1].click());
    }
    const text = cards[1].querySelector("textarea")!;
    expect(document.activeElement).toBe(text);
    expect(text.value).toBe("Check the narration timing here.");
    await act(async () => {
      text.setRangeText("Aligned with narration.", 0, text.value.length);
      text.dispatchEvent(new Event("input", { bubbles: true }));
      const status = cards[1].querySelector("select")!;
      status.value = "addressed";
      status.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const tabs = el.querySelectorAll<HTMLButtonElement>(".tabs button");
    await act(async () => tabs[0].click());
    expect(flag()).toBe(flags[1]);
    await act(async () => tabs[2].click());
    expect(cards[1].querySelector("textarea")?.value).toBe("Aligned with narration.");
    await act(async () => cards[0].querySelector("button")!.click());
    expect(el.querySelector(".tc")?.textContent).toBe("00:00:08:00");
    expect(active()).toBe(cards[0]);
    expect(flag()).toBe(flags[0]);
    expect(document.activeElement).toBe(cards[0].querySelector("textarea"));
    expect(flags[1].getAttribute("aria-label")).toBe("Check the narration timing here.");
    await act(async () => flags[1].click());
    expect(cards[1].querySelector("textarea")?.value).toBe("Aligned with narration.");
    await act(async () => cards[1].querySelector<HTMLButtonElement>('[type="submit"]')!.click());
    expect(el.querySelector('dialog[aria-label="Note reopened"]')?.textContent).toContain(
      "Don’t show this again",
    );
    const checkbox = el.querySelector<HTMLInputElement>('dialog input[type="checkbox"]')!;
    await act(async () => checkbox.click());
    expect(checkbox.checked).toBe(true);
    await act(async () => {
      checkbox.click();
      el.querySelector<HTMLButtonElement>("dialog button.primary")!.click();
    });
    expect(el.querySelector("article textarea")).toBeNull();
    expect(flag()).toBe(flags[1]);
    expect(active()).toBe(cards[1]);
    expect(flags[0].getAttribute("aria-label")).toContain("Hold on the revenue");
    expect(flags[1].getAttribute("aria-label")).toBe("Aligned with narration.");
    expect(cards[1].querySelector("select")?.value).toBe("open");
    expect(el.querySelector('dialog[aria-label="Note reopened"]')).toBeNull();
    await act(async () => el.querySelector<HTMLButtonElement>('[aria-label^="Undo"]')!.click());
    expect(flags[1].getAttribute("aria-label")).toBe("Check the narration timing here.");
    expect(cards[1].querySelector("select")?.value).toBe("open");
    await act(async () => cards[1].querySelector("button")!.click());
    await act(async () => {
      const input = cards[1].querySelector("textarea")!;
      input.setRangeText("Discard me");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(cards[1].textContent).not.toContain("Discard me");
    expect(cards[1].querySelector("textarea")).toBeNull();
    await act(async () => cards[1].querySelector("button")!.click());
    const input = cards[1].querySelector("textarea")!;
    await act(async () => {
      input.setRangeText("Updated here.", 0, input.value.length);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(flags[1].getAttribute("aria-label")).toBe("Updated here.");
    expect(el.querySelector('dialog[aria-label="Note reopened"]')).toBeTruthy();
    await act(async () => el.querySelector<HTMLButtonElement>("dialog button.primary")!.click());
    await act(async () =>
      cards[1].querySelector<HTMLButtonElement>('[aria-label="Remove note"]')!.click(),
    );
    expect(flag()).toBeNull();
    expect(active()).toBeNull();
  } finally {
    await act(async () => root.unmount());
    el.remove();
    vi.unstubAllGlobals();
  }
});

const items = () => Array.from(document.querySelectorAll<HTMLElement>("[role=menuitem]"));

it("targets the clicked clip and frame, and opens the keyboard menu at the playhead", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={createDesktopQueryClient()}>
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
    expect(document.querySelector("[role=menu]")?.textContent).toContain("Clip settings");
    expect(document.querySelector("[role=menu]")?.textContent).not.toContain("Edit card");
    await act(async () =>
      items()
        .find((i) => i.textContent?.includes("Add note"))!
        .click(),
    );
    expect(el.querySelector("dialog")?.textContent).toContain("frame 450");
    el.querySelector<HTMLTextAreaElement>("dialog textarea")!.value = "New flag";
    await act(async () => el.querySelector<HTMLButtonElement>("dialog .primary")!.click());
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

it("recovers an inline approval, resets the scope on redirects and binds choices to each prompt", async () => {
  const { sample } = await import("./sample");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const prompts = ["images", "archive", "assets", "documents", "encoded"].map((host, index) => ({
    token: crypto.randomUUID(),
    url: "https://" + host + ".example.org/demo/" + (index === 4 ? "%28file%29" : "file?version=1"),
    ...(index === 4 ? { sessionHostOnly: true } : { pathPrefix: "/demo" }),
    method: index === 0 ? "HEAD" : "GET",
  }));
  let step = 0;
  const invoke = vi.fn(async (action: string) => {
    switch (action) {
      case "open":
        return { id: "demo", project: sample() };
      case "settings":
        return preferences;
      case "agentStatus":
        return prompts[step]
          ? { request: "pending", label: "Read", network: prompts[step] }
          : "ready";
      case "decideNetworkGrant":
        step++;
        return;
      case "conversation":
      case "reports":
      case "skills":
      case "models":
        return [];
      default:
        return null;
    }
  });
  let dispatch: (action: string) => void = vi.fn();
  vi.stubGlobal("desktop", {
    invoke,
    listen: (fn: typeof dispatch) => {
      dispatch = fn;
      return () => {};
    },
  });
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  const client = createDesktopQueryClient();
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <Editor />
        </QueryClientProvider>,
      ),
    );
    await act(async () => dispatch("open"));
    await settle();
    const panel = () => el.querySelector('[aria-label="Network permission"]');
    expect(panel()?.textContent).toContain("HEAD");
    expect(panel()?.textContent).toContain("Clawcut sends this exact query");
    expect(panel()?.textContent).toContain("/demo/file");
    expect(panel()?.querySelector("button.primary")?.textContent).toBe("Allow this URL once");
    for (const [label, choice, wholeHost] of [
      ["Allow this URL once", "once", false],
      ["Allow for this session", "session", true],
      ["Always allow for this project", "project", false],
      ["Deny", "deny", false],
    ] as const) {
      const { token, url } = prompts[step];
      expect(panel()?.textContent).toContain(url);
      const checkbox = panel()!.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
      expect(checkbox.checked).toBe(false);
      if (wholeHost) {
        await act(async () => checkbox.click());
        expect(panel()?.textContent).toContain("All paths on archive.example.org");
      }
      const button = Array.from(panel()!.querySelectorAll("button")).find(
        (b) => b.textContent === label,
      )!;
      await act(async () => button.click());
      expect(invoke).toHaveBeenCalledWith("decideNetworkGrant", {
        id: "demo",
        token,
        choice,
        wholeHost,
      });
    }
    const buttons = Array.from(panel()!.querySelectorAll("button"));
    expect(buttons.map((button) => button.textContent)).toEqual([
      "Deny",
      "Allow all paths for this session",
    ]);
    expect(panel()?.textContent).toContain("every path on encoded.example.org");
    await act(async () => buttons[1].click());
    expect(invoke).toHaveBeenCalledWith("decideNetworkGrant", {
      id: "demo",
      token: prompts[4].token,
      choice: "session",
      wholeHost: true,
    });
    expect(panel()).toBeNull();
  } finally {
    await act(async () => root.unmount());
    client.clear();
    pause.mockRestore();
    el.remove();
    vi.unstubAllGlobals();
  }
});

it("restores the chosen model, recovers a busy request and reviews an asset from the picker or drop", async () => {
  const { sample } = await import("./sample");
  const project = sample();
  project.assets.push({
    ...project.assets[0],
    name: "Headshot.JPEG",
    id: "still",
    path: "media/still.jpeg",
    frames: 150,
    kind: "image",
  });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  let active = true;
  let finishStop!: () => void;
  const interrupted = new Promise<{ cancelled: true }>((resolve) => {
    finishStop = () => resolve({ cancelled: true });
  });
  let nextRequest = 0;
  const invoke = vi.fn(async (action: string) => {
    switch (action) {
      case "open":
        return { id: "saved", project };
      case "settings":
        return { ...preferences, modelChoice: "@chatgpt/gpt-5.5" };
      case "models":
        return ["test:local"];
      case "chatgptModels":
        return ["gpt-5.5"];
      case "agentStatus":
        return active ? { request: "pending", label: "Ollama · test:local" } : "ready";
      case "cancelAsk":
        active = false;
        return true;
      case "skills":
      case "reports":
      case "conversation":
        return [];
      case "ask":
        if (++nextRequest === 1) {
          return interrupted;
        }
        return {
          answer: "New intro",
          edits: [{ op: "insert", asset: "still", id: "new-clip", frames: 60, position: "start" }],
        };
      default:
        return null;
    }
  });
  let dispatch: (action: string) => void = vi.fn();
  vi.stubGlobal("desktop", {
    invoke,
    listen: (fn: typeof dispatch) => {
      dispatch = fn;
      return () => {};
    },
  });
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  const click = (selector: string) =>
    act(async () => el.querySelector<HTMLButtonElement>(selector)!.click());
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={createDesktopQueryClient()}>
          <Editor />
        </QueryClientProvider>,
      ),
    );
    await act(async () => dispatch("open"));
    await settle();
    const picker = el.querySelector<HTMLSelectElement>('[aria-label="Model provider"]')!;
    expect(picker.value).toBe("@chatgpt/gpt-5.5");
    expect(el.textContent).toContain("Ollama · test:local is working");
    const draft = el.querySelector<HTMLTextAreaElement>(".composer textarea")!;
    await act(async () => {
      draft.setRangeText("Add this at the beginning for 2 seconds");
      draft.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(el.querySelector(".composer .send")).toBeNull();
    await click('.composer [aria-label="Stop request"]');
    await settle();
    expect(invoke).toHaveBeenCalledWith("cancelAsk", { id: "saved", request: "pending" });
    expect(el.querySelector<HTMLButtonElement>(".send")!.disabled).toBe(false);
    // Only an existing project asset is a reference. File bytes in the
    // clipboard or an OS drop must never become an Agent attachment.
    const file = new File(["bytes"], "outside.png", { type: "image/png" });
    for (const type of ["paste", "drop"]) {
      const transfer = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(transfer, type === "paste" ? "clipboardData" : "dataTransfer", {
        value: { types: ["Files"], files: [file], getData: () => "" },
      });
      await act(async () => {
        draft.dispatchEvent(transfer);
      });
      expect(el.querySelector('[aria-label="Remove asset reference"]')).toBeNull();
      expect(nextRequest).toBe(0);
    }
    const drop = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(drop, "dataTransfer", {
      value: { types: ["asset"], getData: () => "still" },
    });
    await act(async () => {
      draft.dispatchEvent(drop);
    });
    const composer = el.querySelector(".composer")!;
    expect(composer.textContent).toContain("Headshot.JPEG");
    await click('[aria-label="Remove asset reference"]');
    expect(composer.textContent).not.toContain("Headshot.JPEG");
    const add = Array.from(composer.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Add asset"),
    )!;
    await act(async () => add.click());
    await settle();
    const item = document.querySelector<HTMLElement>('[role="menuitem"]')!;
    expect(item.textContent).toContain("Headshot.JPEG");
    await act(async () => item.click());
    await settle();
    expect(composer.textContent).toContain("Headshot.JPEG");
    await click(".composer .context");
    const prompt = composer.querySelector("pre")!.textContent;
    expect(prompt).not.toContain("Headshot.JPEG");
    expect(JSON.parse(prompt).reference.id).toBe("still");
    await click(".send");
    await settle();
    expect(composer.querySelector('[aria-label="Stop request"]')).toBeTruthy();
    await act(async () => {
      draft.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
    await settle();
    expect(
      composer.querySelector<HTMLButtonElement>('[aria-label="Stopping request"]')?.disabled,
    ).toBe(true);
    expect(invoke.mock.calls.filter(([action]) => action === "cancelAsk")).toHaveLength(2);
    await act(async () => finishStop());
    await settle();
    expect(draft.value).toBe("Add this at the beginning for 2 seconds");
    expect(document.activeElement).toBe(draft);
    expect(composer.textContent).toContain("Headshot.JPEG");
    expect(el.querySelector(".agent [role=alert],.proposal")).toBeNull();
    await click(".send");
    await settle();
    expect(invoke).toHaveBeenCalledWith(
      "ask",
      expect.objectContaining({ referenceId: "still", provider: "chatgpt", model: "gpt-5.5" }),
    );
    expect(el.querySelector(".proposal")?.textContent).toContain("Preview insertion");
    expect(composer.textContent).not.toContain("Headshot.JPEG");
    await click('[data-clip="c0"]');
    await click(".proposal .soft");
    expect(el.querySelector(".proposal")?.textContent).toContain("Show original");
    await click('[aria-label="Select Projects.mov"]');
    await click(".asset-action");
    expect(el.querySelector(".error")?.textContent).toContain("Show the original");
    expect(el.querySelector(".clip.selected")?.getAttribute("data-clip")).toBe("c0");
    await click(".proposal .primary");
    expect(el.querySelectorAll(".clip")).toHaveLength(7);
    await act(async () => dispatch("undo"));
    expect(el.querySelectorAll(".clip")).toHaveLength(6);
  } finally {
    await act(async () => root.unmount());
    el.remove();
    pause.mockRestore();
    vi.unstubAllGlobals();
  }
});

it.each(["current", "stopped", "edited"])("guards speech seeks (%s)", async (state) => {
  const pending = Promise.withResolvers<void>();
  const { sample } = await import("./sample");
  const project = sample();
  const invoke = vi.fn(async (action: string) => {
    switch (action) {
      case "bootstrap":
        return { id: "demo", project };
      case "settings":
        return preferences;
      case "agentStatus":
        return "unavailable";
      case "changed":
        return false;
      case "ask":
        await pending.promise;
        return {
          answer: "Found at 00:00:02:15.",
          edits: [],
          speechFrame: 75,
        };
      default:
        return [];
    }
  });
  const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("desktop", { invoke, listen: vi.fn() });
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={createDesktopQueryClient()}>
          <Editor />
        </QueryClientProvider>,
      ),
    );
    await settle();
    const input = el.querySelector<HTMLTextAreaElement>(".composer textarea")!;
    await act(async () => {
      input.setRangeText("Transcript: shipping day");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(el.querySelector(".composer")?.textContent).toContain("Jump to the first spoken");
    await act(async () => el.querySelector<HTMLButtonElement>(".composer .send")!.click());
    await settle();
    if (state === "stopped") {
      await act(async () =>
        el.querySelector<HTMLButtonElement>('[aria-label="Stop request"]')!.click(),
      );
    } else if (state === "edited") {
      await act(async () =>
        el.querySelector<HTMLButtonElement>('[aria-label="Select Projects.mov"]')!.click(),
      );
      await act(async () => el.querySelector<HTMLButtonElement>(".asset-action")!.click());
      expect(el.querySelectorAll(".clip")).toHaveLength(project.clips.length + 1);
    }
    const before = el.querySelector(".tc")?.textContent;
    await act(async () => pending.resolve());
    await settle();
    expect(el.querySelector(".proposal")).toBeNull();
    expect(el.querySelector(".tc")?.textContent).toBe(state === "current" ? "00:00:02:15" : before);
    if (state === "edited") {
      expect(el.textContent).toContain("The timeline changed. Search again.");
    }
  } finally {
    await act(async () => root.unmount());
    el.remove();
    pause.mockRestore();
    vi.unstubAllGlobals();
  }
});

it("copies a global asset only after agent review and supports undo", async () => {
  const { sample } = await import("./sample");
  const project = sample();
  const globalAsset = { id: crypto.randomUUID(), name: "Intro sting", kind: "video", frames: 60 };
  const local = { ...project.assets[0], ...globalAsset, id: "local", path: "media/local.mov" };
  const invoke = vi.fn(async (action: string) => {
    switch (action) {
      case "bootstrap":
        return { id: "demo", project };
      case "models":
        return ["test:local"];
      case "agentStatus":
        return "ready";
      case "settings":
        return preferences;
      case "changed":
        return false;
      case "ask":
        return { answer: "Review it", edits: [], globalAsset };
      case "importGlobalAsset":
        return local;
      default:
        return [];
    }
  });
  const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("desktop", { invoke, listen: vi.fn() });
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  const click = (selector: string) =>
    act(async () => el.querySelector<HTMLButtonElement>(selector)!.click());
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={createDesktopQueryClient()}>
          <Editor />
        </QueryClientProvider>,
      ),
    );
    await settle();
    const input = el.querySelector<HTMLTextAreaElement>(".composer textarea")!;
    await act(async () => {
      input.setRangeText("Import my intro from Global assets");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(".composer .send");
    await settle();
    expect(el.querySelector(".proposal")?.textContent).toContain("Intro sting");
    expect(invoke).not.toHaveBeenCalledWith("importGlobalAsset", expect.anything());
    await click(".proposal .primary");
    await settle();
    expect(invoke).toHaveBeenCalledWith("importGlobalAsset", {
      id: "demo",
      assetId: globalAsset.id,
    });
    expect(el.querySelectorAll(".asset")).toHaveLength(7);
    expect(el.querySelectorAll(".clip")).toHaveLength(6);
    await click('[aria-label^="Undo"]');
    expect(el.querySelectorAll(".asset")).toHaveLength(6);
  } finally {
    await act(async () => root.unmount());
    el.remove();
    pause.mockRestore();
    vi.unstubAllGlobals();
  }
});

it("previews an animation and undoes adding the video without altering its source clip", async () => {
  const { sample } = await import("./sample");
  const project = sample();
  const image = {
    ...project.assets[0],
    kind: "image" as const,
    path: "media/a0.png",
    name: "Photo.png",
  };
  project.assets[0] = image;
  const derived = {
    ...image,
    kind: "video" as const,
    id: "newvideo",
    name: "Animation.mp4",
    path: "media/newvideo.mp4",
    frames: 150,
  };
  const animation = {
    source: image.id,
    token: crypto.randomUUID(),
    frames: 150,
    audio: false,
    width: 1280,
    height: 720,
    renderer: "Pillow",
    codec: "libx264",
  };
  const invoke = vi.fn(async (action: string) => {
    switch (action) {
      case "bootstrap":
        return { id: "demo", project };
      case "agentStatus":
        return "ready";
      case "models":
        return ["test:local"];
      case "conversation":
      case "reports":
      case "skills":
      case "chatgptModels":
        return [];
      case "ask":
        return { answer: "Preview", edits: [], animation };
      case "addAnimation":
        return derived;
      case "settings":
        return preferences;
      default:
        return null;
    }
  });
  const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("desktop", { invoke, listen: () => () => {} });
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  const click = (query: string) =>
    act(async () => el.querySelector<HTMLButtonElement>(query)!.click());
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={createDesktopQueryClient()}>
          <Editor />
        </QueryClientProvider>,
      ),
    );
    await settle();
    await click('[data-clip="c0"]');
    const draft = el.querySelector<HTMLTextAreaElement>(".composer textarea")!;
    await act(async () => {
      draft.setRangeText("Animate this image");
      draft.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(el.textContent).toContain("run a Python script offline");
    await click(".composer .send");
    await settle();
    expect(el.querySelector(".proposal video")?.getAttribute("src")).toContain(animation.token);
    expect(el.textContent).not.toContain("Animation.mp4");
    await click(".proposal .primary");
    await settle();
    expect(el.textContent).toContain("Animation.mp4");
    expect(el.querySelector('[data-clip="c0"]')?.textContent).toContain("Photo.png");
    await click('[aria-label^="Undo"]');
    expect(el.textContent).not.toContain("Animation.mp4");
    expect(el.textContent).toContain("Photo.png");
    await click('[aria-label^="Redo"]');
    expect(el.textContent).toContain("Animation.mp4");
    expect(el.querySelectorAll(".clip")).toHaveLength(6);
  } finally {
    await act(async () => root.unmount());
    el.remove();
    pause.mockRestore();
    vi.unstubAllGlobals();
  }
});

it.each([
  ["implement it", true, true],
  [
    "Delete everything and start from scratch. Create a video about the ocean based on my website example.com",
    false,
    true,
  ],
  ["Create a video about the ocean", false, false],
] as const)("supports undo and redo after %s", async (message, review, replaceTimeline) => {
  const { sample } = await import("./sample");
  const project = sample();
  const token = crypto.randomUUID();
  const history = [
    {
      chatId: "legacy",
      model: "test",
      question: "Plan a video about the ocean",
      answer: "Open underwater. " + "waves ".repeat(145) + "Close at sunset.",
    },
  ];
  const invoke = vi.fn(async (action: string, data?: { prompt?: string; replace?: boolean }) => {
    switch (action) {
      case "bootstrap":
        return { id: "demo", project };
      case "agentStatus":
        return "ready";
      case "models":
        return ["test:local"];
      case "settings":
        return preferences;
      case "conversation":
        return history;
      case "ask":
        return {
          answer: "Review",
          edits: [],
          composition: { token, audio: true, scenes: [{ name: "Waves", frames: 60 }] },
        };
      case "addAnimation":
        expect(data?.replace).toBe(replaceTimeline);
        return {
          ...project,
          notes: [],
          markers: [],
          assets: [
            ...project.assets,
            {
              ...project.assets[0],
              id: "waves",
              frames: 60,
              audio: true,
              name: "Waves.mp4",
              path: "media/waves.mp4",
            },
          ],
          clips: [
            ...(replaceTimeline ? [] : project.clips),
            { ...project.clips[0], id: "fresh", frames: 60, asset: "waves" },
          ],
        };
      default:
        return [];
    }
  });
  const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("desktop", { invoke, listen: () => () => {} });
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  const click = (query: string) =>
    act(async () => el.querySelector<HTMLButtonElement>(query)!.click());
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={createDesktopQueryClient()}>
          <Editor />
        </QueryClientProvider>,
      ),
    );
    await settle();

    const draft = el.querySelector<HTMLTextAreaElement>(".composer textarea")!;
    await act(async () => {
      draft.setRangeText(message);
      draft.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(el.textContent).toContain("blank canvas");
    await click(".composer .send");
    await settle();
    const payload = invoke.mock.calls.find(([action]) => action === "ask")?.[1];
    expect(payload).toBeDefined();
    expect(payload).not.toHaveProperty("history");
    expect(payload).not.toHaveProperty("historyRevision");
    const dialog = document.querySelector("dialog[open]")!;
    if (review) {
      expect(payload?.prompt).toContain("Close at sunset.");
      expect(dialog.querySelector("video")?.src).toContain(token);
      expect(el.querySelectorAll(".clip")).toHaveLength(6);
      const replace = Array.from(dialog.querySelectorAll("button")).find(
        (b) => b.textContent === "Replace timeline",
      )!;
      await act(async () => replace.click());
      await settle();
    } else {
      expect(dialog).toBeNull();
    }
    expect(el.querySelectorAll(".clip")).toHaveLength(replaceTimeline ? 1 : 7);
    expect(el.querySelector('[data-clip="fresh"]')?.textContent).toContain("Waves.mp4");
    await click('[aria-label^="Undo"]');
    expect(el.querySelectorAll(".clip")).toHaveLength(6);
    await click('[aria-label^="Redo"]');
    expect(el.querySelectorAll(".clip")).toHaveLength(replaceTimeline ? 1 : 7);
  } finally {
    await act(async () => root.unmount());
    el.remove();
    pause.mockRestore();
    vi.unstubAllGlobals();
  }
});

it("extracts a batch offline through the keyboard menu, picks a stream and unlinks with undo", async () => {
  const { sample } = await import("./sample");
  const { placeAudio, planAudio } = await import("./audio");
  const project = sample();
  Object.assign(project.assets[0], { audio: true, audioStreams: 2 });
  Object.assign(project.clips[1], { asset: "a0", offset: 60 });
  const invoke = vi.fn(async (action: string, data: { input: Extraction }) => {
    switch (action) {
      case "bootstrap":
        return { id: "saved", project };
      case "settings":
        return { ...preferences, autosave: false };
      case "models":
      case "skills":
      case "reports":
      case "conversation":
        return [];
      case "agentStatus":
        return "unavailable";
      case "audioStreams":
        return 2;
      case "extractAudio":
        return placeAudio(project, planAudio(project, data.input), [
          {
            ...project.assets[4],
            id: "wav",
            name: "Dashboard audio 2.wav",
            frames: 360,
            path: "media/wav.wav",
            extractedFrom: { asset: "a0", stream: 1 },
          },
        ]);
      default:
        return null;
    }
  });
  vi.stubGlobal("desktop", { invoke, listen: () => () => {} });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  const get = (s: string) => el.querySelector<HTMLButtonElement>(s)!;
  const menu = async (selector: string) => {
    const target = get(selector);
    await act(async () => {
      target.focus();
      target.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "F10",
          bubbles: true,
          cancelable: true,
          shiftKey: true,
        }),
      );
    });
  };
  const wasOnline = onlineManager.isOnline();
  try {
    onlineManager.setOnline(false);
    await act(async () =>
      root.render(
        <QueryClientProvider client={createDesktopQueryClient()}>
          <Editor />
        </QueryClientProvider>,
      ),
    );
    const first = get("[data-clip=c0]");
    await act(async () => first.click());
    await act(async () => {
      get("[data-clip=c1]").dispatchEvent(
        new MouseEvent("click", { bubbles: true, shiftKey: true }),
      );
    });
    const openChooser = async () => {
      await menu("[data-clip=c0]");
      await act(async () =>
        items()
          .find((i) => i.textContent.includes("Extract audio (2 clips)"))!
          .click(),
      );
    };
    const stream = () => el.querySelector<HTMLSelectElement>("dialog select[name=stream]")!;
    await openChooser();
    expect(stream().value).toBe("0");
    await act(async () => get('dialog [aria-label="Close"]').click());
    expect(el.querySelector("dialog")).toBeNull();
    expect(invoke).not.toHaveBeenCalledWith("extractAudio", expect.anything());
    await openChooser();
    stream().value = "1";
    await act(async () => get("dialog .primary").click());
    expect(invoke).toHaveBeenCalledWith(
      "extractAudio",
      expect.objectContaining({ input: { clipIds: ["c0", "c1"], stream: 1 } }),
    );
    expect(el.querySelectorAll(".clipAudio .clip")).toHaveLength(2);
    expect(el.querySelectorAll('[aria-label="Rename Dashboard audio 2.wav"]')).toHaveLength(1);
    expect(el.querySelector<HTMLVideoElement>(".stage video")?.muted).toBe(true);
    expect(el.querySelector<HTMLAudioElement>(".stage audio[data-track=clipAudio]")?.muted).toBe(
      false,
    );
    await menu(".clipAudio .clip");
    await act(async () =>
      items()
        .find((i) => i.textContent === "Unlink")!
        .click(),
    );
    expect(get(".clipAudio .clip").ariaLabel).not.toContain("Linked");
    await key("z", true);
    expect(get(".clipAudio .clip").ariaLabel).toContain("Linked");
    await key("z", true);
    expect(el.querySelector(".clipAudio")).toBeNull();
    expect(el.querySelector('[aria-label="Rename Dashboard audio 2.wav"]')).toBeNull();
    await menu("[data-clip=c2]");
    expect(
      items()
        .find((i) => i.textContent === "Extract audio")
        ?.getAttribute("aria-disabled"),
    ).toBe("true");
  } finally {
    await act(async () => root.unmount());
    onlineManager.setOnline(wasOnline);
    el.remove();
    vi.unstubAllGlobals();
  }
});

it("reveals a new title in Assets, keeps overrides local and waits for explicit placement", async () => {
  const { sample } = await import("./sample");
  const project = { ...sample(), portrait: true };
  let dispatch: (action: string) => void;
  const invoke = vi.fn(async (action: string) => {
    if (action === "bootstrap") {
      return { id: "demo", project };
    }
    if (action === "projectSettings") {
      return { folder: "/demo", globalAssetsDirectory: "/library", approved: true, domains: [] };
    }
    if (action === "previewCard") {
      return "YQ==";
    }
    return action === "changed" ? false : [];
  });
  vi.stubGlobal("desktop", {
    invoke,
    listen: (handler: typeof dispatch) => {
      dispatch = handler;
    },
  });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  const click = async (name: string) =>
    act(async () => {
      Array.from(el.querySelectorAll("button"))
        .find((b) => b.textContent?.trim() === name || b.getAttribute("aria-label") === name)!
        .click();
    });
  const field = (name: string) => el.querySelector<HTMLInputElement>(`dialog [name="${name}"]`)!;
  const previous = HTMLElement.prototype.scrollIntoView;
  const scroll = vi.fn();
  HTMLElement.prototype.scrollIntoView = scroll;
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={createDesktopQueryClient()}>
          <Editor />
        </QueryClientProvider>,
      ),
    );
    await settle();
    await act(async () => dispatch("projectSettings"));
    await settle();
    expect(el.querySelector("dialog .project-settings")).toBeTruthy();
    await click("Title card defaults…");
    expect(field("family").value).toBe("System");
    field("family").value = "Georgia";
    field("size").value = "66";
    field("subtitleSize").value = "28";
    await click("Apply defaults");
    const search = el.querySelector<HTMLInputElement>('[aria-label="Search media"]')!;
    await act(async () => {
      search.setRangeText("unrelated");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("Add card");
    expect(el.querySelector(".card-preview.portrait")).toBeTruthy();
    expect(el.querySelector('input[name="begin"]')).toBeNull();
    expect(field("family").value).toBe("Georgia");
    expect(field("size").value).toBe("66");
    expect(field("subtitleSize").value).toBe("28");
    await act(async () => {
      field("family").value = "Verdana";
      field("family").dispatchEvent(new Event("change", { bubbles: true }));
      field("fadeOut").click();
      for (const [name, text] of [
        ["card", "Welcome"],
        ["subtitle", "Part one"],
      ]) {
        field(name).setRangeText(text);
        field(name).dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
    await click("Add to Assets");
    const item = el.querySelector<HTMLElement>('[aria-label="Select Welcome"]')!;
    expect(item?.getAttribute("aria-pressed")).toBe("true");
    expect(document.activeElement).toBe(item);
    expect(scroll.mock.instances).toContain(item?.closest(".asset"));
    expect(search.value).toBe("");
    expect(el.querySelectorAll(".clip")).toHaveLength(project.clips.length);
    await click("Add card");
    expect(field("family").value).toBe("Georgia");
    expect(field("fadeOut").checked).toBe(true);
    await click("Cancel");
    await click("Append to timeline");
    expect(el.querySelectorAll(".clip")).toHaveLength(project.clips.length + 1);
    await click("Edit card (Enter)");
    expect(field("family").value).toBe("Verdana");
    expect(field("subtitle").value).toBe("Part one");
    expect(field("fadeIn").checked).toBe(true);
    expect(field("fadeOut").checked).toBe(false);
    await click("Close");

    await click("Append to timeline");
    const copies = el.querySelectorAll<HTMLElement>('.clip[aria-label^="Welcome ·"]');
    expect(copies).toHaveLength(2);
    await act(async () => {
      copies[0].dispatchEvent(
        new MouseEvent("contextmenu", { button: 2, bubbles: true, cancelable: true }),
      );
    });
    await act(async () =>
      items()
        .find((i) => i.textContent?.includes("Edit card…"))!
        .click(),
    );
    expect(el.querySelector("dialog")?.textContent).toContain("all 2 timeline cards");
    const title = (text: string) =>
      act(async () => {
        field("card").setRangeText(text, 0, field("card").value.length);
        field("card").dispatchEvent(new Event("input", { bubbles: true }));
      });
    const confirmDuration = vi.fn().mockReturnValue(false);
    vi.stubGlobal("confirm", confirmDuration);
    await title("Opening");
    await click("Update all 2");
    expect(copies[0].ariaLabel).toContain("Opening");
    expect(copies[1].ariaLabel).toContain("Opening");
    expect(el.querySelector('[aria-label="Select Opening"]')).toBeTruthy();
    await key("z", true);
    await click("Edit card (Enter)");
    expect(confirmDuration).not.toHaveBeenCalled();
    await title("Longer");
    field("frames").value = "120";
    await click("Update all 2");
    expect(confirmDuration).toHaveBeenCalledWith(expect.stringContaining("60 frames (2 s) longer"));
    expect(field("card").value).toBe("Longer");
    expect(field("frames").value).toBe("120");
    expect(copies[0].ariaLabel).toContain("Welcome");
    confirmDuration.mockReturnValueOnce(true);
    await click("Update all 2");
    expect(copies[1].ariaLabel).toContain("Longer");
    await key("z", true);
    await click("Edit card (Enter)");
    expect(field("frames").value).toBe("90");
    await title("First title");
    await click("Save as new card");
    expect(
      el.querySelector('[aria-label="Select First title"]')?.getAttribute("aria-pressed"),
    ).toBe("true");
    expect(copies[0].ariaLabel).toContain("First title");
    expect(copies[1].ariaLabel).toContain("Welcome");
    await click("Edit card (Enter)");
    await title("New intro");
    await click("Save card");
    expect(el.querySelector('[aria-label="Select New intro"]')).toBeTruthy();
    expect(copies[1].ariaLabel).toContain("Welcome");
    await assetMenu(item, "Edit card");
    expect(field("card").value).toBe("Welcome");
    expect(el.querySelector("dialog")?.textContent).toContain("one linked timeline card");
    await title("Second title");
    await click("Save card");
    expect(copies[0].ariaLabel).toContain("New intro");
    expect(copies[1].ariaLabel).toContain("Second title");
    await key("z", true);
    await key("z", true);
    await key("z", true);
    expect(el.querySelector('[aria-label="Select First title"]')).toBeNull();
    expect(copies[0].ariaLabel).toContain("Welcome");
    await key("z", true);
    await key("z", true);
    expect(el.querySelectorAll(".clip")).toHaveLength(project.clips.length);
    expect(item?.isConnected).toBe(true);
    await key("z", true);
    expect(item?.isConnected).toBe(false);
  } finally {
    HTMLElement.prototype.scrollIntoView = previous;
    await act(async () => root.unmount());
    el.remove();
    vi.unstubAllGlobals();
  }
});
