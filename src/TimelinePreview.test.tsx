// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { createStore } from "zustand";
import { it, expect, vi } from "vite-plus/test";
import { TimelinePreview } from "./TimelinePreview";
import { clipOpacity } from "./preview-tracks";
import { compile } from "./model";
import { sample } from "./sample";

it("cues trimmed clips, holds only the opening picture and runs through a still", async () => {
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
  vi.spyOn(performance, "now").mockReturnValue(0);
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
    sound.currentTime += 0.04;
    await act(async () => tick(100));
    const advance = async (frame: number) => {
      voice.currentTime = 1 + (frame + 0.01) / 30;
      await act(async () => tick(100 + ((frame + 0.01) * 1000) / 30));
      expect(clock.getState()).toBe(frame);
    };
    await advance(3);
    expect(running.has(video)).toBe(true);
    // Correct a genuinely out-of-sync picture without restarting narration.
    video.currentTime = 0.8;
    music.currentTime = 7 / 30;
    const seeking = vi
      .spyOn(video, "seeking", "get")
      .mockImplementation(() => video.currentTime < 0.8);
    await advance(4);
    expect(video.currentTime).toBeCloseTo(14 / 30);
    expect(running.has(voice)).toBe(true);
    // The already playing music should converge without an audible seek.
    expect(music.currentTime).toBeCloseTo(7 / 30);
    expect(music.playbackRate).toBeLessThan(1);
    music.currentTime = 5 / 30;
    await advance(5);
    expect(running.has(music)).toBe(true);
    expect(music.playbackRate).toBe(1);
    seeking.mockRestore();
    running.delete(video);
    video.currentTime = video.duration;
    const ended = vi.spyOn(video, "ended", "get").mockReturnValue(true);
    await advance(19);
    expect(video.currentTime).toBe(video.duration);
    ended.mockRestore();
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

it("continues across the start of moved clip audio and through its tail after the picture", async () => {
  const p = sample();
  p.clips = [
    { ...p.clips[0], frames: 30, muted: true },
    { ...p.clips[4], track: "clipAudio", start: 12, frames: 30 },
  ];
  const plan = compile(p);
  expect(plan.duration).toBe(42);
  const clock = createStore(() => 0);
  const stop = vi.fn();
  const el = document.createElement("div");
  const root = createRoot(el);
  const media = HTMLMediaElement.prototype;
  const running = new Set<HTMLMediaElement>();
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
  let tick: FrameRequestCallback;
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => {
    tick = fn;
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(performance, "now").mockReturnValue(0);
  try {
    await act(async () =>
      root.render(
        <TimelinePreview id="test" plan={plan} muted={false} playing clock={clock} stop={stop} />,
      ),
    );
    const video = el.querySelector("video")!;
    const wav = el.querySelector("audio")!;
    expect(running.has(wav)).toBe(false);
    video.currentTime = 0.4;
    await act(async () => tick(400));
    expect(running.has(wav)).toBe(true);
    // Chromium's newly started WAV has not advanced yet.
    video.currentTime = 0.6;
    await act(async () => tick(600));
    expect(clock.getState()).toBe(18);
    expect(video.currentTime).toBe(0.6);
    // Seeking the buffered WAV here would restart the same output delay.
    expect(wav.currentTime).toBe(0);
    expect(wav.playbackRate).toBeGreaterThan(1);
    video.currentTime = 1;
    await act(async () => tick(1000));
    expect(el.querySelector("video")).toBeNull();
    expect(running.has(wav)).toBe(true);
    await act(async () => tick(1200));
    expect(clock.getState()).toBe(36);
    expect(stop).not.toHaveBeenCalled();
    await act(async () => tick(1400));
    expect(stop).toHaveBeenCalledOnce();
    expect(clock.getState()).toBe(41);
  } finally {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it("primes buffered audio once and never replays the opening frames when the next voice starts", async () => {
  const project = sample();
  project.clips = [
    { ...project.clips[0], frames: 30 },
    { ...project.clips[1], frames: 30 },
    // One continuous recording split twice, then a jump back to its beginning.
    { ...project.clips[4], frames: 12, offset: 12 },
    { ...project.clips[4], id: "middle", start: 12, frames: 8, offset: 24 },
    { ...project.clips[4], id: "tail", start: 20, frames: 10, offset: 32 },
    { ...project.clips[4], id: "second", frames: 30, start: 30 },
    { ...project.clips[5], frames: 60 },
  ];
  const clock = createStore(() => 6);
  const plan = compile(project);
  const container = document.createElement("div");
  const root = createRoot(container);
  const stop = vi.fn();
  const running = new Set<HTMLMediaElement>();
  const close = vi.fn();
  let contextTime = 0;
  vi.stubGlobal(
    "AudioContext",
    class {
      outputLatency = 0.265;
      getOutputTimestamp = () => ({ contextTime });
      close = close;
    },
  );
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
  let tick: FrameRequestCallback;
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => {
    tick = fn;
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(performance, "now").mockReturnValue(0);
  const advance = (ms: number) => act(async () => tick(ms));
  const render = (playing: boolean, muted = false) =>
    act(async () =>
      root.render(
        <TimelinePreview
          id="test"
          plan={plan}
          muted={muted}
          playing={playing}
          clock={clock}
          stop={stop}
        />,
      ),
    );
  try {
    await render(false);
    const [one, two] = container.querySelectorAll("video");
    const [first, second] = container.querySelectorAll<HTMLAudioElement>(
      'audio[data-track="voice"]',
    );
    const music = container.querySelector<HTMLAudioElement>('audio[data-track="music"]')!;
    expect(first.dataset.end).toBe("30");
    expect(second.dataset.start).toBe("30");
    expect(plan.clips.find((c) => c.track === "voice")?.frames).toBe(12);
    await render(true);
    first.currentTime = 0.64;
    await advance(250);
    expect(clock.getState()).toBe(6);
    expect(running).toEqual(new Set([first, music]));
    expect(one.currentTime).toBeCloseTo(0.2);
    contextTime = 0.01;
    await advance(310);
    expect(running.has(one)).toBe(true);
    // The latency window spans the first split. Only one decoder may play it.
    first.currentTime = 0.75;
    one.currentTime = music.currentTime = 0.35;
    await advance(460);
    expect(running.has(second)).toBe(false);
    first.currentTime = 0.9;
    one.currentTime = music.currentTime = 0.5;
    await advance(610);
    expect(container.querySelector('audio[data-track="voice"]')).toBe(first);
    expect(running.has(first)).toBe(true);
    expect(running.has(second)).toBe(false);
    // Cue the next voice into the output buffer while the old picture is visible.
    one.currentTime = music.currentTime = 0.75;
    first.currentTime = 1.15;
    await advance(860);
    expect(running.has(second)).toBe(true);
    expect(running.has(two)).toBe(false);
    music.currentTime = 1;
    second.currentTime = 0.022;
    await advance(1111);
    expect(running.has(two)).toBe(true);
    for (const ms of [75, 150, 225, 300]) {
      music.currentTime = 1 + ms / 1000;
      two.currentTime = ms / 1000;
      await advance(1111 + ms);
      expect(clock.getState()).toBe(30 + Math.floor((ms * 30) / 1000));
      expect(two.currentTime).toBe(ms / 1000);
      expect(music.currentTime).toBe(1 + ms / 1000);
      expect(second.currentTime).toBe(0.022);
    }
    await render(false);
    expect(running.size).toBe(0);
    expect(close).toHaveBeenCalledOnce();
    expect(stop).not.toHaveBeenCalled();
    expect(second.currentTime).toBeCloseTo(0.3);
    // Muted decoders have no device queue. Neither delay the picture on
    // Play nor start the next voice early when the listener is muted.
    await act(async () => clock.setState(6));
    await render(true, true);
    expect(running.has(container.querySelector("video")!)).toBe(true);
    await advance(550);
    expect(clock.getState()).toBe(22);
    const voices = container.querySelectorAll<HTMLAudioElement>("audio[data-track=voice]");
    expect(voices).toHaveLength(2);
    expect(running.has(voices[1])).toBe(false);
    await render(false, true);
    expect(close).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it("previews both, neither or a single card fade with black frames at the edges", () => {
  const clip = {
    ...compile(sample()).clips[0],
    frames: 126,
    cardTiming: { fadeFrames: 14, leadFrames: 12, tailFrames: 8 },
  };
  for (const fade of [false, true, "in", "out"] as const) {
    const opacity = (frame: number) => clipOpacity({ ...clip, fade }, frame);
    expect(opacity(12)).toBe(fade && fade !== "out" ? 0 : 1);
    expect(opacity(19)).toBe(fade && fade !== "out" ? 0.5 : 1);
    expect(opacity(60)).toBe(1);
    expect(opacity(111)).toBe(fade && fade !== "in" ? 0.5 : 1);
    expect(opacity(125)).toBe(fade && fade !== "in" ? 0 : 1);
  }
});

it("isolates late play failures, retry and frame cleanup across sessions and projects", async () => {
  const project = sample();
  project.assets[0].audio = true;
  project.clips = [project.clips[0]];
  const plan = compile(project);
  const clock = createStore(() => 15);
  const stop = vi.fn();
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  const render = (playing: boolean, id = "first") =>
    act(async () =>
      root.render(
        <TimelinePreview
          id={id}
          plan={plan}
          muted={false}
          playing={playing}
          clock={clock}
          stop={stop}
        />,
      ),
    );
  const interrupted = Promise.withResolvers<void>();
  const failure = Promise.withResolvers<void>();
  const pending = Promise.withResolvers<void>();
  const media = HTMLMediaElement.prototype;
  vi.spyOn(media, "readyState", "get").mockReturnValue(4);
  vi.spyOn(media, "duration", "get").mockReturnValue(60);
  const play = vi
    .spyOn(media, "play")
    .mockReturnValueOnce(interrupted.promise)
    .mockReturnValueOnce(failure.promise)
    .mockReturnValue(pending.promise);
  let tick!: FrameRequestCallback;
  const cancel = vi.fn();
  const close = vi.fn();
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    tick = callback;
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", cancel);
  vi.stubGlobal(
    "AudioContext",
    class {
      close = close;
    },
  );
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try {
    await render(true);
    const first = el.querySelector("video")!;
    const previousTick = tick;
    await render(false);
    expect(close).toHaveBeenCalledOnce();
    await render(true);
    expect(el.querySelector("video")).toBe(first);
    await act(async () => {
      interrupted.reject(Error("Delayed permission error"));
      previousTick(4000);
    });
    expect(play).toHaveBeenCalledTimes(2);
    expect(stop).not.toHaveBeenCalled();
    expect(clock.getState()).toBe(15);
    await act(async () => failure.reject(Error("Decoder unavailable")));
    expect(stop).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledTimes(2);
    expect(cancel).toHaveBeenCalledTimes(2);
    await render(false);
    const retry = el.querySelector<HTMLButtonElement>(".retry-preview")!;
    expect(retry.dataset.error).toBe("true");
    await act(async () => retry.click());
    expect(retry.dataset.error).toBeUndefined();
    expect(el.querySelector("video")).not.toBe(first);
    expect(el.querySelector("video")?.currentTime).toBe(0.5);
    await render(true);
    await render(true, "second");
    expect(el.querySelector("video")?.src).toContain("cut://second/media/");
    expect(close).toHaveBeenCalledTimes(3);
    await act(async () => root.unmount());
    await act(async () => {
      pending.reject(Error("Decoder stopped"));
      tick(5000);
    });
    expect(close).toHaveBeenCalledTimes(4);
    expect(cancel).toHaveBeenCalledTimes(4);
    expect(stop).toHaveBeenCalledOnce();
    expect(clock.getState()).toBe(15);
  } finally {
    await act(async () => root.unmount());
    el.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
