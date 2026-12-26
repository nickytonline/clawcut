import { z } from "zod";

export const filmId = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/);
export const filmInput = z.strictObject({ film: filmId });
export const renderInput = filmInput.extend({
  start: z.int().min(0).max(216_000).optional(),
  frames: z
    .int()
    .min(1)
    .max(300)
    .optional()
    .describe("Omit for a still. Otherwise render this many frames starting at start."),
  controls: z
    .array(
      z.strictObject({
        name: z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_.-]{0,63}$/),
        value: z.union([
          z.number(),
          z.boolean(),
          z
            .string()
            .max(160)
            .regex(/^[^/\\:\p{Cc}\p{Cf}]*$/u),
        ]),
      }),
    )
    .max(16)
    .optional(),
});
export const renderResult = z.strictObject({
  file: z.string().regex(/^[0-9a-f-]{36}\.(png|mp4)$/),
  frames: z.int().positive(),
  fps: z.int().positive(),
  width: z.int().positive(),
  height: z.int().positive(),
});
