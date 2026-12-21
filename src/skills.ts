import { z } from "zod";

export const skillFileBytes = 64 * 1024;
export const skillName = z
  .string()
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
// A recipe is data. The target clip is supplied at invocation, never by the file.
export const visualStep = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("layout"), layout: z.enum(["fit", "fill", "inset"]) }),
  z.strictObject({ op: z.literal("fade"), fade: z.boolean() }),
  z.strictObject({ op: z.literal("holdOpening"), frames: z.int().min(0).max(30) }),
]);
export const skillRecipe = z
  .strictObject({
    version: z.literal(1),
    steps: z.array(visualStep).min(1).max(3),
  })
  .refine(({ steps }) => new Set(steps.map((s) => s.op)).size === steps.length);
export type SkillRecipe = z.infer<typeof skillRecipe>;
export function recipeEdits(recipe: SkillRecipe, id: string) {
  return skillRecipe.parse(recipe).steps.map((step) => ({ ...step, id }));
}
export const skill = z.strictObject({
  name: skillName,
  description: z.string().trim().min(1).max(1024),
  instructions: z.string().trim().min(1).max(skillFileBytes),
  approved: z.boolean(),
  shared: z.literal(true).optional(),
  compatibility: z.string().trim().min(1).max(500).optional(),
  recipe: skillRecipe.optional(),
  builtIn: z.literal(true).optional(),
  automatic: z.boolean(),
  manualOnly: z.boolean(),
});
export const projectSkills = skill.array().max(24);
export type Skill = z.infer<typeof skill>;

const common = new Set(
  "about after agent and are can clip clips current for from how into its make please project selected that the this timeline use user using video want when with you your".split(
    " ",
  ),
);
function words(text: string) {
  return new Set(
    (text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter((word) => !common.has(word)),
  );
}

// Match locally before sending. Neither previous turns nor other skills enter
// the decision. Ties require an explicit command.
export function resolveSkill(skills: Array<Skill>, text: string) {
  const command = /^\/([\w-]+)(?:\s+|$)/.exec(text);
  if (command) {
    const selected = skills.find((item) => item.approved && item.name === command[1]);
    return { selected, explicit: true, question: text.slice(command[0].length).trim() };
  }
  const tokens = words(text);
  let selected: Skill | undefined;
  let best = 0;
  for (const item of skills) {
    if (!item.approved || !item.automatic || item.manualOnly) {
      continue;
    }
    const name = words(item.name);
    const terms = words(item.description);
    let score = 0;
    for (const token of tokens) {
      if (name.has(token)) {
        score += 2;
      } else if (terms.has(token)) {
        score += 1;
      }
    }
    if (score >= 2 && score >= best) {
      selected = score === best ? undefined : item;
      best = score;
    }
  }
  return { selected, explicit: false, question: text };
}

export const skillDraft = z.strictObject({
  name: skillName,
  description: z.string().trim().min(1).max(512),
  instructions: z.string().trim().min(1).max(6000),
});
export type SkillDraft = z.infer<typeof skillDraft>;

// Creating instructions never grants permission to perform the workflow.
export function requestsSkill(question = "") {
  const text = question.trim().toLowerCase();
  return (
    /^(?:(?:can|could|would|will) you )?(?:please )?(?:save|turn|convert|capture|create|generate|draft|write|make|package|build)\b.*\bskill\b/.test(
      text,
    ) && !/\b(?:do not|don['’]t|never|avoid|not|what if|instead of)\b/.test(text)
  );
}
