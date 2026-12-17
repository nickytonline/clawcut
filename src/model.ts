import { z } from "zod";

export const fps = 30;
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
const frame = z
  .int()
  .min(0)
  .max(fps * 60 * 60 * 6);
const length = frame.min(1);
export const assetSchema = z
  .strictObject({
    id,
    name: z.string().min(1).max(255),
    path: z.string().regex(/^media\/[a-zA-Z0-9_-]+\.[a-z0-9]{1,8}$/),
    kind: z.enum(["video", "image", "audio"]),
    frames: length,
    audio: z.boolean(),
    width: z.int().nonnegative(),
    height: z.int().nonnegative(),
    peaks: z.array(z.number().min(0).max(1)).max(1024),
  })
  .refine((a) => a.path.split("/")[1].startsWith(a.id + "."), "Asset path must match ID");
const layout = z.enum(["fit", "fill", "inset"]);
const track = z.enum(["video", "voice", "music"]);
const clipSchema = z.strictObject({
  id,
  asset: id.optional(),
  card: z.string().trim().min(1).max(160).optional(),
  track,
  start: frame,
  offset: frame,
  frames: length,
  layout,
  muted: z.boolean(),
  fade: z.boolean(),
});
const status = z.enum(["open", "addressed", "accepted"]);
const noteSchema = z.strictObject({
  id,
  text: z.string().trim().min(1).max(1500),
  at: frame,
  end: frame.optional(),
  clip: id.optional(),
  status,
});
const marker = z.strictObject({
  id,
  text: z.string().min(1).max(500),
  at: frame,
  kind: z.enum(["beat", "phrase"]),
});
export const projectSchema = z
  .strictObject({
    version: z.literal(1),
    name: z.string().trim().min(1).max(100),
    portrait: z.boolean(),
    assets: z.array(assetSchema).max(500),
    clips: z.array(clipSchema).max(500),
    notes: z.array(noteSchema).max(500),
    markers: z.array(marker).max(5000),
  })
  .superRefine((p, ctx) => {
    const error = (message: string) => ctx.addIssue({ code: "custom", message });
    const items = [...p.assets, ...p.clips, ...p.notes, ...p.markers];
    if (new Set(items.map((i) => i.id)).size !== items.length) error("Duplicate IDs");
    for (const c of p.clips) {
      const a = p.assets.find((a) => a.id === c.asset);
      if (
        c.card
          ? c.asset || c.track !== "video"
          : !a || (a.kind === "audio") !== (c.track !== "video")
      )
        error("Use an asset on a compatible track");
      if (a && a.kind !== "image" && c.offset + c.frames > a.frames)
        error("Trim exceeds source duration");
      if ((c.card || a?.kind === "image") && c.offset)
        error("Still images must start at frame zero");
      if (c.track === "video" && c.start !== 0) error("Video clips use sequential timing");
      if (
        c.track !== "video" &&
        p.clips.some(
          (d) =>
            d !== c &&
            c.track === d.track &&
            c.start < d.start + d.frames &&
            c.start + c.frames > d.start,
        )
      )
        error("Clips overlap on " + c.track);
    }
    for (const n of p.notes) {
      if (n.clip && !p.clips.some((c) => c.id === n.clip)) error("Missing note target");
      if (n.end !== undefined && n.end < n.at) error("End must follow start");
    }
  });
export type Project = z.infer<typeof projectSchema>;
export type Asset = z.infer<typeof assetSchema>;
export type Clip = z.infer<typeof clipSchema>;
export type Note = z.infer<typeof noteSchema>;
export type Marker = z.infer<typeof marker>;
export const uid = () => crypto.randomUUID();
export const empty = (name: string): Project => ({
  version: 1,
  name,
  portrait: false,
  assets: [],
  clips: [],
  notes: [],
  markers: [],
});
export const time = (f: number) =>
  [Math.floor(f / 108000), Math.floor(f / 1800) % 60, Math.floor(f / 30) % 60, Math.floor(f) % 30]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
export function compile(p: Project) {
  let duration = 0;
  const clips = p.clips.map((c) => {
    const start = c.track === "video" ? duration : c.start;
    if (c.track === "video") duration += c.frames;
    const asset = p.assets.find((a) => a.id === c.asset);
    return {
      ...c,
      start,
      path: asset?.path,
      kind: asset?.kind,
      audio: asset?.audio && !c.muted,
      width: asset?.width,
      height: asset?.height,
    };
  });
  return {
    fps,
    duration,
    width: p.portrait ? 1080 : 1920,
    height: p.portrait ? 1920 : 1080,
    clips,
  };
}
export function noteFrame(p: Project, n: Note) {
  return compile(p).clips.find((c) => c.id === n.clip)?.start ?? n.at;
}
export function addClip(p: Project, a: Asset, t: Clip["track"], at?: number): Project {
  const audio = a.kind === "audio";
  const lane = audio ? (t === "music" ? "music" : "voice") : "video";
  const start = audio
    ? (at ?? Math.max(0, ...p.clips.filter((c) => c.track === lane).map((c) => c.start + c.frames)))
    : 0;
  const clip: Clip = {
    id: uid(),
    asset: a.id,
    track: lane,
    start,
    offset: 0,
    frames: a.frames,
    muted: false,
    layout: "fit",
    fade: false,
  };
  const clips = p.clips.slice();
  const before = compile(p).clips.findIndex(
    (c) => c.track === "video" && at !== undefined && at < c.start + c.frames / 2,
  );
  clips.splice(audio || before < 0 ? clips.length : before, 0, clip);
  return projectSchema.parse({ ...p, clips });
}
export function reorder(p: Project, target: string, index: number) {
  const clips = p.clips.filter((c) => c.track === "video");
  const from = clips.findIndex((c) => c.id === target);
  if (from < 0 || index < 0 || index >= clips.length) throw Error("Invalid video position");
  clips.splice(index, 0, ...clips.splice(from, 1));
  return { ...p, clips: [...clips, ...p.clips.filter((c) => c.track !== "video")] };
}
export function split(p: Project, target: string, at: number) {
  const clips = p.clips.flatMap((c) => {
    if (c.id !== target) return [c];
    const start = compile(p).clips.find((d) => d.id === target)?.start ?? 0;
    const frames = at - start;
    if (frames <= 0 || frames >= c.frames)
      throw Error("Place the playhead inside the selected clip");
    const still = c.card || p.assets.find((a) => a.id === c.asset)?.kind === "image";
    return [
      { ...c, frames },
      {
        ...c,
        id: uid(),
        start: c.track === "video" ? 0 : at,
        offset: still ? 0 : c.offset + frames,
        frames: c.frames - frames,
      },
    ];
  });
  return projectSchema.parse({ ...p, clips });
}
export const operation = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("trim"), id, offset: frame, frames: length }),
  z.strictObject({ op: z.literal("mute"), id, muted: z.boolean() }),
  z.strictObject({ op: z.literal("layout"), id, layout }),
  z.strictObject({ op: z.literal("move"), id, index: z.int().nonnegative() }),
  z.strictObject({ op: z.literal("note"), id, status }),
  z.strictObject({ op: z.literal("comment"), at: frame, text: z.string().trim().min(1).max(500) }),
]);
export const reply = z.strictObject({
  answer: z.string().min(1).max(4000),
  edits: z.array(operation).max(10),
});
export type Reply = z.infer<typeof reply>;
export function apply(p: Project, edits: Reply["edits"]) {
  for (const e of z.array(operation).max(10).parse(edits)) {
    if (e.op === "comment")
      p = { ...p, notes: [...p.notes, { id: uid(), at: e.at, text: e.text, status: "open" }] };
    else if (e.op === "note") {
      if (!p.notes.some((n) => n.id === e.id)) throw Error("Unknown note");
      p = { ...p, notes: p.notes.map((n) => (n.id === e.id ? { ...n, status: e.status } : n)) };
    } else {
      const c = p.clips.find((c) => c.id === e.id);
      if (!c) throw Error("Unknown clip");
      if (e.op === "move") p = reorder(p, e.id, e.index);
      else {
        if (e.op === "trim" && (e.offset < c.offset || e.offset + e.frames > c.offset + c.frames))
          throw Error("Agent trims can only shorten clips");
        if (e.op === "layout" && c.track !== "video")
          throw Error("Choose a video clip for layout changes");
        const { op: _op, ...change } = e;
        p = { ...p, clips: p.clips.map((d) => (d === c ? { ...d, ...change } : d)) };
      }
    }
  }
  return projectSchema.parse(p);
}
export function context(p: Project, question: string, playhead: number, selected?: string) {
  const plan = compile(p);
  return JSON.stringify({
    question,
    playhead,
    selected,
    fps,
    duration: plan.duration,
    portrait: p.portrait,
    clips: plan.clips.map(({ id, start, frames, offset, track, muted, layout, kind, fade }) => ({
      id,
      start,
      frames,
      offset,
      track,
      muted,
      layout,
      kind: kind ?? "card",
      fade,
    })),
    notes: p.notes.map((n) => ({ ...n, at: noteFrame(p, n) })),
    beats: p.markers.filter((m) => m.kind === "beat").map((m) => m.at),
  });
}
export const reportSchema = z.object({
  version: z.string().regex(/^v\d+$/),
  created: z.string(),
  checks: z.array(z.string()),
  beats: z.array(z.int()),
  project: projectSchema,
});
export type Report = z.infer<typeof reportSchema>;
export function changes(old: Project, p: Project) {
  const result: string[] = [];
  if (old.portrait !== p.portrait) result.push("Aspect ratio changed");
  for (const key of ["assets", "clips", "notes", "markers"] as const) {
    const before = old[key],
      after = p[key];
    const different =
      after.filter((x, i) => JSON.stringify(x) !== JSON.stringify(before[i])).length +
      Math.max(0, before.length - after.length);
    if (different) result.push(different + " " + key + " changed");
  }
  return result.join(" · ") || "No timeline changes";
}

export const modelName = z
  .string()
  .regex(/^[\w.:/-]{1,150}$/)
  .refine((name) => !name.toLowerCase().includes("cloud"));
export const conversation = z
  .array(
    z.strictObject({
      model: z.string().max(160),
      question: z.string().max(1500),
      answer: z.string().max(4000),
    }),
  )
  .max(100);
