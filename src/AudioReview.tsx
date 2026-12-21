import { planAudio } from "./audio";
import { compile, time } from "./model";
import type { Project, Extraction } from "./model";

export function AudioReview({ project, input }: { project: Project; input: Extraction }) {
  const plan = planAudio(project, input);
  return (
    <div className="my-2 text-sm">
      <p>{plan.message}</p>
      <p>
        Stream {plan.stream + 1} · {plan.sources.size} new WAV assets. Embedded sound will be muted.
      </p>
      <ul className="max-h-40 overflow-auto">
        {compile(project)
          .clips.filter((c) => plan.eligible.includes(c.id))
          .map((c) => (
            <li key={c.id} className="wrap-anywhere">
              {time(c.start)} · {project.assets.find((a) => a.id === c.asset)?.name}
            </li>
          ))}
      </ul>
    </div>
  );
}
