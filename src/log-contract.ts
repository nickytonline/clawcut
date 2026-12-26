import { z } from "zod";

const entry = z.strictObject({
  session: z.string(),
  detailId: z.uuid().optional(),
  requestId: z.uuid().optional(),
  time: z.number(),
  source: z.string(),
  event: z.string(),
  message: z.string(),
  sandbox: z.string().optional(),
  operation: z.string().optional(),
  durationMs: z.number().optional(),
  reason: z.string().optional(),
  target: z.string().optional(),
  occurredAt: z.number().optional(),
});
export const snapshot = z.object({
  status: z.enum(["starting", "ready", "thinking", "unavailable"]),
  archiveFailed: z.boolean(),
  entries: entry.array().max(200),
});

export const privateText = z.union([
  z.strictObject({ prompt: z.string(), system: z.string().optional() }),
  z.strictObject({ response: z.string() }),
]);

export const nativeSnapshot = z.object({
  status: snapshot.shape.status,
  archiveFailed: z.boolean(),
  stream: z
    .object({
      sandbox: z.string(),
      live: z.boolean(),
      lines: z
        .array(
          z.object({
            id: z.uuid(),
            line: z.string(),
            denied: z.boolean(),
            explanation: z.string().optional(),
          }),
        )
        .max(200),
    })
    .optional(),
});
