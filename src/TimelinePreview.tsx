import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { useStore } from "zustand";
import { pauseMedia, usePlaybackEngine } from "./usePlaybackEngine";
import type { Playhead } from "./usePlaybackEngine";
import { z } from "zod";
import { useMachine } from "@xstate/react";
import type { EventFrom } from "xstate";
import { previewSource } from "./preview-source";
import { clipOpacity, previewTracks } from "./preview-tracks";
import { time } from "./model";
import { attachCaptions, previewCaptions } from "./preview-captions";
import type { Caption } from "./preview-captions";
import type { CardStyle, Project, compile } from "./model";

type Plan = ReturnType<typeof compile>;
type Item = Plan["clips"][number];
export type { Playhead };

export function Timecode({ clock }: { clock: Playhead }) {
  return <>{time(useStore(clock))}</>;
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

function Players({
  clip,
  captions,
  src,
  muted,
  proxy,
  send,
}: {
  clip: Item;
  captions: Array<Caption>;
  src: string;
  muted: boolean;
  proxy: boolean;
  send: (event: EventFrom<typeof previewSource>) => void;
}) {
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
  const bindCaptions = useCallback(
    (node: HTMLTrackElement | null) => attachCaptions(node, clip, captions),
    [clip, captions],
  );
  if (audio) {
    return (
      <audio {...media} data-volume={clip.track === "music" ? 0.18 : 1}>
        {captions.length > 0 && (
          <track kind="captions" label="Imported transcript" ref={bindCaptions} />
        )}
      </audio>
    );
  }
  return (
    <>
      <video {...media} muted={!sound || !!hold} data-hold={hold} playsInline>
        {captions.length > 0 && (
          <track kind="captions" label="Imported transcript" ref={bindCaptions} />
        )}
      </video>
      {hold > 0 && clip.audio && (
        <audio {...media}>
          {captions.length > 0 && (
            <track kind="captions" label="Imported transcript" ref={bindCaptions} />
          )}
        </audio>
      )}
    </>
  );
}

function Source({
  id,
  clip,
  captions,
  at,
  muted,
  portrait,
}: {
  id: string;
  clip: Item;
  captions: Array<Caption>;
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
  let content;
  if (clip.card) {
    content = (
      <Title
        id={id}
        text={clip.card}
        subtitle={clip.subtitle}
        portrait={portrait}
        cardStyle={clip.cardStyle}
      />
    );
  } else if (clip.kind === "image") {
    content = <img alt="" src={src} onError={() => send({ type: "IMAGE_ERROR" })} />;
  } else {
    content = (
      <Players clip={clip} captions={captions} src={src} muted={muted} proxy={proxy} send={send} />
    );
  }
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
      {content}
    </div>
  );
}

export function TimelinePreview({
  id,
  plan,
  markers,
  showCaptions,
  playing,
  muted,
  clock,
  stop,
}: {
  id: string;
  plan: Plan;
  markers?: Project["markers"];
  showCaptions?: boolean;
  playing: boolean;
  muted: boolean;
  clock: Playhead;
  stop: () => void;
}) {
  const { stage, at, generation, failed, retry } = usePlaybackEngine(
    id,
    clock,
    plan,
    playing,
    stop,
  );
  const tracks = useMemo(() => previewTracks(plan), [plan]);

  const captions = useMemo(
    () => previewCaptions(markers ?? [], plan.duration),
    [markers, plan.duration],
  );
  const caption = showCaptions && captions.find((cue) => at >= cue.start && at < cue.end);

  const portrait = plan.width < plan.height;
  return (
    <div ref={stage} className={"preview-canvas" + (portrait ? " portrait" : "")}>
      {tracks
        .flatMap((track) => upcoming(track, at))
        .map((clip) => (
          <Source
            key={id + ":" + generation + ":" + clip.id + ":" + clip.path}
            id={id}
            clip={clip}
            captions={captions}
            at={at}
            muted={muted}
            portrait={portrait}
          />
        ))}
      {caption && (
        <span className="absolute bottom-[6%] max-w-[90%] rounded bg-black/90 px-2 text-center text-white wrap-anywhere">
          {caption.text}
        </span>
      )}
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
