import { useState } from "react";
import { Film } from "lucide-react";
import { exportFrameRate, exportDimensions, exportResolution, sidecarFormat } from "./model";
import type { ExportOptions, ExportResolution } from "./model";
import type { VideoFormat } from "./video-export";

const labels = { srt: "SRT captions", vtt: "WebVTT captions", txt: "Plain text transcript" };

type Coverage = { done: number; total: number };
function captionMessage(coverage?: Coverage) {
  if (!coverage?.total) {
    return "For additional files, Whisper transcribes the finished audio on this device. This takes extra time.";
  }
  return coverage.done === coverage.total
    ? "Dialogue processed. Export reuses local timings when possible. Overlapping speech or missing cues require a pass on the finished mix."
    : "Transcript incomplete. For additional files, Whisper will transcribe the finished mix locally.";
}

export function ExportForm({
  corrected,
  coverage,
  portrait,
  preferredResolution,
  format: { resolution, fps },
  selectFormat,
  loading,
  audio,
  markers,
  submit,
  cancel,
}: {
  coverage?: Coverage;
  corrected?: boolean;
  portrait: boolean;
  preferredResolution: ExportResolution;
  format: VideoFormat;
  selectFormat: (change: Partial<VideoFormat>) => void;
  loading: boolean;
  audio: boolean;
  markers: boolean;
  submit: (options: ExportOptions, remember: boolean) => void;
  cancel: () => void;
}) {
  const [remember, setRemember] = useState(false);
  const [formats, setFormats] = useState<ExportOptions["formats"]>([]);
  const [useMarkers, setUseMarkers] = useState(false);
  const selectedFormats = new Set(formats);
  const all = selectedFormats.size === sidecarFormat.options.length;
  const fromMarkers = markers && (!audio || useMarkers);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        submit(
          { resolution, fps, formats, source: fromMarkers ? "markers" : "audio" },
          remember && resolution !== preferredResolution,
        );
      }}
    >
      <div className="flex items-center gap-2 font-medium">
        <Film size={16} /> MP4 video
      </div>
      <label className="mt-3">
        Resolution
        <select
          value={resolution}
          disabled={loading}
          onChange={(event) => {
            selectFormat({ resolution: exportResolution.parse(event.target.value) });
            setRemember(false);
          }}
        >
          {exportResolution.options.map((value) => {
            const { width, height } = exportDimensions(value, portrait);
            return (
              <option key={value} value={value}>
                {value} · {width} × {height}
                {value === preferredResolution ? " (default)" : ""}
              </option>
            );
          })}
        </select>
      </label>
      <label className="mt-3">
        Frame rate
        <select
          value={fps}
          onChange={(event) =>
            selectFormat({ fps: exportFrameRate.parse(Number(event.target.value)) })
          }
        >
          <option value={60}>60 fps (default)</option>
          <option value={30}>30 fps</option>
        </select>
      </label>
      {resolution !== preferredResolution && (
        <label className="cursor-pointer">
          <input
            type="checkbox"
            className="mr-2 align-middle"
            checked={remember}
            onChange={(event) => setRemember(event.target.checked)}
          />
          Make {resolution} my default for all projects
        </label>
      )}
      <p className="mt-2 mb-4 text-[var(--dim)]">
        Additional files use the same name and folder as the video.
      </p>
      <fieldset disabled={!audio && !markers}>
        <legend className="mb-2 w-full">
          <span className="flex items-center justify-between">
            Captions and transcript
            {(audio || markers) && (
              <button
                type="button"
                className="soft"
                onClick={() => setFormats(all ? [] : sidecarFormat.options)}
              >
                {all ? "Clear all" : "Select all"}
              </button>
            )}
          </span>
        </legend>
        {sidecarFormat.options.map((format) => (
          <label key={format} className="cursor-pointer">
            <input
              className="mr-2 align-middle"
              type="checkbox"
              checked={selectedFormats.has(format)}
              onChange={(event) =>
                setFormats(
                  event.target.checked
                    ? [...formats, format]
                    : formats.filter((value) => value !== format),
                )
              }
            />
            {labels[format]} (.{format})
          </label>
        ))}
      </fieldset>
      {formats.length > 0 && corrected && (
        <p>
          Spelling corrections apply to cached dialogue. Imported captions and fresh transcription
          of the finished mix use their own text.
        </p>
      )}
      {formats.length > 0 && audio && markers && (
        <label>
          Caption source
          <select
            value={fromMarkers ? "markers" : "audio"}
            onChange={(event) => setUseMarkers(event.target.value === "markers")}
          >
            <option value="audio">Transcribe video audio</option>
            <option value="markers">Imported transcript</option>
          </select>
        </label>
      )}
      <p className="text-[var(--dim)]" aria-live="polite">
        {fromMarkers
          ? "Uses the imported transcript at its original timeline times."
          : audio
            ? captionMessage(coverage)
            : "Add audio or import a timed transcript to include these files."}
      </p>
      <div className="mt-5 flex justify-end gap-2">
        <button type="button" className="soft" onClick={cancel}>
          Cancel
        </button>
        <button type="submit" className="primary" disabled={loading}>
          Choose location…
        </button>
      </div>
    </form>
  );
}
