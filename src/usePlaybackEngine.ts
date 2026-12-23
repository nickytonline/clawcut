import { useActorRef, useSelector } from "@xstate/react";
import { useLayoutEffect, useRef } from "react";
import { playbackEngine } from "./playback-engine";
import type { PlaybackSession } from "./playback-engine";
import { useStore } from "zustand";
import type { StoreApi } from "zustand";
import { fps } from "./model";
import type { compile } from "./model";

export type Playhead = StoreApi<number>;

// The sample workspace has a clock but no media elements to synchronize.
export function useSamplePlayback(
  clock: Playhead,
  playing: boolean,
  duration: number,
  stop: () => void,
) {
  const engine = useActorRef(playbackEngine);
  useLayoutEffect(() => {
    if (!playing) {
      return;
    }
    const start = performance.now();
    engine.send({
      type: "START",
      prime: false,
      now: start,
      stop,
      run(session) {
        const startFrame = clock.getState();
        function tick(now: number) {
          if (!session.active()) {
            return;
          }
          const frame = startFrame + Math.floor(((now - start) * fps) / 1000);
          clock.setState(Math.min(frame, duration - 1));
          if (frame >= duration) {
            session.send({ type: "ENDED" });
          } else {
            handle = requestAnimationFrame(tick);
          }
        }
        let handle = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(handle);
      },
    });
    return () => engine.send({ type: "CANCEL" });
  }, [playing, duration, stop, clock, engine]);
}

export function pauseMedia(element: HTMLMediaElement) {
  if (!element.paused) {
    element.pause();
  }
}

// A newly started decoder can report the same currentTime for hundreds of
// milliseconds on a buffered output device. Prime once, then use elapsed time
// across cuts. No media element can rewind or jump the running timeline.
type Timing = { priming: boolean; lead: number; fail: () => void };

function outputClock() {
  // Device latency excludes cold-start time, which can vary widely between
  // the first Play and subsequent clips. No media is routed through this node.
  try {
    return new AudioContext({ latencyHint: "interactive" });
  } catch {
    return undefined;
  }
}

// Ease small differences back into sync without restarting the decoder.
// A one-frame deadband keeps the rate from toggling at the threshold.
function syncAudio(element: HTMLMediaElement, drift: number, running: boolean) {
  const limit = element.playbackRate === 1 ? 2 / fps : 1 / fps;
  const adjust = running && Math.abs(drift) > limit && Math.abs(drift) < 0.5;
  const rate = adjust ? 1 - Math.sign(drift) * 0.03 : 1;
  if (element.playbackRate !== rate) {
    element.playbackRate = rate;
  }
  return adjust;
}

const active = '[data-active="true"]';
function failedSource(stage: HTMLElement) {
  return !!stage.querySelector(active + "[data-failed], " + active + " [data-failed]");
}

// Seek exactly when paused or cueing a source. Leave running decoders alone
// unless they drift more than two frames from the clock.
function sync(stage: HTMLElement, at: number, timing?: Timing) {
  if (failedSource(stage)) {
    timing?.fail();
    return false;
  }
  let ready = !stage.querySelector(active + " [data-loading]");
  const running: Array<HTMLMediaElement> = [];
  for (const image of stage.querySelectorAll<HTMLImageElement>(active + " img")) {
    if (!image.complete || !image.naturalWidth) {
      ready = false;
    }
  }
  for (const element of stage.querySelectorAll<HTMLMediaElement>("video,audio")) {
    const { start, offset, hold, volume, end } = element.dataset;
    if (at >= Number(end)) {
      pauseMedia(element);
      continue;
    }
    const elapsed = at - Number(start);
    const held = Number(hold ?? 0);
    const audio = element.tagName === "AUDIO";
    const audible = !element.muted;
    const lead = audible ? (timing?.lead ?? 0) : 0;
    const run = !!timing && elapsed >= held - lead && (audible || !timing.priming);
    // A follower can finish just before the clock reaches the cut. Don't
    // seek back and replay its last frame while the other tracks finish.
    if (run && element.ended) {
      continue;
    }
    if (!run) {
      pauseMedia(element);
    }
    if (volume && element.volume !== Number(volume)) {
      element.volume = Number(volume);
    }
    // The upcoming audio is already filling the device queue. Re-cueing
    // it to its in-point here would throw away those buffered samples.
    const buffering = run && !element.paused && (elapsed < 0 || timing?.priming);
    if (element.readyState > 0 && !buffering) {
      const target = (Number(offset) + Math.max(held, elapsed)) / fps;
      const tolerance = run ? 2 / fps : 0.001;
      const drift = element.currentTime - target;
      const adjusting = audio && syncAudio(element, drift, run && !element.paused && elapsed >= 0);
      if (
        !adjusting &&
        (!run || !element.seeking) &&
        target < element.duration &&
        Math.abs(drift) > tolerance
      ) {
        element.currentTime = target;
      }
    }
    // Wait for each source to start, but let running decoders correct drift
    // independently. Pausing narration while the picture seeks restarts the
    // audio output latency and can put the picture ahead again indefinitely.
    if (
      elapsed >= 0 &&
      !element.ended &&
      !(run && !element.paused) &&
      (element.seeking || element.readyState < 2)
    ) {
      ready = false;
    }
    if (run && !element.ended) {
      running.push(element);
    }
  }
  for (const element of running) {
    if (!ready) {
      pauseMedia(element);
    } else if (element.paused && timing) {
      const source = element.src;
      void element.play().catch((error: unknown) => {
        if (
          stage.contains(element) &&
          element.src === source &&
          !(error instanceof DOMException && error.name === "AbortError")
        ) {
          timing.fail();
        }
      });
    }
  }
  return ready;
}

function runFrames(
  session: PlaybackSession,
  root: HTMLElement,
  clock: Playhead,
  duration: number,
  now: number,
  firstAudio: HTMLMediaElement | undefined,
  output: AudioContext | undefined,
) {
  let last = now;
  let position = clock.getState();
  const start = position;
  let handle = 0;
  const fail = () => session.send({ type: "FAILED", frame: clock.getState() });
  function update(next = position) {
    const priming = session.priming();
    // Allow one video frame for decoder startup in addition to the device
    // queue. Without a latency reading, use the original start boundary.
    const latency = output?.outputLatency ?? 0;
    const lead = !priming && latency > 0 ? Math.min(fps / 2, latency * fps + 1) : 0;
    return sync(root, next, { priming, lead, fail });
  }
  function tick(time: number) {
    if (!session.active()) {
      return;
    }
    const elapsed = (Math.max(0, time - last) * fps) / 1000;
    last = time;
    let next = position + elapsed;
    if (session.priming() && firstAudio) {
      // Measure progress relative to the trimmed in-point. currentTime can
      // advance through a small buffer before the device presents a sample.
      const played =
        firstAudio.currentTime * fps +
        Number(firstAudio.dataset.start) -
        Number(firstAudio.dataset.offset) -
        start;
      session.send({
        type: "OUTPUT",
        now: time,
        paused: firstAudio.paused,
        ready:
          firstAudio.muted ||
          firstAudio.ended ||
          (!firstAudio.seeking && played >= 1 && output?.getOutputTimestamp().contextTime !== 0),
      });
      // Start at the cued picture while the first audio frame is audible.
      next = position;
    }
    if (update(next)) {
      position = next;
      const frame = Math.floor(next);
      if (frame >= duration) {
        clock.setState(duration - 1);
        session.send({ type: "ENDED" });
        return;
      }
      if (frame !== clock.getState()) {
        clock.setState(frame);
      }
    }
    if (session.active()) {
      handle = requestAnimationFrame(tick);
    }
  }
  const cue = () => update();
  cue();
  handle = requestAnimationFrame(tick);
  root.addEventListener("loadedmetadata", cue, true);
  return () => {
    cancelAnimationFrame(handle);
    void output?.close();
    root.removeEventListener("loadedmetadata", cue, true);
    root.querySelectorAll<HTMLMediaElement>("video,audio").forEach(pauseMedia);
  };
}

export function usePlaybackEngine(
  id: string,
  clock: Playhead,
  plan: ReturnType<typeof compile>,
  playing: boolean,
  stop: () => void,
) {
  const stage = useRef<HTMLDivElement>(null);
  const at = useStore(clock);
  const engine = useActorRef(playbackEngine);
  const generation = useSelector(engine, (state) => state.context.generation);
  const failed = useSelector(engine, (state) => state.matches("failed"));

  useLayoutEffect(() => {
    engine.send({ type: "RESET" });
  }, [engine, id, clock, plan]);

  useLayoutEffect(() => {
    const root = stage.current;
    if (!root) {
      return;
    }
    if (!playing) {
      const cue = () => sync(root, clock.getState());
      root.addEventListener("loadedmetadata", cue, true);
      return () => root.removeEventListener("loadedmetadata", cue, true);
    }
    const now = performance.now();
    const audible = Array.from(root.querySelectorAll<HTMLMediaElement>("video,audio")).filter(
      (element) => !element.muted,
    );
    const firstAudio = audible.find((element) => element.closest(active));
    engine.send({
      type: "START",
      now,
      prime: !!firstAudio,
      stop,
      run: (session) =>
        runFrames(
          session,
          root,
          clock,
          plan.duration,
          now,
          firstAudio,
          audible.length ? outputClock() : undefined,
        ),
    });
    return () => engine.send({ type: "CANCEL" });
  }, [id, clock, playing, plan, stop, generation, engine]);

  useLayoutEffect(() => {
    if (!playing && stage.current) {
      engine.send({ type: "CUE", frame: at });
      sync(stage.current, at);
    }
  }, [engine, playing, at, id, plan, generation]);

  function retry() {
    engine.send({ type: "RETRY", sourceFailed: !!stage.current && failedSource(stage.current) });
  }
  return { stage, at, generation, failed, retry };
}
