import { useState } from "react";
import { Film } from "lucide-react";
import { sidecarFormat } from "./model";
import type { ExportOptions } from "./model";

const labels = { srt: "SRT captions", vtt: "WebVTT captions", txt: "Plain text transcript" };

export function ExportForm({
  audio,
  markers,
  submit,
  cancel,
}: {
  audio: boolean;
  markers: boolean;
  submit: (options: ExportOptions) => void;
  cancel: () => void;
}) {
  const [formats, setFormats] = useState<ExportOptions["formats"]>([]);
  const [useMarkers, setUseMarkers] = useState(false);
  const all = formats.length === sidecarFormat.options.length;
  const fromMarkers = markers && (!audio || useMarkers);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        submit({ formats, source: fromMarkers ? "markers" : "audio" });
      }}
    >
      <div className="flex items-center gap-2 font-medium">
        <Film size={16} /> MP4 video
      </div>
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
              checked={formats.includes(format)}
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
            ? "For additional files, Whisper transcribes the finished audio on this device. This takes extra time."
            : "Add audio or import a timed transcript to include these files."}
      </p>
      <div className="mt-5 flex justify-end gap-2">
        <button type="button" className="soft" onClick={cancel}>
          Cancel
        </button>
        <button type="submit" className="primary">
          Choose location…
        </button>
      </div>
    </form>
  );
}
