import { z } from "zod";
import { assetSchema, projectSchema, systemCardStyle } from "./model.js";
import type { Clip, Project } from "./model.js";

const { id, frames } = assetSchema.shape;
const beat = z.string().trim().min(1).max(500).optional();
const shot = z.strictObject({
  assetId: id,
  offset: z.int().nonnegative().optional(),
  frames,
  fade: z.boolean().optional(),
  muted: z.boolean().optional(),
  beat,
});
const card = z.strictObject({ card: z.string().trim().min(1).max(120), frames, beat });

export const sequenceInput = z.strictObject({
  shots: z
    .array(z.union([shot, card]))
    .min(1)
    .max(24),
  voiceId: id.optional(),
  musicId: id.optional(),
});
export type Sequence = z.infer<typeof sequenceInput>;

// Only the in-app agent renders a review movie. Keep its render limits
// independent of the length of an editable cut assembled from local Media.
export const previewSequenceInput = sequenceInput.refine(
  ({ shots }) =>
    shots.every((s) => s.frames <= 300) && shots.reduce((total, s) => total + s.frames, 0) <= 1800,
);

// Reserve all existing IDs, even on replacement. A given snapshot and shot
// list produce the same references, independent of preview and apply time.
function sequenceIds(project: Project) {
  const used = new Set(
    [
      ...project.assets,
      ...(project.cards ?? []),
      ...project.clips,
      ...project.notes,
      ...project.markers,
    ].map((item) => item.id),
  );
  let index = 0;
  return () => {
    let candidate;
    do {
      candidate = "sequence-" + ++index;
    } while (used.has(candidate));
    return candidate;
  };
}

/** Construct a single validated edit. No media is rendered or written here. */
export function assembleSequence(project: Project, input: Sequence, replace: boolean): Project {
  const { shots, voiceId, musicId } = sequenceInput.parse(input);
  const nextId = sequenceIds(project);
  const clips = replace ? [] : project.clips.slice();
  const markers = replace ? [] : project.markers.slice();
  const start = clips.reduce((end, clip) => end + (clip.track === "video" ? clip.frames : 0), 0);
  let duration = 0;
  for (const item of shots) {
    const picture: Clip = {
      id: nextId(),
      track: "video",
      start: 0,
      layout: "fit",
      frames: item.frames,
      offset: 0,
      muted: false,
      fade: true,
    };
    clips.push(
      "card" in item
        ? { ...picture, card: item.card, cardStyle: project.cardDefaults ?? systemCardStyle }
        : {
            ...picture,
            asset: item.assetId,
            offset: item.offset ?? 0,
            muted: item.muted ?? false,
            fade: item.fade ?? false,
          },
    );
    if (item.beat) {
      markers.push({ id: nextId(), at: start + duration, kind: "beat", text: item.beat });
    }
    duration += item.frames;
  }
  frames.parse(start + duration);
  const media = new Map(project.assets.map((asset) => [asset.id, asset]));
  for (const [track, asset] of [
    ["voice", voiceId],
    ["music", musicId],
  ] as const) {
    if (!asset) {
      continue;
    }
    const source = media.get(asset);
    if (source?.kind !== "audio" || !source.audio || source.frames < duration) {
      throw Error("Choose an audio asset covering the entire sequence for " + track + ".");
    }
    clips.push({
      id: nextId(),
      asset,
      track,
      start,
      frames: duration,
      offset: 0,
      layout: "fit",
      fade: false,
      muted: false,
    });
  }
  return projectSchema.parse({
    ...project,
    clips,
    markers,
    notes: replace ? [] : project.notes,
  });
}
