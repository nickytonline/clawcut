import { z } from "zod";

export const fileMaxMiB = 2048;
export const filePresets = [64, 128, 256, 512, 1024, fileMaxMiB];
// The guest reports only which preset fits a known request with 20% spare.
// Unknown-length streams skip one preset, falling back to the last usable one.
export const fileThresholdBytes = filePresets.map((mib) => Math.floor((mib * 1024 ** 2 * 4) / 5));
export function nextFileLimit(fileMiB: number, ceiling = fileMaxMiB, band?: number) {
  const available = filePresets.filter((value) => value > fileMiB && value <= ceiling);
  if (band === undefined) {
    return available[1] ?? available[0];
  }
  return available.find((value) => value === filePresets[band]);
}
export const memoryMaxMiB = 8192;
export const renderDefaults = { fileMiB: 64, memoryMiB: 2048 };
const memoryMiB = z.int().min(256).max(memoryMaxMiB);
const sizes = z.strictObject({
  fileMiB: z.int().min(1).max(fileMaxMiB),
  memoryMiB,
});

export const renderLimits = sizes.refine((limits) => limits.fileMiB <= limits.memoryMiB, {
  message: "The temporary file limit must fit within render memory.",
});
export const renderOverrides = sizes
  .partial()
  .refine((values) => renderLimits.safeParse({ ...renderDefaults, ...values }).success);
export type RenderLimits = z.infer<typeof renderLimits>;
export const adjustableLimit = z.enum(["file", "memory", "memoryOrCpu", "dockerMemory"]);
export const renderLimitFailure = z.strictObject({
  renderLimit: adjustableLimit.or(z.literal("fixed")),
  limitMiB: z.int().min(1).max(memoryMaxMiB).optional(),
  nextFileMiB: sizes.shape.fileMiB.optional(),
  message: z.string().min(1).max(500),
});
export const fileIncrease = z
  .strictObject({ fromMiB: sizes.shape.fileMiB, toMiB: sizes.shape.fileMiB })
  .refine(({ fromMiB, toMiB }) => toMiB > fromMiB && filePresets.includes(toMiB));
export type FileIncrease = z.infer<typeof fileIncrease>;
export function suggestedIncrease(
  resource: string,
  failure: { limitMiB?: number; nextFileMiB?: number },
) {
  if (resource !== "file" || !failure.nextFileMiB) {
    return;
  }
  return fileIncrease.safeParse({ fromMiB: failure.limitMiB, toMiB: failure.nextFileMiB }).data;
}
export type RenderLimitFailure = z.infer<typeof renderLimitFailure>;
export const renderSettings = z.strictObject({
  limits: renderLimits,
  maxMemoryMiB: memoryMiB,
  reducedFileMiB: z.number().positive().max(fileMaxMiB).optional(),
});
export const renderChange = z.strictObject({
  id: z.string().min(1),
  limits: renderLimits.nullable(),
});

export function defaultLimits(maxMemoryMiB: number) {
  return { ...renderDefaults, memoryMiB: Math.min(renderDefaults.memoryMiB, maxMemoryMiB) };
}
