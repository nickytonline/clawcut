// @vitest-environment jsdom
import { QueryClientProvider } from "@tanstack/react-query";
import { createDesktopQueryClient } from "./desktop-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { OpeningComparison } from "./OpeningComparison";
import { sample } from "./sample";

it.each([
  { portrait: false, ratio: "32 / 9" },
  { portrait: true, ratio: "9 / 8" },
])(
  "reserves the comparison and controls while paging with portrait=$portrait",
  async ({ portrait, ratio }) => {
    const onReady = vi.fn();
    const project = sample();
    project.portrait = portrait;
    project.clips[0].frames = 35;
    let resolvePage!: (frames: Array<string>) => void;
    const invoke = vi.fn(
      () =>
        new Promise<Array<string>>((resolve) => {
          resolvePage = resolve;
        }),
    );
    vi.useFakeTimers();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("desktop", { invoke });
    const el = document.createElement("div");
    const root = createRoot(el);
    const client = createDesktopQueryClient();
    const next = () =>
      Array.from(el.querySelectorAll("button")).find((b) => b.textContent === "Next second")!;
    const show = async (count: number) => {
      await act(async () => {
        resolvePage(Array<string>(count).fill("YQ=="));
        await vi.advanceTimersByTimeAsync(1);
      });
    };
    try {
      await act(async () =>
        root.render(
          <QueryClientProvider client={client}>
            <OpeningComparison session="test" project={project} clipId="c0" onReady={onReady} />
          </QueryClientProvider>,
        ),
      );
      const viewport = el.querySelector('[role="status"]')!.parentElement!;
      const button = next();
      const slider = el.querySelector<HTMLInputElement>('input[type="range"]')!;
      expect(viewport.style.aspectRatio).toBe(ratio);
      expect(button.disabled).toBe(true);
      expect(onReady).toHaveBeenLastCalledWith(false);
      await show(30);
      expect(onReady).toHaveBeenLastCalledWith(true);
      expect(viewport.querySelector("img")?.alt).toContain("frame 0");
      expect(button.disabled).toBe(false);
      await act(async () =>
        el.querySelector<HTMLButtonElement>('[aria-label="Play comparison"]')!.click(),
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(140);
      });
      expect(viewport.querySelector("img")?.alt).toContain("frame 1");
      onReady.mockClear();
      await act(async () => button.click());
      expect(onReady).toHaveBeenCalledWith(false);
      expect(invoke).toHaveBeenLastCalledWith(
        "compareClip",
        expect.objectContaining({ start: 30 }),
      );
      expect(viewport.querySelector('[role="status"]')).toBeTruthy();
      expect(viewport.querySelector("img")).toBeNull();
      expect(next()).toBe(button);
      expect(button.disabled).toBe(true);
      expect(slider.matches(":disabled")).toBe(true);
      expect(el.textContent).toContain("Frames 30–34 of 35");
      await show(5);
      expect(onReady).toHaveBeenLastCalledWith(true);
      expect(viewport.querySelector("img")?.alt).toContain("frame 30");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(150);
      });
      expect(slider.value).toBe("0");
      expect(slider.max).toBe("4");
      expect(slider.matches(":disabled")).toBe(false);
      expect(next().disabled).toBe(true);
    } finally {
      await act(async () => root.unmount());
      client.clear();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  },
);
