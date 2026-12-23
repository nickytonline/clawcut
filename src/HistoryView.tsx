import { changes, time } from "./model";
import type { Project, Report } from "./model";
export function HistoryView({
  items,
  index,
  choose,
  id,
  p,
  reveal,
}: {
  items: Array<Report>;
  index: number;
  choose: (n: number) => void;
  id?: string;
  p: Project;
  reveal: (v: string) => void;
}) {
  const report = items[index];
  if (!report) {
    return <p>No exports yet.</p>;
  }
  const previous = items[index + 1];
  return (
    <>
      <select
        aria-label="Export version"
        value={index}
        onChange={(e) => choose(Number(e.target.value))}
      >
        {items.map((r, i) => (
          <option key={r.version} value={i}>
            {r.version} · {new Date(r.created).toLocaleString()}
          </option>
        ))}
      </select>
      {previous && (
        <p>
          Since {previous.version} · {changes(previous.project, report.project)}
        </p>
      )}
      <p>Since this export · {changes(report.project, p)}</p>
      {report.sidecars && (
        <p>
          {report.sidecars.formats.join(", ").toUpperCase()} ·{" "}
          {report.sidecars.source === "audio" ? "Local transcription" : "Imported transcript"}
        </p>
      )}
      {report.captionError && <p>MP4 only. {report.captionError}</p>}
      {report.checks.map((c) => (
        <p key={c}>{c}</p>
      ))}
      {report.beats.map((at, i) => {
        const src = "cut://" + id + "/exports/" + report.version + "/beat-" + i + ".jpg";
        return (
          <figure key={src}>
            <img src={src} alt={"Story beat at " + time(at)} />
            <figcaption>{time(at)}</figcaption>
          </figure>
        );
      })}
      <button type="button" className="primary" onClick={() => reveal(report.version)}>
        Show in folder
      </button>
    </>
  );
}
