import { z } from "zod";

/** Bloodshot project documents use integer version 1 until 1.0. */
export const BLOODSHOT_SCHEMA_VERSION = 1;

const identifier = z
  .string()
  .regex(
    /^[A-Za-z0-9._-]{1,128}$/,
    "Use a Bloodshot ID of 1..128 letters, digits, dots, dashes or underscores.",
  );
const frame = z.int().min(0);
const duration = z.int().min(1);
const track = z.int().min(0).max(65_535);
const rateText = z
  .string()
  .regex(/^[1-9]\d*(?:\/[1-9]\d*)?$/, "Rate must be a positive integer or fraction string.");

const takePose = z
  .object({
    schema: z.literal("motion.take/1"),
    film: z.string().min(1),
    values: z
      .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))
      .optional(),
  })
  .passthrough();

const takeMedia = z
  .object({
    type: z.literal("take"),
    take: takePose,
    size: z.tuple([z.int(), z.int()]).optional(),
  })
  .passthrough();

const typedMedia = z
  .object({
    type: z.string().min(1),
    path: z.string().min(1).optional(),
    frames: z.int().positive().optional(),
  })
  .passthrough();

const mediaEntry = z.union([z.string().min(1), takeMedia, typedMedia]);

const clipEntry = z
  .object({
    id: identifier,
    src: identifier,
    at: frame,
    in: frame,
    duration,
    track,
    clock: z.enum(["time", "pictures"]).optional(),
    speed: z.string().optional(),
    audio: z.boolean().optional(),
    video: z.boolean().optional(),
    ramp: z.unknown().optional(),
  })
  .passthrough();

const projectV1 = z
  .object({
    version: z.literal(BLOODSHOT_SCHEMA_VERSION),
    size: z.tuple([z.int().min(16).max(7680), z.int().min(16).max(7680)]),
    rate: rateText,
    media: z.record(identifier, mediaEntry),
    clips: z.array(clipEntry),
    markers: z.unknown().optional(),
    groups: z.unknown().optional(),
    events: z.unknown().optional(),
  })
  .passthrough();

export type BloodshotRate = {
  text: string;
  numerator: number;
  denominator: number;
};

export type BloodshotMediaKind =
  | "file"
  | "take"
  | "generator"
  | "comp"
  | "stream_plate"
  | "exr_sequence"
  | "unknown";

export type TakeValue = string | number | boolean | null;

export type NormalizedTake = {
  schema: "motion.take/1";
  film: string;
  values: Record<string, TakeValue>;
};

export type NormalizedMedia = {
  id: string;
  kind: BloodshotMediaKind;
  path?: string;
  take?: NormalizedTake;
  size?: [number, number];
  frames?: number;
};

export type NormalizedClip = {
  id: string;
  src: string;
  at: number;
  in: number;
  duration: number;
  track: number;
  clock: "time" | "pictures";
  audio: boolean;
  video: boolean;
  speed: string;
  hasRamp: boolean;
};

export type NormalizedBloodshotProject = {
  version: typeof BLOODSHOT_SCHEMA_VERSION;
  size: [number, number];
  rate: BloodshotRate;
  media: Record<string, NormalizedMedia>;
  clips: Array<NormalizedClip>;
};

export class BloodshotSchemaError extends Error {
  readonly version: unknown;
  constructor(message: string, version?: unknown) {
    super(message);
    this.name = "BloodshotSchemaError";
    this.version = version;
  }
}

export function parseRate(text: string): BloodshotRate {
  const parsed = rateText.parse(text);
  const [numeratorText, denominatorText] = parsed.split("/");
  const numerator = Number(numeratorText);
  const denominator = denominatorText ? Number(denominatorText) : 1;
  const fps = numerator / denominator;
  if (!(fps >= 1 && fps <= 240) || denominator > 1_000_000) {
    throw new BloodshotSchemaError("Rate must be 1..240 fps with denominator at most 1000000.");
  }
  return { text: parsed, numerator, denominator };
}

function mediaKind(entry: z.infer<typeof mediaEntry>): BloodshotMediaKind {
  if (typeof entry === "string") {
    return "file";
  }
  if (entry.type === "take") {
    return "take";
  }
  if (entry.type === "comp") {
    return "comp";
  }
  if (entry.type === "stream_plate") {
    return "stream_plate";
  }
  if (entry.type === "exr_sequence") {
    return "exr_sequence";
  }
  if (
    entry.type === "text" ||
    entry.type === "solid" ||
    entry.type === "gradient" ||
    entry.type === "particles" ||
    entry.type === "path" ||
    entry.type === "adjustment"
  ) {
    return "generator";
  }
  return "unknown";
}

function normalizeMedia(id: string, entry: z.infer<typeof mediaEntry>): NormalizedMedia {
  const kind = mediaKind(entry);
  if (typeof entry === "string") {
    return { id, kind, path: entry };
  }
  if (entry.type === "take") {
    const take = takeMedia.parse(entry);
    return {
      id,
      kind,
      take: {
        schema: "motion.take/1",
        film: take.take.film,
        values: take.take.values ?? {},
      },
      size: take.size,
    };
  }
  const typed = typedMedia.parse(entry);
  return {
    id,
    kind,
    path: typed.path,
    frames: typed.frames,
  };
}

function normalizeClip(clip: z.infer<typeof clipEntry>): NormalizedClip {
  return {
    id: clip.id,
    src: clip.src,
    at: clip.at,
    in: clip.in,
    duration: clip.duration,
    track: clip.track,
    clock: clip.clock ?? "time",
    audio: clip.audio ?? true,
    video: clip.video ?? true,
    speed: clip.speed ?? "1",
    hasRamp: clip.ramp !== undefined,
  };
}

/** Parse and normalize a Bloodshot v0.1 project document. Later schema versions stay isolated here. */
export function parseBloodshotProject(input: unknown): NormalizedBloodshotProject {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new BloodshotSchemaError("Bloodshot project JSON must be an object.");
  }
  const version = "version" in input ? input.version : undefined;
  if (version !== BLOODSHOT_SCHEMA_VERSION) {
    throw new BloodshotSchemaError(
      "Only Bloodshot project version 1 is supported. Pre-1.0 documents are not backward compatible.",
      version,
    );
  }
  const parsed = projectV1.parse(input);
  if (parsed.size[0] % 2 || parsed.size[1] % 2) {
    throw new BloodshotSchemaError("Bloodshot size requires even dimensions.");
  }
  const media: Record<string, NormalizedMedia> = {};
  for (const [id, entry] of Object.entries(parsed.media)) {
    media[id] = normalizeMedia(id, entry);
  }
  const clips = parsed.clips.map(normalizeClip);
  const ids = new Set<string>();
  for (const clip of clips) {
    if (ids.has(clip.id)) {
      throw new BloodshotSchemaError("Duplicate clip ID: " + clip.id);
    }
    ids.add(clip.id);
    if (!media[clip.src]) {
      throw new BloodshotSchemaError("Unknown media ID: " + clip.src);
    }
  }
  return {
    version: BLOODSHOT_SCHEMA_VERSION,
    size: parsed.size,
    rate: parseRate(parsed.rate),
    media,
    clips,
  };
}

export function clawcutId(bloodshotId: string, used: Set<string> = new Set()): string {
  const cleaned = bloodshotId.replaceAll(/[^A-Za-z0-9_-]/g, "_").slice(0, 64) || "id";
  let candidate = cleaned;
  let n = 2;
  while (used.has(candidate)) {
    const suffix = "_" + n;
    candidate = cleaned.slice(0, 64 - suffix.length) + suffix;
    n += 1;
  }
  used.add(candidate);
  return candidate;
}
