import { z } from "zod";
import { assetSchema, projectSchema, changeCut } from "./model.js";
import type { Project } from "./model.js";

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

export function assembleSequence(project: Project, input: Sequence, replace: boolean): Project {
  const sequence = sequenceInput.parse(input);
  return projectSchema.parse(changeCut(project, { op: "sequence", sequence, replace }));
}
