import { z } from "zod";
import { exportDimensions, exportFrameRate, exportResolution } from "../out/model.js";

export const videoFormat = z.strictObject({ resolution: exportResolution, fps: exportFrameRate });
export const stateInput = z.strictObject({
  prepareVideo: videoFormat
    .partial()
    .optional()
    .describe(
      "For a new video only. Pass {} to prompt for resolution and fps, or supply just the choices the person has already made. Omit for ordinary reads.",
    ),
});

export function targetFor({ resolution, fps }, portrait, source) {
  return { source, resolution, ...exportDimensions(resolution, portrait), fps };
}

// MCP form enums are strings. Only the form boundary converts fps to a number.
const rates = [...exportFrameRate.values].map(String);
const formFields = z.strictObject({
  resolution: exportResolution,
  fps: z.enum(rates).transform(Number),
});

export function suggestedTarget(format, portrait, choices = {}) {
  const target = targetFor({ ...format, ...choices }, portrait, format.source);
  const { resolution, width, height, fps } = target;
  const size = `${resolution} (${width} × ${height})`;
  const question = choices.resolution
    ? `Build this ${size} video at ${fps} fps, or use a different frame rate?`
    : choices.fps
      ? `Build this ${fps} fps video at ${size}, or use a different resolution?`
      : `Build this video at ${size} and ${fps} fps, or use a different resolution or frame rate?`;
  return { ...target, question };
}

export function formatForm(target, choices) {
  const properties = {};
  if (!choices.resolution) {
    properties.resolution = {
      type: "string",
      title: "Resolution",
      enum: exportResolution.options,
      default: target.resolution,
    };
  }
  if (!choices.fps) {
    properties.fps = {
      type: "string",
      title: "Frame rate (fps)",
      enum: rates,
      default: String(target.fps),
    };
  }
  return {
    mode: "form",
    message: target.question,
    requestedSchema: { type: "object", properties, required: Object.keys(properties) },
  };
}

export function parseFormatAnswer(choices, answer) {
  const fields = formFields.omit({
    ...(choices.resolution ? { resolution: true } : null),
    ...(choices.fps ? { fps: true } : null),
  });
  return z
    .union([
      z.object({ action: z.literal("accept"), content: fields }),
      z.object({ action: z.enum(["decline", "cancel"]) }),
    ])
    .safeParse(answer);
}
