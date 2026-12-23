import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useStore } from "zustand";
import type { StoreApi } from "zustand";
import { z } from "zod";
import { useMachine } from "@xstate/react";
import { previewSource } from "./preview-source";
import { audioRows } from "./audio";
import { fps, time } from "./model";
import type { CardStyle, compile } from "./model";

type Plan = ReturnType<typeof compile>;
type Item = Plan["clips"][number];
export type Playhead = StoreApi<number>;

export function Timecode({ clock }: { clock: Playhead }) {
  return time(useStore(clock));
}

// Only mount the current and next source on each track. Keep the same
// element across a cut so Chromium can use the already decoded first frame.
function upcoming(track: Array<Item>, at: number) {
  const index = track.findIndex((c) => c.start + c.frames > at);
  if (index < 0) {
    return [];
  }
  return track.slice(index, index + (track[index].start > at ? 1 : 2));
}

export function clipOpacity(clip: Item, elapsed: number) {
  const { frames, fade } = clip;
  if (!fade || frames < 4) {
    return 1;
  }
  const { fadeFrames = 9, leadFrames = 0, tailFrames = 0 } = clip.cardTiming ?? {};
  const count = Math.min(fadeFrames, Math.floor(frames / 2));
  const limit = Math.max(0, Math.floor((frames - 1) / 2) - count);
  return Math.min(
    1,
    fade === "out" ? 1 : Math.max(0, elapsed - Math.min(limit, leadFrames)) / count,
    fade === "in" ? 1 : Math.max(0, frames - elapsed - Math.min(limit, tailFrames)) / count,
  );
}

export function Title({
  id,
  text,
  subtitle,
  portrait,
  cardStyle,
  drafting,
}: {
  id: string;
  text: string;
  subtitle?: string;
  portrait: boolean;
  cardStyle?: CardStyle;
  drafting?: boolean;
}) {
  const card = useQuery({
    queryKey: ["previewCard", id, text, subtitle, portrait, cardStyle],
    staleTime: Infinity,
    placeholderData: drafting ? (previous) => previous : undefined,
    networkMode: "always",
    retry: false,
    queryFn: async () =>
      z
        .base64()
        .parse(
          await window.desktop.invoke("previewCard", { id, text, subtitle, portrait, cardStyle }),
        ),
  });
  if (card.isPending) {
    return <span data-loading />;
  }
  if (card.isError) {
    return <span data-failed />;
  }
  return (
    <img
      alt={[text, subtitle].filter(Boolean).join(" — ")}
      src={"data:image/png;base64," + card.data}
    />
  );
}

function Source({
  id,
  clip,
  at,
  muted,
  portrait,
}: {
  id: string;
  clip: Item;
  at: number;
  muted: boolean;
  portrait: boolean;
}) {
  const container = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = container.current;
    return () => node?.querySelectorAll<HTMLMediaElement>("video,audio").forEach(pause);
  }, []);
  const [source, send] = useMachine(previewSource);
  const proxy = clip.kind !== "image" && !source.matches("original");
  const active = at >= clip.start;
  const elapsed = Math.max(0, at - clip.start);
  const opacity = clipOpacity(clip, elapsed);
  const src = "cut://" + id + "/" + (proxy ? clip.path?.replace("media/", "proxy/") : clip.path);
  const audio = clip.track !== "video";
  const hold = clip.openingHold ?? 0;
  const sound = !muted && !!clip.audio;
  const media = {
    src,
    preload: "auto",
    muted: !sound,
    "data-start": clip.start,
    "data-track": clip.track,
    "data-offset": clip.offset,
    "data-end": clip.start + clip.frames,
    onError: () => send({ type: proxy ? "PROXY_ERROR" : "SOURCE_ERROR" }),
    onLoadedData: () => {
      if (proxy) {
        send({ type: "PROXY_READY" });
      }
    },
  };
  return (
    <div
      ref={container}
      className={"source " + clip.layout}
      data-active={active}
      data-preparing={source.matches("preparing") || undefined}
      data-failed={source.matches("failed") || undefined}
      aria-hidden={!active}
      style={{ opacity, visibility: active ? "visible" : "hidden" }}
    >
      {clip.card ? (
        <Title
          id={id}
          text={clip.card}
          subtitle={clip.subtitle}
          portrait={portrait}
          cardStyle={clip.cardStyle}
        />
      ) : clip.kind === "image" ? (
        <img alt="" src={src} onError={() => send({ type: "IMAGE_ERROR" })} />
      ) : audio ? (
        <audio {...media} data-volume={clip.track === "music" ? 0.18 : 1} />
      ) : (
        <>
          <video {...media} muted={!sound || !!hold} data-hold={hold} playsInline />
          {hold > 0 && clip.audio && <audio {...media} />}
        </>
      )}
    </div>
  );
}

function pause(element: HTMLMediaElement) {
  if (!element.paused) {
    element.pause();
  }
}

// A newly started decoder can report the same currentTime for hundreds of
// milliseconds on a buffered output device. Prime once, then use elapsed time
// across cuts. No media element can rewind or jump the running timeline.
type Timing = { priming: boolean; lead: number };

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

// Seek exactly when paused or cueing a source. Leave running decoders alone
// unless they drift more than two frames from the clock.
function sync(stage: HTMLElement, at: number, playing: boolean, fail: () => void, timing?: Timing) {
  const active = '[data-active="true"]';
  if (stage.querySelector(active + "[data-failed], " + active + " [data-failed]")) {
    fail();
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
      pause(element);
      continue;
    }
    const elapsed = at - Number(start);
    const held = Number(hold ?? 0);
    const audio = element.tagName === "AUDIO";
    const audible = !element.muted;
    const lead = audible ? (timing?.lead ?? 0) : 0;
    const run = playing && elapsed >= held - lead && (audible || !timing?.priming);
    // A follower can finish just before the clock reaches the cut. Don't
    // seek back and replay its last frame while the other tracks finish.
    if (run && element.ended) {
      continue;
    }
    if (!run) {
      pause(element);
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
      pause(element);
    } else if (element.paused) {
      void element.play().catch((error: unknown) => {
        if (
          element.isConnected &&
          !(error instanceof DOMException && error.name === "AbortError")
        ) {
          fail();
        }
      });
    }
  }
  return ready;
}

export function TimelinePreview({
  id,
  plan,
  playing,
  muted,
  clock,
  stop,
}: {
  id: string;
  plan: Plan;
  playing: boolean;
  muted: boolean;
  clock: Playhead;
  stop: () => void;
}) {
  const stage = useRef<HTMLDivElement>(null);
  const at = useStore(clock);
  const [retry, restart] = useState(0);
  const [errorAt, setErrorAt] = useState<number>();
  const tracks = useMemo(
    () => [
      ...["video", "voice", "music"].map((track) =>
        plan.clips
          .filter(
            (c) => c.track === track && (track === "video" || c.audio) && c.start < plan.duration,
          )
          .sort((a, b) => a.start - b.start),
      ),
      ...audioRows(plan.clips.filter((c) => c.audio && c.start < plan.duration)),
    ],
    [plan],
  );

  useLayoutEffect(() => {
    const root = stage.current;
    if (!root) {
      return;
    }
    let last = performance.now();
    let position = clock.getState();
    const start = position;
    const audible = Array.from(root.querySelectorAll<HTMLMediaElement>("video,audio")).filter(
      (element) => !element.muted,
    );
    const firstAudio = audible.find((element) => element.closest('[data-active="true"]'));
    const timing: Timing = { priming: playing && !!firstAudio, lead: 0 };
    const output = playing && audible.length ? outputClock() : undefined;
    let started = last;
    let handle = 0;
    const fail = () => {
      stop();
      setErrorAt(clock.getState());
    };
    const update = () => sync(root, playing ? position : clock.getState(), playing, fail, timing);
    const tick = (now: number) => {
      const elapsed = (Math.max(0, now - last) * fps) / 1000;
      last = now;
      let next = position + elapsed;
      if (timing.priming && firstAudio) {
        if (firstAudio.paused && !firstAudio.ended) {
          started = now;
        }
        const played =
          firstAudio.currentTime * fps +
          Number(firstAudio.dataset.start) -
          Number(firstAudio.dataset.offset) -
          start;
        // Bound the wait for a stalled output device. When playback starts
        // mid-clip, measure progress relative to the actual trimmed in-point.
        // currentTime can advance through a small decoded buffer before
        // the output device has actually presented its first sample.
        const pending =
          firstAudio.seeking || played < 1 || output?.getOutputTimestamp().contextTime === 0;
        if (!firstAudio.muted && !firstAudio.ended && pending && now - started < 1000) {
          update();
          handle = requestAnimationFrame(tick);
          return;
        }
        timing.priming = false;
        // Start at the cued picture while the first audio frame is audible.
        next = position;
      }
      // Allow one video frame for decoder startup in addition to the device
      // queue. Without a latency reading, use the original start boundary.
      const latency = output?.outputLatency ?? 0;
      timing.lead = latency > 0 ? Math.min(fps / 2, latency * fps + 1) : 0;
      const frame = Math.floor(next);
      if (sync(root, next, playing, fail, timing)) {
        position = next;
        if (frame >= plan.duration) {
          clock.setState(plan.duration - 1);
          stop();
          return;
        }
        if (frame !== clock.getState()) {
          clock.setState(frame);
        }
      }
      handle = requestAnimationFrame(tick);
    };
    update();
    if (playing) {
      handle = requestAnimationFrame(tick);
    }
    root.addEventListener("loadedmetadata", update, true);
    return () => {
      cancelAnimationFrame(handle);
      void output?.close();
      root.removeEventListener("loadedmetadata", update, true);
      root.querySelectorAll<HTMLMediaElement>("video,audio").forEach(pause);
    };
  }, [clock, playing, plan, stop, retry]);

  useLayoutEffect(() => {
    if (!playing && stage.current) {
      sync(stage.current, at, false, () => setErrorAt(at));
    }
  }, [playing, at, stop]);

  const portrait = plan.width < plan.height;
  return (
    <div ref={stage} className={"preview-canvas" + (portrait ? " portrait" : "")}>
      {tracks
        .flatMap((track) => upcoming(track, at))
        .map((clip) => (
          <Source
            key={retry + ":" + clip.id + ":" + clip.path}
            id={id}
            clip={clip}
            at={at}
            muted={muted}
            portrait={portrait}
          />
        ))}
      <span role="status" className="preparing-source">
        Preparing playback copy…
      </span>
      <button
        type="button"
        className="retry-preview"
        data-error={errorAt === at || undefined}
        onClick={() => {
          setErrorAt(undefined);
          restart((n) => n + 1);
        }}
      >
        Preview unavailable. Retry
      </button>
    </div>
  );
}
