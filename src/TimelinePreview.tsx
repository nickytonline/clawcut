import { useLayoutEffect, useMemo, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { useStore } from "zustand";
import { pauseMedia, usePlaybackEngine } from "./usePlaybackEngine";
import type { Playhead } from "./usePlaybackEngine";
import { z } from "zod";
import { useMachine } from "@xstate/react";
import { previewSource } from "./preview-source";
import { audioRows } from "./audio";
import { time } from "./model";
import type { CardStyle, compile } from "./model";

type Plan = ReturnType<typeof compile>;
type Item = Plan["clips"][number];
export type { Playhead };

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
    return () => node?.querySelectorAll<HTMLMediaElement>("video,audio").forEach(pauseMedia);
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
  const { stage, at, generation, failed, retry } = usePlaybackEngine(clock, plan, playing, stop);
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

  const portrait = plan.width < plan.height;
  return (
    <div ref={stage} className={"preview-canvas" + (portrait ? " portrait" : "")}>
      {tracks
        .flatMap((track) => upcoming(track, at))
        .map((clip) => (
          <Source
            key={generation + ":" + clip.id + ":" + clip.path}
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
        data-error={failed || undefined}
        onClick={retry}
      >
        Preview unavailable. Retry
      </button>
    </div>
  );
}
