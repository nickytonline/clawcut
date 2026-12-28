import type { CompositionPreview } from "./composition";
import type { Project } from "./model";
import { fps } from "./model";

export function CompositionReview({
  session,
  preview,
  project,
  disabled,
  apply,
}: {
  session: string;
  preview: CompositionPreview;
  project: Project;
  disabled: boolean;
  apply: (replace: boolean) => void;
}) {
  const frames = preview.scenes.reduce((total, scene) => total + scene.frames, 0);
  const existing = !!(project.clips.length || project.notes.length || project.markers.length);
  const tracks = [];
  if ("voiceId" in preview && preview.voiceId) {
    tracks.push("Voice track · " + project.assets.find((a) => a.id === preview.voiceId)?.name);
  }
  if ("musicId" in preview && preview.musicId) {
    tracks.push("Music track · " + project.assets.find((a) => a.id === preview.musicId)?.name);
  }
  return (
    <>
      <video
        controls
        playsInline
        className="max-h-[45vh] w-full bg-black"
        style={{ aspectRatio: project.portrait ? "9 / 16" : "16 / 9" }}
        aria-label="Sequence preview"
        src={`cut://${session}/animation/${preview.token}.mp4`}
      />
      <p className="my-2 text-sm">
        {Number((frames / fps).toFixed(2))}s · {preview.scenes.length}{" "}
        {preview.scenes.length === 1 ? "clip" : "clips"} ·{" "}
        {tracks.length ? tracks.join(" · ") : preview.audio ? "Embedded audio" : "Silent"}
      </p>
      <ol className="mb-3 text-xs text-(--secondary)">
        {preview.scenes.map((scene, i) => (
          <li className="flex justify-between gap-2" key={preview.token + ":" + i}>
            <span className="break-all">
              {i + 1}. {scene.name}
              {"beat" in scene && scene.beat && <> · Story beat · {scene.beat}</>}
            </span>
            <span>{Number((scene.frames / fps).toFixed(2))}s</span>
          </li>
        ))}
      </ol>
      {existing && (
        <p className="my-2 text-sm">
          Replacing clears all tracks, notes and markers. Original files stay in Media. You can undo
          either edit.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {project.clips.length + preview.scenes.length + tracks.length <= 500 && (
          <button
            type="button"
            className="primary"
            disabled={disabled}
            onClick={() => apply(false)}
          >
            {existing ? "Append to timeline" : "Add to timeline"}
          </button>
        )}
        {existing && (
          <button type="button" className="soft" disabled={disabled} onClick={() => apply(true)}>
            Replace timeline
          </button>
        )}
      </div>
    </>
  );
}
