import { timelineCuts } from "./timeline-cuts";
import { planAudio } from "./audio";
import { validSceneSources } from "./composition";
import { assembleSequence } from "./sequence";
import type { Review } from "./mcp-review";
import {
  cardDurationWarning,
  captionSources,
  compile,
  defaultCaptionSource,
  defaultExportFps,
  prepareReply,
  validAction,
} from "./model";
import type { ExportResolution, Project } from "./model";

type Prepared =
  | { item: Review; skipped?: Pick<ReturnType<typeof planAudio>, "silent" | "duplicates"> }
  | { reply: object };

// Resolve against the revision being reviewed, including the effective export
// settings, normalized edits and any warnings that require explicit approval.
export function prepareMcpReview(
  project: Project,
  preferredResolution: ExportResolution,
  item: Review,
): Prepared {
  const { call } = item;
  switch (call.name) {
    case "export_video": {
      const plan = compile(project);
      if (!plan.duration) {
        return { reply: { error: "empty" } };
      }
      const sources = captionSources(project, plan);
      const {
        formats = [],
        fps = defaultExportFps,
        resolution = preferredResolution,
        source = defaultCaptionSource(sources),
      } = call.arguments;
      if (formats.length && !sources[source]) {
        return { reply: { error: "captions" } };
      }
      return { item: { ...item, options: { formats, resolution, fps, source } } };
    }
    case "propose_sequence":
      return { item: { ...item, next: assembleSequence(project, call.arguments, false) } };
    case "propose_composition":
      if (!validSceneSources(call.arguments.scenes, project.assets)) {
        return { reply: { error: "source" } };
      }
      if (project.assets.length + call.arguments.scenes.length > 500) {
        return { reply: { error: true } };
      }
      break;
    case "propose_clip_edit": {
      const clip = compile(project).clips.find((c) => c.id === call.arguments.clipId);
      if (
        !clip ||
        (clip.kind !== "image" && clip.kind !== "video") ||
        clip.frames > 300 ||
        project.assets.length >= 500
      ) {
        return { reply: { error: true } };
      }
      break;
    }
    case "extract_audio": {
      const { eligible, silent, duplicates } = planAudio(project, call.arguments);
      const skipped = { silent, duplicates };
      return eligible.length ? { item, skipped } : { reply: { status: "unchanged", skipped } };
    }
    case "propose_edits": {
      const proposal = prepareReply(project, { answer: "Review", edits: call.arguments.edits });
      if (!proposal.changes.length) {
        return { reply: { error: true } };
      }
      const { next } = proposal;
      const edits = proposal.response.edits.filter((e) => e.op !== "insert");
      const warning = cardDurationWarning(project, next, edits);
      return { item: { ...item, next, warning, call: { ...call, arguments: { edits } } } };
    }
    case "clear_annotations":
      if (!project.notes.length && !project.markers.length) {
        return { reply: { error: true } };
      }
      return { item: { ...item, next: { ...project, notes: [], markers: [] } } };
    case "request_action":
      if (
        !validAction(project, call.arguments) ||
        (call.arguments.action === "timelineCuts" &&
          !timelineCuts(project, compile(project)).length)
      ) {
        return { reply: { error: true } };
      }
      break;
    case "review_upload":
      if (project.assets.length >= 500) {
        return { reply: { error: true } };
      }
      break;
    case "allow_domain":
    case "set_theme":
      break;
  }
  return { item };
}
