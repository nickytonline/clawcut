import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Pause, Play, StepBack, StepForward } from "lucide-react";
import { z } from "zod";
import { fps, time } from "./model";
import type { Project, Reply } from "./model";
import { Button } from "./ui";

export function OpeningComparison({
  session,
  project,
  clipId,
  frames,
  edits,
  request,
  onReady,
}: {
  session: string;
  project: Project;
  clipId: string;
  frames?: number;
  edits?: Reply["edits"];
  request?: string;
  onReady?: (ready: boolean) => void;
}) {
  const [start, setStart] = useState(0);
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(0.25);
  const preview = useQuery({
    queryKey: ["openingComparison", session, project, clipId, frames, edits, request, start],
    queryFn: async () =>
      z
        .array(z.string().max(600_000).base64())
        .min(1)
        .max(40)
        .parse(
          frames === undefined
            ? await window.desktop.invoke("compareClip", {
                id: session,
                project,
                clipId,
                edits,
                request,
                start,
              })
            : await window.desktop.invoke("compareOpening", {
                id: session,
                project,
                clipId,
                frames,
              }),
        ),
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
  const count = preview.data?.length ?? 0;
  useEffect(() => {
    onReady?.(count > 0);
  }, [onReady, count]);
  useEffect(() => {
    if (!playing || !count) {
      return;
    }
    const timer = window.setInterval(() => setIndex((i) => (i + 1) % count), 1000 / (speed * fps));
    return () => window.clearInterval(timer);
  }, [playing, count, speed]);
  function seek(frame: number) {
    setPlaying(false);
    setIndex(frame);
  }
  const clip = project.clips.find((c) => c.id === clipId);
  const asset = project.assets.find((a) => a.id === clip?.asset);
  function page(n: number) {
    seek(0);
    setStart(n);
  }
  const description = request
    ? "Custom edit · 720p"
    : edits
        ?.map((e) =>
          e.op === "layout"
            ? "Layout · " + e.layout
            : e.op === "fade"
              ? e.fade
                ? "Fade on"
                : "Fade off"
              : e.op === "holdOpening"
                ? "Hold · " + e.frames + " frames"
                : e.op,
        )
        .join(" · ");
  return (
    <section
      className="opening-comparison"
      aria-label={frames === undefined ? "Clip comparison" : "Opening comparison"}
    >
      <p className="mb-3 truncate text-sm text-zinc-300">
        {asset?.name} ·{" "}
        {frames === undefined
          ? description
          : frames
            ? "Hold frame " + frames + " for " + Number((frames / fps).toFixed(3)) + " s"
            : "Restore original opening"}
      </p>
      {preview.isError ? (
        <p role="alert">
          Couldn’t render the comparison.{" "}
          <button type="button" className="soft" onClick={() => void preview.refetch()}>
            Retry
          </button>
        </p>
      ) : !preview.data ? (
        <p role="status">Preparing both versions…</p>
      ) : (
        <>
          <div className="grid grid-cols-2 text-center text-sm font-semibold">
            <span>Before</span>
            <span className="text-[#ffac9f]">After</span>
          </div>
          <div className="my-2 grid place-items-center bg-black">
            <img
              className="max-h-[45vh] w-full object-contain"
              alt={"Before and after at clip frame " + (start + index)}
              src={"data:image/jpeg;base64," + preview.data[index]}
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              label="Previous comparison frame"
              onClick={() => seek(Math.max(index - 1, 0))}
              disabled={!index}
            >
              <StepBack />
            </Button>
            <Button
              label={playing ? "Pause comparison" : "Play comparison"}
              onClick={() => setPlaying(!playing)}
            >
              {playing ? <Pause /> : <Play />}
            </Button>
            <Button
              label="Next comparison frame"
              onClick={() => seek(Math.min(index + 1, count - 1))}
              disabled={index === count - 1}
            >
              <StepForward />
            </Button>
            <input
              className="min-w-16 flex-1 accent-[#ff806f]"
              type="range"
              aria-label="Comparison frame"
              min={0}
              max={count - 1}
              value={index}
              onChange={(e) => seek(Number(e.target.value))}
            />
            <output className="font-mono text-xs">{time(start + index)}</output>
            <select
              aria-label="Comparison speed"
              value={speed}
              onChange={(e) => setSpeed(Number(e.target.value))}
            >
              {[0.25, 0.5, 1].map((n) => (
                <option key={n} value={n}>
                  {n}×
                </option>
              ))}
            </select>
          </div>
          {frames === undefined && clip && (start > 0 || count < clip.frames) && (
            <div className="mt-3 flex items-center justify-between gap-2 text-sm">
              <button
                type="button"
                className="soft"
                disabled={!start}
                onClick={() => page(Math.max(0, start - 30))}
              >
                Previous second
              </button>
              <span>
                Frames {start}–{start + count - 1} of {clip.frames}
              </span>
              <button
                type="button"
                className="soft"
                disabled={start + count >= clip.frames}
                onClick={() => page(start + 30)}
              >
                Next second
              </button>
            </div>
          )}
        </>
      )}
      <p className="mt-2 text-xs text-zinc-400">
        Silent preview · The original sound and clip duration stay unchanged.
      </p>
    </section>
  );
}
