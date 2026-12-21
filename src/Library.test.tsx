// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { Library } from "./Library";
import { sample } from "./sample";

async function click(target: HTMLElement) {
  await act(async () => target.click());
}

async function press(key: string) {
  await act(async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    );
  });
}

it("combines media types with filename search and clears them independently", async () => {
  const project = sample();
  project.assets.push({
    ...project.assets[0],
    id: "still",
    path: "media/still.png",
    name: "Dashboard.png",
    kind: "image",
  });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  const command = vi.fn();
  const names = () => Array.from(el.querySelectorAll(".filename span"), (span) => span.textContent);
  const choose = async (label: string) => {
    await click(el.querySelector<HTMLButtonElement>('[aria-label="Filter by media type"]')!);
    const options = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitemradio"]'));
    await click(options.find((item) => item.textContent === label)!);
  };
  try {
    await act(async () =>
      root.render(
        <Library
          p={project}
          tab="Media"
          changeTab={vi.fn()}
          openNote={vi.fn()}
          finishNote={vi.fn()}
          noteModified={vi.fn()}
          command={command}
          thumb={() => "test.png"}
          add={vi.fn()}
          remove={vi.fn()}
          rename={vi.fn()}
          edit={vi.fn()}
          seek={vi.fn()}
          left={272}
          resize={vi.fn()}
        />,
      ),
    );
    expect(names()).toHaveLength(7);
    await click(el.querySelector<HTMLButtonElement>('[aria-label="Add media"]')!);
    expect(command).toHaveBeenCalledWith("import");
    await choose("Audio");
    expect(names()).toEqual(["Voiceover.wav", "Daybreak.mp3"]);
    const input = el.querySelector<HTMLInputElement>('[aria-label="Search media"]')!;
    await act(async () => {
      input.setRangeText("DASH");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(names()).toEqual([]);
    expect(el.textContent).toContain("No matching media");
    el.querySelector<HTMLButtonElement>('[aria-label="Filter by media type"]')!.focus();
    await press("ArrowDown");
    await vi.waitFor(() =>
      expect(document.activeElement?.getAttribute("role")).toBe("menuitemradio"),
    );
    await press("End");
    await press("Enter");
    expect(names()).toEqual(["Dashboard.png"]);
    await choose("Video");
    expect(names()).toEqual(["Dashboard.mov"]);
    await click(el.querySelector<HTMLButtonElement>('[aria-label="Clear Video filter"]')!);
    expect(names()).toEqual(["Dashboard.mov", "Dashboard.png"]);
    await choose("Audio");
    await click(
      Array.from(el.querySelectorAll("button")).find((b) => b.textContent === "Show all media")!,
    );
    expect(input.value).toBe("");
    expect(names()).toHaveLength(7);
  } finally {
    await act(async () => root.unmount());
    el.remove();
    vi.unstubAllGlobals();
  }
});
