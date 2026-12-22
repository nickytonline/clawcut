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
      <p className="mb-3 truncate text-sm text-(--secondary)">
        {asset?.name} ·{" "}
        {frames === undefined
          ? description
          : frames
            ? "Hold frame " + frames + " for " + Number((frames / fps).toFixed(3)) + " s"
            : "Restore original opening"}
      </p>
      <div className="grid grid-cols-2 text-center text-sm font-semibold">
        <span>Before</span>
        <span className="text-(--change)">After</span>
      </div>
      <div
        className="relative my-2 grid max-h-[45vh] w-full place-items-center bg-black"
        // Each comparison frame contains two project-sized images side by side.
        style={{ aspectRatio: project.portrait ? "9 / 8" : "32 / 9" }}
      >
        {preview.isError ? (
          <p role="alert" className="text-white">
            Couldn’t render the comparison.{" "}
            <button type="button" className="soft" onClick={() => void preview.refetch()}>
              Retry
            </button>
          </p>
        ) : !preview.data ? (
          <p role="status" className="text-white">
            Preparing both versions…
          </p>
        ) : (
          <img
            className="absolute inset-0 h-full w-full object-contain"
            alt={"Before and after at clip frame " + (start + index)}
            src={"data:image/jpeg;base64," + preview.data[index]}
          />
        )}
      </div>
      <fieldset disabled={!count} className="flex min-w-0 flex-wrap items-center gap-2">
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
          disabled={index + 1 >= count}
        >
          <StepForward />
        </Button>
        <input
          className="min-w-16 flex-1 accent-(--accent)"
          type="range"
          aria-label="Comparison frame"
          min={0}
          max={Math.max(0, count - 1)}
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
      </fieldset>
      {frames === undefined && clip && clip.frames > fps && (
        <div className="mt-3 flex items-center justify-between gap-2 text-sm">
          <button
            type="button"
            className="soft"
            disabled={!count || !start}
            onClick={() => page(Math.max(0, start - fps))}
          >
            Previous second
          </button>
          <span>
            Frames {start}–{Math.min(start + fps, clip.frames) - 1} of {clip.frames}
          </span>
          <button
            type="button"
            className="soft"
            disabled={!count || start + fps >= clip.frames}
            onClick={() => page(start + fps)}
          >
            Next second
          </button>
        </div>
      )}
      <p className="mt-2 text-xs text-(--dim)">
        Silent preview · The original sound and clip duration stay unchanged.
      </p>
    </section>
  );
}
