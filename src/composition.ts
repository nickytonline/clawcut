import { z } from "zod";

const scene = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[^/\\\p{Cc}\p{Cf}]+$/u),
  caption: z
    .string()
    .trim()
    .max(120)
    .refine((value) => !/[\p{Cc}]/u.test(value.replaceAll("\n", "")))
    .optional(),
  narration: z
    .string()
    .trim()
    .max(180)
    .regex(/^[^<>\p{Cc}]*$/u)
    .optional(),
  frames: z.int().min(1).max(300),
});

// Only reviewed proposals may select Media. Keep automatic appends separate.
const mediaScene = scene
  .extend({
    assetId: z
      .string()
      .regex(/^[a-zA-Z0-9_-]{1,64}$/)
      .optional(),
    offset: z.int().nonnegative().optional(),
  })
  .refine((item) => item.offset === undefined || item.assetId !== undefined);

const scenes = <T extends typeof scene | typeof mediaScene>(item: T) =>
  z
    .array(item)
    .min(1)
    .max(10)
    .refine((list) => list.reduce((n, scene) => n + scene.frames, 0) <= 1800);

export const composition = z.strictObject({
  scenes: scenes(scene),
  audio: z.boolean(),
  script: z.string().trim().min(1).max(10_500),
});
export const mediaComposition = composition.extend({ scenes: scenes(mediaScene) });
export const compositionPreview = z.union([
  mediaComposition
    .omit({ script: true })
    .extend({ token: z.uuid(), reviewOnly: z.literal(true).optional() }),
  z.strictObject({
    token: z.uuid(),
    reviewOnly: z.literal(true),
    editable: z.literal(true),
    scenes: z
      .array(mediaScene.safeExtend({ beat: z.string().min(1).max(500).optional() }))
      .min(1)
      .max(24)
      .refine((list) => list.reduce((n, s) => n + s.frames, 0) <= 1800),
    voiceId: mediaScene.shape.assetId,
    musicId: mediaScene.shape.assetId,
    audio: z.boolean(),
  }),
]);
export type CompositionPreview = z.infer<typeof compositionPreview>;

export function validSceneSources(
  scenes: CompositionPreview["scenes"],
  assets: ReadonlyArray<{ id: string; kind: string; frames: number }>,
) {
  return scenes.every(({ assetId, offset, frames }) => {
    if (!assetId) {
      return offset === undefined;
    }
    const asset = assets.find((a) => a.id === assetId);
    return asset?.kind === "image"
      ? offset === undefined
      : asset?.kind === "video" && (offset ?? 0) + frames <= asset.frames;
  });
}

type Turn = { question: string; answer: string; review?: unknown; skillDraft?: unknown };
function command(text: string) {
  return text
    .trim()
    .toLowerCase()
    .replace(/^(?:please |go ahead and )+/, "")
    .replace(/[.!]+$/, "");
}
const followUp =
  /^(?:implement|build|make|render|generate|create|produce|animate|execute) (?:it|this|that|(?:(?:the|this|that|your) )?(?:plan|video|storyboard|concept|sequence|draft|cut))(?: now)?$/;

// Only an explicit instruction in the current message can replace a timeline.
// Page text, previous proposals, and model output never decide placement.
export function sequenceIntent(question: string) {
  const text = command(question)
    .replaceAll(/\s+/g, " ")
    .replace(/^(?:(?:can|could|would) you |please |go ahead and )+/, "");
  if (/^compose:\s*\S/.test(text)) {
    return "preview";
  }
  if (
    /\b(?:do not|don['’]t|never|what if|without (?:making|creating|rendering)|no edits|no changes)\b/.test(
      text,
    )
  ) {
    return;
  }
  const request = text.replace(
    /^(?:(?:(?:delete|remove|clear) (?:everything|all clips|(?:the |my )?timeline)|replace (?:the |my )?(?:timeline|current cut)|start (?:from scratch|over|fresh|again))\b[,.! ]+(?:(?:and |then |please )+)?)+/,
    "",
  );
  const creation = request.replace(/^preview (?:of )?/, "create ");
  if (
    !/^(?:create|make|build|generate|render|produce)\b.*\b(?:video|film|trailer|reel|motion graphics?|promo|animation)\b/.test(
      creation,
    ) ||
    /^(?:create|make|build|generate|render|produce) (?:this|that|my|the|our) (?:video|film|reel|animation)\b/.test(
      creation,
    ) ||
    /\b(?:selected|existing|image|photo|clip|footage|asset|timeline|card|effect|skill|plan|brief|script|storyboard|outline|ideas?|suggestions?|proposal|instead)\b/.test(
      creation,
    )
  ) {
    return;
  }
  if (/\b(?:preview|draft only|before applying|before adding)\b/.test(request)) {
    return "preview";
  }
  return request === text ? "append" : "replace";
}

// A prior answer supplies creative context only. Never look past a review or unrelated turn.
export function compositionBrief(question: string, history: Array<Turn>) {
  const text = command(question);
  if (sequenceIntent(question)) {
    return {};
  }
  if (
    followUp.test(text) ||
    /^turn (?:it|that|this|the plan|the storyboard) into a (?:video|film|reel|trailer)$/.test(text)
  ) {
    // Retrying a build that returned only prose can still refer to the last brief.
    let turn = history.at(-1);
    if (
      turn &&
      !turn.review &&
      followUp.test(command(turn.question)) &&
      !turn.answer.trim().endsWith("?")
    ) {
      turn = history.at(-2);
    }
    if (
      !turn ||
      turn.review ||
      turn.skillDraft ||
      !/\b(video|storyboard|film|motion graphics?|animation|trailer|reel|intro|outro|sequence|promo|short)\b/i.test(
        turn.question,
      )
    ) {
      return;
    }
    return { request: turn.question, proposal: turn.answer };
  }
}
