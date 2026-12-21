// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { createStore } from "zustand";
import { it, expect, vi } from "vite-plus/test";
import { TimelinePreview } from "./TimelinePreview";
import { compile } from "./model";
import { sample } from "./sample";

it("cues trimmed clips, holds only the opening picture and follows narration through a still", async () => {
  const project = sample();
  project.assets[0].audio = true;
  Object.assign(project.clips[0], { offset: 10, frames: 20, openingHold: 3 });
  Object.assign(project.assets[1], { kind: "image", path: "media/a1.png" });
  project.clips[1].frames = 7;
  project.clips[2].offset = 15;
  project.clips[2].frames -= 15;
  project.clips[4].offset = 30;
  project.clips[4].frames -= 30;
  const plan = compile(project);
  const clock = createStore(() => 0);
  const stop = vi.fn();
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  const render = (playing: boolean, muted = false) =>
    act(async () =>
      root.render(
        <TimelinePreview
          id="demo"
          clock={clock}
          plan={plan}
          muted={muted}
          playing={playing}
          stop={stop}
        />,
      ),
    );
  const running = new Set<HTMLMediaElement>();
  const media = HTMLMediaElement.prototype;
  vi.spyOn(media, "readyState", "get").mockReturnValue(4);
  vi.spyOn(media, "duration", "get").mockReturnValue(60);
  vi.spyOn(media, "paused", "get").mockImplementation(function (this: HTMLMediaElement) {
    return !running.has(this);
  });
  vi.spyOn(media, "play").mockImplementation(async function (this: HTMLMediaElement) {
    running.add(this);
  });
  vi.spyOn(media, "pause").mockImplementation(function (this: HTMLMediaElement) {
    running.delete(this);
  });
  vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(true);
  vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(200);
  let tick: FrameRequestCallback;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    tick = callback;
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try {
    await render(false);
    const video = el.querySelector("video")!;
    const sound = el.querySelector<HTMLAudioElement>('audio[data-track="video"]')!;
    const voice = el.querySelector<HTMLAudioElement>('audio[data-track="voice"]')!;
    const music = el.querySelector<HTMLAudioElement>('audio[data-track="music"]')!;
    expect(video.currentTime).toBe(13 / 30);
    expect(video.muted).toBe(true);
    expect(sound.currentTime).toBe(10 / 30);
    expect(voice.currentTime).toBe(1);
    expect(music.volume).toBe(0.18);
    await render(true);
    expect(running).toEqual(new Set([voice, music, sound]));
    const advance = async (frame: number) => {
      voice.currentTime = 1 + (frame + 0.01) / 30;
      await act(async () => tick(performance.now()));
      expect(clock.getState()).toBe(frame);
    };
    await advance(3);
    expect(running.has(video)).toBe(true);
    await advance(20);
    expect(el.querySelector('[data-active="true"] img')).toBeTruthy();
    expect(running).toEqual(new Set([voice, music]));
    const next = el.querySelector("video")!;
    expect(next.src).toContain("/media/a2.mov");
    await act(async () => {
      next.dispatchEvent(new Event("loadedmetadata"));
    });
    expect(next.currentTime).toBe(0.5);
    await advance(27);
    expect(el.querySelector('[data-active="true"] video')).toBe(next);
    expect(running.has(next)).toBe(true);
    await render(false, true);
    expect(running.size).toBe(0);
    expect(voice.muted).toBe(true);
    expect(stop).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    el.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it("plays a silent still for its frame range with no video element or media worker", async () => {
  const project = sample();
  project.clips = [{ ...project.clips[0], frames: 30 }];
  Object.assign(project.assets[0], { kind: "image", path: "media/a0.jpg" });
  const clock = createStore(() => 0);
  const stop = vi.fn();
  const el = document.createElement("div");
  const root = createRoot(el);
  vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(true);
  vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(300);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let tick: FrameRequestCallback;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    tick = callback;
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  vi.spyOn(performance, "now").mockReturnValue(100);
  try {
    await act(async () =>
      root.render(
        <TimelinePreview
          id="demo"
          clock={clock}
          plan={compile(project)}
          muted={false}
          playing
          stop={stop}
        />,
      ),
    );
    expect(el.querySelector("video,audio")).toBeNull();
    const still = el.querySelector("img");
    expect(still?.src).toBe("cut://demo/media/a0.jpg");
    await act(async () => tick(600));
    expect(clock.getState()).toBe(15);
    expect(stop).not.toHaveBeenCalled();
    await act(async () => tick(1100));
    expect(stop).toHaveBeenCalledOnce();
    expect(clock.getState()).toBe(29);
    expect(el.querySelector("img")).toBe(still);
  } finally {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
