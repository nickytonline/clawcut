import { compositionBrief, compositionPreview } from "./composition.js";
import { webSources } from "./domains.js";
import { z } from "zod";
import { requestsSkill, skillDraft, skillRecipe, visualStep } from "./skills.js";
import type { Skill } from "./skills.js";

export const fps = 30;
export const logLevel = z.enum(["trace", "debug", "info", "warn", "error", "fatal", "silent"]);
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
const frame = z
  .int()
  .min(0)
  .max(fps * 60 * 60 * 6);
const length = frame.min(1);
const assetName = z.string().min(1).max(255);
export const friendlyName = assetName.trim().min(1, "Enter an asset name.");
const streamIndex = z.int().min(0).max(255);
const clipIds = z.array(id).min(1).max(500);
export const extraction = z.strictObject({
  clipIds,
  stream: streamIndex.optional(),
});
export type Extraction = z.infer<typeof extraction>;
export const assetSchema = z
  .strictObject({
    id,
    name: assetName,
    originalName: assetName.optional(),
    // A moved asset can still supply media to clips in a portable project.
    timelineOnly: z.literal(true).optional(),
    path: z.string().regex(/^media\/[a-zA-Z0-9_-]+\.[a-z0-9]{1,8}$/),
    kind: z.enum(["video", "image", "audio"]),
    frames: length,
    audio: z.boolean(),
    audioStreams: z.int().min(1).max(256).optional(),
    extractedFrom: z.strictObject({ asset: id, stream: streamIndex }).optional(),
    width: z.int().nonnegative(),
    height: z.int().nonnegative(),
    peaks: z.array(z.number().min(0).max(1)).max(1024),
  })
  .refine((a) => a.path.startsWith("media/" + a.id + "."), "Asset path must match ID");
const layout = z.enum(["fit", "fill", "inset"]);
const track = z.enum(["video", "clipAudio", "voice", "music"]);
const cardText = z.string().trim().min(1, "Enter card text.").max(160);
export const cardStyle = z.strictObject({
  family: z.enum([
    "System",
    "Arial",
    "Georgia",
    "Verdana",
    "Times New Roman",
    "Courier New",
    "Monaspace Krypton",
  ]),
  size: z.int().min(12).max(240),
  subtitleSize: z.int().min(8).max(240),
  weight: z.enum(["Regular", "Semibold", "Bold"]),
  italic: z.boolean(),
  color: z.string().regex(/^#[0-9a-f]{6}$/i),
  subtitleColor: z.string().regex(/^#[0-9a-f]{6}$/i),
  background: z.string().regex(/^#[0-9a-f]{6}$/i),
});
export type CardStyle = z.infer<typeof cardStyle>;
export const systemCardStyle: CardStyle = {
  family: "System",
  size: 78,
  subtitleSize: 42,
  weight: "Bold",
  italic: false,
  color: "#ffffff",
  subtitleColor: "#cccccc",
  background: "#000000",
};
const cardTiming = z.strictObject({
  fadeFrames: z.int().min(1).max(300),
  leadFrames: z.int().min(0).max(300),
  tailFrames: z.int().min(0).max(300),
});
// Existing projects and agent commands use true for both ends and false for neither.
const fade = z.union([z.boolean(), z.enum(["in", "out"])]);
export const cardAsset = z.strictObject({
  id,
  kind: z.literal("card"),
  name: assetName,
  originalName: assetName.optional(),
  card: cardText,
  subtitle: cardText.optional(),
  cardStyle,
  cardTiming: cardTiming.optional(),
  fade,
  frames: length,
});
export type CardAsset = z.infer<typeof cardAsset>;
export type LibraryAsset = Asset | CardAsset;

const clipSchema = z.strictObject({
  id,
  asset: id.optional(),
  card: cardText.optional(),
  subtitle: cardText.optional(),
  cardStyle: cardStyle.optional(),
  cardTiming: cardTiming.optional(),
  track,
  linkedTo: id.optional(),
  start: frame,
  offset: frame,
  frames: length,
  layout,
  muted: z.boolean(),
  fade,
  openingHold: z.int().min(1).max(fps).optional(),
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
    cardDefaults: cardStyle.optional(),
    cards: z.array(cardAsset).max(500).optional(),
    clips: z.array(clipSchema).max(500),
    notes: z.array(noteSchema).max(500),
    markers: z.array(marker).max(5000),
  })
  .superRefine((p, ctx) => {
    const error = (message: string) => ctx.addIssue({ code: "custom", message });
    const items = [...p.assets, ...(p.cards ?? []), ...p.clips, ...p.notes, ...p.markers];
    if (new Set(items.map((i) => i.id)).size !== items.length) {
      error("Duplicate IDs");
    }
    const linked = new Set<string>();
    const assets = new Map(p.assets.map((a) => [a.id, a]));
    const cards = new Set(p.cards?.map((card) => card.id));
    const clips = new Map(p.clips.map((c) => [c.id, c]));
    for (const c of p.clips) {
      const a = c.asset ? assets.get(c.asset) : undefined;
      if (
        c.card
          ? c.track !== "video" || (c.asset && !cards.has(c.asset))
          : !a || (a.kind === "audio") !== (c.track !== "video")
      ) {
        error("Use an asset on a compatible track");
      }
      if (c.subtitle && !c.cardStyle) {
        error("A subtitle requires card styling");
      }
      if (!c.card && (c.cardTiming || c.cardStyle || typeof c.fade === "string")) {
        error("Card settings require a title card");
      }
      if (c.linkedTo) {
        const video = clips.get(c.linkedTo);
        const source = video?.asset ? assets.get(video.asset) : undefined;
        if (
          c.track !== "clipAudio" ||
          c.start !== 0 ||
          !video ||
          video.track !== "video" ||
          source?.kind !== "video" ||
          !source.audio ||
          !a?.audio ||
          !video.muted ||
          video.frames !== c.frames ||
          video.offset !== c.offset ||
          linked.has(video.id) ||
          a?.extractedFrom?.asset !== video.asset
        ) {
          error("Invalid audio link. Unlink before changing the source or embedded sound.");
        }
        linked.add(c.linkedTo);
      }
      // A split inside a hold may leave a short clip showing just the held frame.
      if (c.openingHold && (a?.kind !== "video" || c.offset + c.openingHold >= a.frames)) {
        error("Choose a hold frame within the video source");
      }
      if (a && a.kind !== "image" && c.offset + c.frames > a.frames) {
        error("Trim exceeds source duration");
      }
      if ((c.card || a?.kind === "image") && c.offset) {
        error("Still images must start at frame zero");
      }
      if (c.track === "video" && c.start !== 0) {
        error("Video clips use sequential timing");
      }
      if (
        c.track !== "video" &&
        c.track !== "clipAudio" &&
        p.clips.some(
          (d) =>
            d !== c &&
            c.track === d.track &&
            c.start < d.start + d.frames &&
            c.start + c.frames > d.start,
        )
      ) {
        error("Clips overlap on " + c.track);
      }
    }
    for (const n of p.notes) {
      if (n.clip && !p.clips.some((c) => c.id === n.clip)) {
        error("Missing note target");
      }
      if (n.end !== undefined && n.end < n.at) {
        error("End must follow start");
      }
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
  [Math.floor(f / 108_000), Math.floor(f / 1800) % 60, Math.floor(f / 30) % 60, Math.floor(f) % 30]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
export const exportResolution = z.enum(["1080p", "1440p", "4K"]);
export type ExportResolution = z.infer<typeof exportResolution>;
export const defaultExportResolution = "4K";
export const exportFrameRate = z.literal([30, 60]);
export const defaultExportFps = 60;
export function exportDimensions(resolution: ExportResolution, portrait: boolean) {
  const [long, short] = {
    "1080p": [1920, 1080],
    "1440p": [2560, 1440],
    "4K": [3840, 2160],
  }[resolution];
  return portrait ? { width: short, height: long } : { width: long, height: short };
}

export function compile(p: Project, resolution: ExportResolution = "1080p") {
  let duration = 0;
  const starts = new Map<string, number>();
  for (const c of p.clips) {
    if (c.track === "video") {
      starts.set(c.id, duration);
      duration += c.frames;
    }
  }
  const assets = new Map(p.assets.map((a) => [a.id, a]));
  const clips = p.clips.map((c) => {
    const start = starts.get(c.linkedTo ?? c.id) ?? c.start;
    const asset = c.asset ? assets.get(c.asset) : undefined;
    // A detached recording can outlast the picture. Keep the existing cut-off
    // for independent background music and voice beds.
    if (c.track === "clipAudio" || asset?.extractedFrom) {
      duration = Math.max(duration, start + c.frames);
    }
    return {
      ...c,
      start,
      path: asset?.path,
      kind: asset?.kind,
      audio: asset?.audio && !c.muted,
      audioStreams: asset?.audioStreams,
      extracted: c.track === "clipAudio" || !!asset?.extractedFrom || undefined,
      width: asset?.width,
      height: asset?.height,
    };
  });
  return {
    fps,
    duration,
    ...exportDimensions(resolution, p.portrait),
    clips,
  };
}
export function noteFrame(p: Project, n: Note, plan = compile(p)) {
  return plan.clips.find((c) => c.id === n.clip)?.start ?? n.at;
}
export function linkedPair(p: Project, target: string) {
  const audio = p.clips.find((c) => c.linkedTo && (c.id === target || c.linkedTo === target));
  if (audio) {
    const video = p.clips.find((c) => c.id === audio.linkedTo);
    if (video) {
      return { audio, video };
    }
  }
}
export function unlink(p: Project, target: string): Project {
  const pair = linkedPair(p, target);
  if (!pair) {
    throw Error("Select a linked clip.");
  }
  const start = compile(p).clips.find((c) => c.id === pair.video.id)?.start ?? 0;
  return {
    ...p,
    clips: p.clips.map((c) => (c === pair.audio ? { ...c, linkedTo: undefined, start } : c)),
  };
}
// All timing edits, including those made from the audio side, use source frames.
export function updateClip(p: Project, next: Clip): Project {
  const pair = linkedPair(p, next.id);
  return {
    ...p,
    clips: p.clips.map((c) => {
      if (c.id === next.id) {
        return next;
      }
      if (pair && (c === pair.audio || c === pair.video)) {
        return {
          ...c,
          offset: next.offset,
          frames: next.frames,
          openingHold: shiftedHold(c, next.offset - c.offset),
        };
      }
      return c;
    }),
  };
}

export function removeClips(p: Project, targets: Set<string>, paired = true): Project {
  const ids = new Set(targets);
  for (const c of p.clips) {
    if (c.linkedTo && ids.has(c.linkedTo)) {
      ids.add(c.id);
    }
    if (paired && c.linkedTo && ids.has(c.id)) {
      ids.add(c.linkedTo);
    }
  }
  const starts = new Map(compile(p).clips.map((clip) => [clip.id, clip.start]));
  return {
    ...p,
    clips: p.clips.filter((clip) => !ids.has(clip.id)),
    notes: p.notes.map((note) => {
      if (!note.clip || !ids.has(note.clip)) {
        return note;
      }
      const at = starts.get(note.clip) ?? note.at;
      return {
        ...note,
        clip: undefined,
        at,
        end: note.end === undefined ? undefined : Math.max(at, note.end),
      };
    }),
  };
}
export function renameAsset<T extends LibraryAsset>(asset: T, value: string): T {
  const name = friendlyName.parse(value);
  const originalName = asset.originalName ?? asset.name;
  return { ...asset, name, originalName: name === originalName ? undefined : originalName };
}
export function projectAssets(p: Project) {
  return p.assets.filter((a) => !a.timelineOnly);
}

export function libraryAssets(p: Project): Array<LibraryAsset> {
  return [...projectAssets(p), ...(p.cards ?? [])];
}

export function moveToGlobal(p: Project, assetId: string): Project {
  const inUse = p.clips.some((clip) => clip.asset === assetId);
  return {
    ...p,
    assets: inUse
      ? p.assets.map((a) => (a.id === assetId ? { ...a, timelineOnly: true } : a))
      : p.assets.filter((a) => a.id !== assetId),
  };
}

export function releaseUnusedSources(p: Project): Project {
  const assets = p.assets.filter((a) => !a.timelineOnly || p.clips.some((c) => c.asset === a.id));
  return assets.length === p.assets.length ? p : { ...p, assets };
}

export function removeAssets(p: Project, assetIds: Set<string>): Project {
  const uses = p.clips.filter((clip) => !clip.card && clip.asset && assetIds.has(clip.asset));
  const next = removeClips(p, new Set(uses.map((clip) => clip.id)), false);
  return {
    ...next,
    // Inline snapshots keep titles playable when their library entry is removed.
    clips: next.clips.map((c) =>
      c.card && c.asset && assetIds.has(c.asset) ? { ...c, asset: undefined } : c,
    ),
    assets: p.assets.filter((asset) => !assetIds.has(asset.id)),
    cards: p.cards?.filter((asset) => !assetIds.has(asset.id)),
  };
}
function cardContent({ card, subtitle, cardStyle, cardTiming, fade, frames }: CardAsset | Clip) {
  return { card, subtitle, cardStyle, cardTiming, fade, frames };
}

// Old cuts have no source ID. Only offer a unique match for explicit linking.
export function matchingCard(p: Project, clip: Clip) {
  if (!clip.card || clip.asset) {
    return;
  }
  const snapshot = JSON.stringify(cardContent(clip));
  const matches = p.cards?.filter((card) => JSON.stringify(cardContent(card)) === snapshot);
  return matches?.length === 1 ? matches[0] : undefined;
}

export function cardDurationWarning(before: Project, after: Project, edits?: Reply["edits"]) {
  // A split shortens the original clip but keeps its remaining frames in the cut.
  const trimmed = edits && new Set(edits.flatMap((e) => (e.op === "trim" ? [e.id] : [])));
  const durations = new Map(before.clips.filter((c) => c.card).map((c) => [c.id, c.frames]));
  let count = 0;
  let delta = 0;
  for (const clip of after.clips) {
    const frames = durations.get(clip.id);
    if (
      !clip.card ||
      frames === undefined ||
      frames === clip.frames ||
      (trimmed && !trimmed.has(clip.id))
    ) {
      continue;
    }
    count++;
    delta += clip.frames - frames;
  }
  if (!count) {
    return;
  }
  const frames = Math.abs(delta);
  const amount =
    frames +
    (frames === 1 ? " frame" : " frames") +
    " (" +
    Number((frames / fps).toFixed(2)) +
    " s)";
  const change =
    delta === 0
      ? "Title card durations will change."
      : (count === 1 ? "This title card" : count + " title cards together") +
        " will be " +
        amount +
        (delta > 0 ? " longer." : " shorter.");
  return (
    change +
    " Later clips shift with their linked audio. Voice, music, unlinked audio and markers stay in place and may go out of sync."
  );
}

export function saveCard(p: Project, card: CardAsset, placement?: Clip): Project {
  const cards = p.cards ?? [];
  const previous = cards.find((a) => a.id === card.id);
  const original = placement && p.clips.find((c) => c.id === placement.id);
  // A trim or split belongs to the placement. Editing its text must not
  // silently make the trimmed duration the new default for other placements.
  const saved =
    previous && original?.frames === card.frames ? { ...card, frames: previous.frames } : card;
  return {
    ...p,
    cards: previous ? cards.map((a) => (a.id === saved.id ? saved : a)) : [...cards, saved],
    clips: p.clips.map((c) => {
      if (placement && c.id === placement.id) {
        return { ...placement, ...cardContent(card), asset: saved.id };
      }
      if (!previous || c.asset !== previous.id) {
        return c;
      }
      return {
        ...c,
        ...cardContent(saved),
        frames: c.frames === previous.frames ? saved.frames : c.frames,
      };
    }),
  };
}

export function addClip(
  p: Project,
  a: LibraryAsset,
  t: Clip["track"],
  at?: number,
  clipId: string = uid(),
): Project {
  const audio = a.kind === "audio";
  const lane = audio ? (t === "video" ? "voice" : t) : "video";
  const start = audio
    ? (at ??
      Math.max(
        0,
        ...compile(p)
          .clips.filter((c) => c.track === lane)
          .map((c) => c.start + c.frames),
      ))
    : 0;
  const clip: Clip = {
    id: clipId,
    asset: a.id,
    ...(a.kind === "card" ? cardContent(a) : null),
    track: lane,
    start,
    offset: 0,
    frames: a.frames,
    muted: false,
    layout: "fit",
    fade: a.kind === "card" ? a.fade : false,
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
  if (from < 0 || index < 0 || index >= clips.length) {
    throw Error("Invalid video position");
  }
  clips.splice(index, 0, ...clips.splice(from, 1));
  return { ...p, clips: [...clips, ...p.clips.filter((c) => c.track !== "video")] };
}
// Trimming past a hold removes it. Splitting inside it keeps the same source
// frame on both sides of the cut. Extending earlier reveals the original video.
export function shiftedHold(c: Clip, delta: number) {
  return c.openingHold && delta >= 0 && delta < c.openingHold ? c.openingHold - delta : undefined;
}
export function split(p: Project, target: string, at: number) {
  const pair = linkedPair(p, target);
  const rightId = uid();
  const clips = p.clips.flatMap((c) => {
    if (c.id !== target && c !== pair?.audio && c !== pair?.video) {
      return [c];
    }
    const start = compile(p).clips.find((d) => d.id === c.id)?.start ?? 0;
    const frames = at - start;
    if (frames <= 0 || frames >= c.frames) {
      throw Error("Place the playhead inside the selected clip");
    }
    const still = c.card || p.assets.find((a) => a.id === c.asset)?.kind === "image";
    return [
      { ...c, frames },
      {
        ...c,
        id: c.linkedTo ? uid() : rightId,
        linkedTo: c.linkedTo ? rightId : undefined,
        start: c.track === "video" || c.linkedTo ? 0 : at,
        offset: still ? 0 : c.offset + frames,
        openingHold: shiftedHold(c, frames),
        frames: c.frames - frames,
      },
    ];
  });
  return projectSchema.parse({ ...p, clips });
}
const modelOperation = z.discriminatedUnion("op", [
  z.strictObject({
    op: z.literal("card"),
    text: clipSchema.shape.card.unwrap(),
    position: z.enum(["start", "end"]),
    frames: length,
  }),
  z.strictObject({ op: z.literal("retitle"), id, text: clipSchema.shape.card.unwrap() }),
  z.strictObject({ op: z.literal("holdOpening"), id, frames: z.int().min(0).max(fps) }),
  z.strictObject({ op: z.literal("fade"), id, fade: z.boolean() }),
  z.strictObject({ op: z.literal("split"), id, at: frame }),
  z.strictObject({ op: z.literal("remove"), id }),
  z.strictObject({ op: z.literal("beat"), at: frame, text: marker.shape.text }),
  z.strictObject({ op: z.literal("portrait"), portrait: z.boolean() }),
  z.strictObject({ op: z.literal("place"), asset: id, track, at: frame.optional() }),
  z.strictObject({ op: z.literal("trim"), id, offset: frame, frames: length }),
  z.strictObject({ op: z.literal("mute"), id, muted: z.boolean() }),
  z.strictObject({ op: z.literal("layout"), id, layout }),
  z.strictObject({ op: z.literal("move"), id, index: z.int().nonnegative() }),
  z.strictObject({ op: z.literal("note"), id, status }),
  z.strictObject({ op: z.literal("comment"), at: frame, text: z.string().trim().min(1).max(500) }),
]);
export const reply = z.strictObject({
  answer: z.string().min(1).max(4000),
  edits: z.array(modelOperation).max(10),
});
// The desktop assigns IDs for its direct asset-insertion shortcut.
export const operation = z.union([
  modelOperation,
  z.strictObject({
    op: z.literal("insert"),
    id,
    asset: id,
    position: z.enum(["start", "end"]),
    frames: length,
  }),
]);
const proposalReply = reply.extend({ edits: z.array(operation).max(10) });
const animationInfo = z.strictObject({
  source: id,
  mode: z.enum(["camera", "pixels"]),
  frames: z.int().min(1).max(300),
  audio: z.boolean(),
  brief: z.string().max(500),
});

type AnimationHistory = {
  animationContext?: z.infer<typeof animationInfo>;
  conversation?: Array<{ user: string; turn: number }>;
  previousActions?: Array<{ turn: number }>;
};

function commandText(question: string) {
  return question
    .trim()
    .toLowerCase()
    .replace(/^(?:(?:can|could|would|will) you )?(?:please )?/, "");
}

// Only direct user commands grant permission. Never scan assistant text,
// notes or a skill for a request to run code.
function directAnimation(text: string) {
  // A sequence made from footage belongs to the editor, even when the
  // request starts with "make a ...". It does not require a selected still.
  if (/\b(?:footage|media library|existing assets?|project media)\b/.test(text)) {
    return false;
  }
  if (/\bskills?\b|^make (?:it|that) (?:slower|faster|shorter|longer)\b/.test(text)) {
    return false;
  }
  if (
    /^(?:make|create) (?:a |an |the )?(?:comment|note|caption|title|skill)\b|\b(?:do not|don['’]t|never|not|avoid|what if|no edits)\b/.test(
      text,
    )
  ) {
    return false;
  }
  if (/^(?:animate|render|create|make)\s*:\s*\S/.test(text)) {
    return true;
  }
  if (
    /^(?:animate|lip[ -]?sync|(?:slowly |slow )?(?:zoom (?:in|out)|pan (?:to (?:the )?)?(?:left|right|up|down)))\b/.test(
      text,
    )
  ) {
    return true;
  }
  if (
    /^(?:make|create|render|generate)\b.*\b(?:stinger|animation|animated|loop|intro|outro|motion graphic|video effect)\b/.test(
      text,
    )
  ) {
    return true;
  }
  // A creative brief can describe an effect the editor has never seen.
  // Leave ordinary clip operations and skill management on their own routes.
  return (
    /^(?:make|have) (?:this|the|my|that|a|an|me|it)\s+\S/.test(text) &&
    !/\b(?:notes?|comments?|skills?|clips?|timeline|shorter|longer|trim|fit|fill|inset|duration|mute|seconds?|frames?|silence|half)\b/.test(
      text,
    )
  );
}

// Explicit literal mode only. Natural language goes through the planner.
export function transcriptSearch(question: string) {
  const prefix = "transcript:";
  const text = question.trim();
  if (!text.toLowerCase().startsWith(prefix)) {
    return;
  }
  const search = text.slice(prefix.length).trim();
  // Keep invalid literal commands local too, even when a remote model is selected.
  return {
    text: search,
    error:
      !search || search.length > 120 ? "Enter a spoken phrase of 1 to 120 characters." : undefined,
  };
}

export function inspectClipIntent(question = "") {
  // A video can be the entire project. Only preselect the local picture
  // inspector for requests about a specific clip, still or frame.
  return /^(?:(?:inspect|analy[sz]e|scan) (?:the |this |my |that |selected |first )*(?:clip|(?:first|selected) video|picture|image|frame)(?: for text)?|where (?:is|does) .{1,80} (?:appear |show up )?(?:in|on) (?:this |the |my |that |first |selected )*(?:clip|image|(?:first|selected) video|picture))[?.!]*$/i.test(
    commandText(question),
  );
}

export function videoEditIntent(question = "") {
  const text = commandText(question).replaceAll(/\s+/g, " ");
  // An explicit prefix accepts any brief. For ambiguous removal requests,
  // the medium alone says nothing about which tool should handle the edit.
  if (/^(?:edit|edit clip|effect):\s*\S/.test(text)) {
    return true;
  }
  if (
    /\b(?:do not|don['’]t|never|what if|no edits|skills?|notes?|timeline|voice|music|audio|track|markers?|cards?|transitions?|fade|silence|opening hold)\b/.test(
      text,
    )
  ) {
    return false;
  }
  return (
    /^(?:erase|blur|obscure|mask|cover|redact|reposition|recolor|pixelate|rotate)\s+\S/.test(
      text,
    ) ||
    /^(?:move|nudge|shift)\b.*(?:\b(?:up|down|left|right)|\d\s*(?:pixels?|px))\b/.test(text) ||
    (/^(?:hide|remove) (?:my |the |a )?(?:name|lettering|logo|watermark|face|text|username|email|address)\b/.test(
      text,
    ) &&
      !/\b(?:seconds?|frames?|clips?) (?:from|of)\b/.test(text))
  );
}

export function animationIntent(question = "", history?: AnimationHistory) {
  const text = commandText(question);
  if (directAnimation(text)) {
    return true;
  }
  const last = history?.conversation?.at(-1);
  const active =
    history?.animationContext ||
    (last &&
      last.turn > (history?.previousActions?.at(-1)?.turn ?? 0) &&
      directAnimation(commandText(last.user)));
  if (!active || /\b(?:do not|don['’]t|never|avoid|no edits|skills?|notes?)\b/.test(text)) {
    return false;
  }
  return /^(?:(?:at the (?:start|end)[,.]? (?:and )?)?(?:just )?(?:make up|use|say|change|try|give it|make (?:it|that))\s+\S|finish (?:implementing |rendering )?it\b|render (?:it|that)\b)/.test(
    text,
  );
}

export const imagePreview = z.strictObject({
  width: z.int().positive().max(16_000_000),
  height: z.int().positive().max(16_000_000),
  thumbnail: z.string().max(200_000).base64(),
});
// An action can only invoke a named UI command. Paths and approval controls
// are intentionally absent, even for the import and export pickers.
export const editorAction = z
  .strictObject({
    action: z.enum([
      "seek",
      "select",
      "play",
      "pause",
      "home",
      "end",
      "back",
      "forward",
      "undo",
      "redo",
      "save",
      "import",
      "export",
      "history",
      "notes",
      "card",
      "beat",
      "note",
      "transcript",
      "clip",
      "shortcuts",
      "timelineCuts",
      "agentSettings",
      "projectSettings",
    ]),
    frame: frame.optional(),
    clipId: id.optional(),
  })
  .refine(
    ({ action, frame, clipId }) =>
      (action === "seek") === (frame !== undefined) &&
      (action === "select") === (clipId !== undefined),
    "Only seek requires a frame and only select requires a clipId.",
  );
export type EditorAction = z.infer<typeof editorAction>;
export function validAction(p: Project, command: EditorAction) {
  if (command.action === "select") {
    return p.clips.some((c) => c.id === command.clipId);
  }
  if (command.action === "seek") {
    return command.frame !== undefined && command.frame < compile(p).duration;
  }
  if (command.action === "export" || command.action === "play") {
    return compile(p).duration > 0;
  }
  return true;
}
// Literal local commands use the same analysis as the timeline's Find pauses button.
export function findPausesIntent(question: string) {
  const match =
    /^(?:review|remove|find|cut(?: out)?) (?:all |the |all the )?(?:pauses|internal pauses|silent gaps|interior pauses)(?: (?:in|from|across) ((?:this|the selected|the|my) (?:video )?clips?|(?:this|my|the) video|(?:the |my )?(?:whole |entire )?(?:timeline|video)|the video clip at the playhead))?[.!?]?$/.exec(
      commandText(question).replaceAll(/\s+/g, " "),
    );
  if (!match) {
    return;
  }
  return { scope: reviewTarget(match[1] ?? "") };
}

// Explicit scope works for both local commands and longer planner requests.
export function reviewTarget(text: string): "playhead" | "timeline" | "selection" | "default" {
  if (/\b(?:video )?clip at the playhead\b/i.test(text)) {
    return "playhead";
  }
  if (/\b(?:this|these|selected) (?:video |audio )?clips?\b/i.test(text)) {
    return "selection";
  }
  if (
    /\b(?:(?:whole|entire) (?:video|timeline)|all (?:the )?(?:video )?clips)\b/i.test(text) ||
    /^(?:the |my )?timeline$/i.test(text) ||
    /\b(?:across|throughout) (?:the |my )?timeline\b/i.test(text)
  ) {
    return "timeline";
  }
  if (/^(?:my|the) (?:video )?clips?$/i.test(text)) {
    return "selection";
  }
  return "default";
}

// An explicit playhead request or a linked audio selection resolves to its video.
export function pauseTarget(
  clips: ReturnType<typeof compile>["clips"],
  selected: string | undefined,
  at: number,
) {
  const target = selected
    ? clips.find((c) => c.id === selected)
    : clips.find((c) => c.track === "video" && c.start <= at && at < c.start + c.frames);
  return target?.linkedTo ? clips.find((c) => c.id === target.linkedTo) : target;
}

// The playhead is a position, not an implicit selection. Keep this default
// consistent across the planner, external agents and local review tools.
export function reviewScope(selected?: string, batch: Array<string> = []) {
  return selected
    ? ({ kind: "selection", clipIds: batch.includes(selected) ? batch : [selected] } as const)
    : ({ kind: "timeline" } as const);
}

export function pauseTargets(
  clips: ReturnType<typeof compile>["clips"],
  selected?: string,
  batch?: Array<string>,
  scope: ReturnType<typeof reviewTarget> = "default",
  at = 0,
) {
  if (scope === "playhead") {
    const video = pauseTarget(clips, undefined, at);
    return video?.kind === "video" ? [video.id] : [];
  }
  const target = reviewScope(selected, batch);
  if (scope === "selection" && target.kind === "timeline") {
    return [];
  }
  const ids =
    scope !== "timeline" && target.kind === "selection"
      ? new Set(target.clipIds.map((id) => pauseTarget(clips, id, at)?.id))
      : undefined;
  return clips.filter((c) => c.kind === "video" && (!ids || ids.has(c.id))).map((c) => c.id);
}

// The worker reports clip-relative frames. A batch always uses original
// timeline frames, including for a single video after a title or another take.
export const pauseReview = z.strictObject({
  clipIds,
  skipped: z.int().min(0).max(500),
  ranges: z
    .array(
      z.strictObject({
        clipId: id,
        start: z.int().nonnegative(),
        end: z.int().positive(),
        edge: z.enum(["start", "end"]).optional(),
      }),
    )
    .max(43_200),
});
export type PauseReview = z.infer<typeof pauseReview>;

export function samePauseTargets(scan: PauseReview | undefined, ids: Array<string>) {
  return (
    !!scan && scan.clipIds.length === ids.length && scan.clipIds.every((id, i) => id === ids[i])
  );
}
export function pauseCost(p: Project) {
  const linked = new Set(p.clips.map((c) => c.linkedTo));
  return (range: PauseReview["ranges"][number]) =>
    range.edge ? 0 : linked.has(range.clipId) ? 2 : 1;
}

export const editorReply = proposalReply.extend({
  cuts: pauseReview.optional(),
  extraction: extraction.optional(),
  globalAsset: z
    .strictObject({
      id: z.uuid(),
      name: assetName,
      kind: assetSchema.shape.kind,
      frames: length,
    })
    .optional(),
  command: editorAction.optional(),
  // Set only by the host’s timed speech lookup, never by a planner reply.
  speechFrame: frame.optional(),
  web: webSources.optional(),
  composition: compositionPreview.optional(),
  image: z
    .union([
      imagePreview,
      imagePreview.extend({ kind: z.literal("video"), frames: length }),
      z.strictObject({
        kind: z.literal("audio"),
        frames: length,
        width: z.literal(0),
        height: z.literal(0),
      }),
    ])
    .optional(),
  animation: z
    .strictObject({
      token: z.uuid(),
      replaceClip: id.optional(),
      source: id,
      frames: length.max(300),
      audio: z.boolean(),
      width: z.union([z.literal(720), z.literal(1280)]),
      height: z.union([z.literal(720), z.literal(1280)]),
      renderer: z.enum(["OpenShell", "Metal", "Pillow"]),
      codec: z.enum(["libx264", "h264_videotoolbox"]),
    })
    .optional(),
});
export type EditorReply = z.infer<typeof editorReply>;
export type Reply = z.infer<typeof proposalReply>;
export function applyRenderedClip(p: Project, target: string, asset: Asset) {
  const original = p.clips.find((c) => c.id === target);
  if (
    !original ||
    original.track !== "video" ||
    asset.kind !== "video" ||
    original.frames !== asset.frames
  ) {
    throw Error("Render no longer matches clip");
  }
  if (linkedPair(p, target)) {
    p = unlink(p, target);
  }
  return projectSchema.parse({
    ...p,
    assets: [...p.assets, asset],
    clips: p.clips.map((c) =>
      c === original
        ? {
            ...c,
            asset: asset.id,
            offset: 0,
            layout: "fit",
            openingHold: undefined,
            fade: false,
          }
        : c,
    ),
  });
}
export function visualRecipe(edits: Reply["edits"]) {
  const first = edits[0];
  if (!first || !("id" in first)) {
    return;
  }
  const steps = [];
  for (const edit of edits) {
    if (!("id" in edit) || edit.id !== first.id) {
      return;
    }
    const { id: _id, ...step } = edit;
    const parsed = visualStep.safeParse(step);
    if (!parsed.success) {
      return;
    }
    steps.push(parsed.data);
  }
  const result = skillRecipe.safeParse({ version: 1, steps });
  if (result.success) {
    return { id: first.id, recipe: result.data };
  }
}
type Revision = { clipId: string; maxFrames: number; originalOffset?: number };
export function addCard(p: Project, text: string, position: "start" | "end", frames = 3 * fps) {
  const card: Clip = {
    id: uid(),
    card: text,
    cardStyle: p.cardDefaults ?? systemCardStyle,
    start: 0,
    frames,
    track: "video",
    offset: 0,
    layout: "fit",
    fade: true,
    muted: false,
  };
  const clips = position === "start" ? [card, ...p.clips] : [...p.clips, card];
  return projectSchema.parse({ ...p, clips });
}

export function apply(p: Project, edits: Reply["edits"], revision?: Revision) {
  for (const e of z.array(operation).max(10).parse(edits)) {
    if (e.op === "card") {
      p = addCard(p, e.text, e.position, e.frames);
    } else if (e.op === "beat") {
      p = { ...p, markers: [...p.markers, { id: uid(), kind: "beat", at: e.at, text: e.text }] };
    } else if (e.op === "portrait") {
      p = { ...p, portrait: e.portrait };
    } else if (e.op === "place") {
      const asset =
        p.assets.find((a) => a.id === e.asset) ?? p.cards?.find((a) => a.id === e.asset);
      if (!asset || (asset.kind === "audio") !== (e.track !== "video")) {
        throw Error("Choose an asset on a compatible track.");
      }
      p = addClip(p, asset, e.track, e.at);
    } else if (e.op === "insert") {
      const asset = p.assets.find((item) => item.id === e.asset);
      if (!asset || asset.kind === "audio") {
        throw Error("Choose an image or video from Media.");
      }
      p = addClip(
        p,
        { ...asset, frames: e.frames },
        "video",
        e.position === "start" ? 0 : undefined,
        e.id,
      );
    } else if (e.op === "comment") {
      p = { ...p, notes: [...p.notes, { id: uid(), at: e.at, text: e.text, status: "open" }] };
    } else if (e.op === "note") {
      if (!p.notes.some((n) => n.id === e.id)) {
        throw Error("Unknown note");
      }
      p = { ...p, notes: p.notes.map((n) => (n.id === e.id ? { ...n, status: e.status } : n)) };
    } else {
      const c = p.clips.find((c) => c.id === e.id);
      if (!c) {
        throw Error("Unknown clip");
      }
      if (e.op === "remove") {
        p = removeClips(p, new Set([e.id]));
      } else if (e.op === "split") {
        p = split(p, e.id, e.at);
      } else if (e.op === "retitle") {
        if (!c.card) {
          throw Error("Choose a title card.");
        }
        const source = p.cards?.find((a) => a.id === c.asset);
        if (source && source.card !== e.text) {
          // A clip-scoped request must never retitle other placements.
          const shared = p.clips.some((d) => d !== c && d.asset === source.id);
          p = saveCard(
            p,
            {
              ...source,
              id: shared ? uid() : source.id,
              name: shared || !source.originalName ? e.text.replaceAll(/\s+/g, " ") : source.name,
              originalName: shared ? undefined : source.originalName,
              card: e.text,
              frames: c.frames,
            },
            c,
          );
        } else {
          p = updateClip(p, { ...c, card: e.text });
        }
      } else if (e.op === "holdOpening") {
        const asset = p.assets.find((a) => a.id === c.asset);
        if (asset?.kind !== "video" || e.frames >= c.frames) {
          throw Error("Choose an opening frame within a video clip.");
        }
        p = {
          ...p,
          clips: p.clips.map((d) => (d === c ? { ...c, openingHold: e.frames || undefined } : d)),
        };
      } else if (e.op === "move") {
        p = reorder(p, e.id, e.index);
      } else {
        if (e.op === "trim") {
          const limit =
            revision?.clipId === c.id && e.offset === c.offset ? revision.maxFrames : c.frames;
          const restoresStart =
            revision?.clipId === c.id &&
            revision.originalOffset !== undefined &&
            e.offset >= revision.originalOffset &&
            e.offset + e.frames === c.offset + c.frames;
          if (!restoresStart && (e.offset < c.offset || e.offset + e.frames > c.offset + limit)) {
            throw Error("Trim exceeds the available range for this edit");
          }
        }
        if ((e.op === "layout" || e.op === "fade") && c.track !== "video") {
          throw Error("Choose a video clip for layout changes");
        }
        const { op: _op, ...change } = e;
        const hold =
          e.op === "trim" && c.openingHold
            ? { openingHold: shiftedHold(c, e.offset - c.offset) }
            : {};
        p = updateClip(p, { ...c, ...change, ...hold });
      }
    }
  }
  return projectSchema.parse(p);
}
export const mediaJob = z.strictObject({
  session: id,
  request: id,
  job: id,
  clipId: id,
  scene: z.int().min(1).max(10).optional(),
  count: z.int().min(1).max(10).optional(),
  mode: z.enum(["first_seconds", "first_half", "edge_silence", "remove_start", "animation"]),
  phase: z.enum(["running", "succeeded", "failed", "cancelled"]),
});
export type MediaJob = z.infer<typeof mediaJob>;

// Resolve user-supplied names locally, without including the asset list in a prompt.
export function namedAssets(p: Project, question: string) {
  const normalized = question.toLowerCase();
  const matches = (name: string) => {
    const escaped = name.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
    return (
      !!name &&
      new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, "u").test(normalized)
    );
  };
  const exact = p.assets.filter((a) => matches(a.name.toLowerCase()));
  return exact.length
    ? exact
    : p.assets.filter((a) => matches(a.name.toLowerCase().replace(/\.[^.]+$/, "")));
}
export function namedClips(p: Project, question: string) {
  const assets = namedAssets(p, question);
  return p.clips.filter((c) => assets.some((a) => c.asset === a.id)).map((c) => c.id);
}
export function context(
  p: Project,
  question: string,
  playhead: number,
  selected?: string,
  memory?: ChatContext,
  skill?: Skill,
  referenceId?: string,
  batch?: Array<string>,
) {
  const brief =
    !skill && !referenceId && !videoEditIntent(question) && !inspectClipIntent(question)
      ? (memory?.brief ?? compositionBrief(question, []))
      : undefined;
  if (brief) {
    return JSON.stringify({ question, composition: brief, fps, portrait: p.portrait });
  }
  const followUp =
    animationIntent(question, memory) &&
    (!animationIntent(question) || /^(?:make (?:it|that)|give it)\b/i.test(question));
  const plan = compile(p);
  const reference = p.assets.find((item) => item.id === referenceId);
  if (referenceId !== undefined && !reference) {
    throw Error("This asset is no longer in Media. Choose another asset.");
  }
  const scope = reviewScope(selected, batch);
  const inReview = scope.kind === "selection" ? new Set(scope.clipIds) : undefined;
  return JSON.stringify({
    playhead,
    selected,
    reference: reference && {
      id: reference.id,
      kind: reference.kind,
      frames: reference.frames,
      width: reference.width,
      height: reference.height,
      audio: reference.audio,
      clipIds: p.clips.filter((clip) => clip.asset === reference.id).map((clip) => clip.id),
    },
    namedClipIds: namedClips(p, question),
    fps,
    duration: plan.duration,
    portrait: p.portrait,
    mediaCount: p.assets.length,
    clips: plan.clips.map(
      ({
        id,
        start,
        frames,
        offset,
        track,
        muted,
        layout,
        kind,
        audio,
        fade,
        openingHold,
        linkedTo,
        audioStreams,
      }) => ({
        linkedTo,
        audioStreams,
        openingHold,
        audio: !!audio,
        id,
        inReview: inReview?.has(id),
        start,
        frames,
        offset,
        track,
        muted,
        layout,
        kind: kind ?? "card",
        fade,
      }),
    ),
    notes: p.notes.map((n) => ({ ...n, at: noteFrame(p, n, plan) })),
    beats: p.markers.filter((m) => m.kind === "beat").map((m) => m.at),
    ...memory,
    brief: undefined,
    animationContext: followUp || requestsSkill(question) ? memory?.animationContext : undefined,
    animationSource: followUp ? memory?.animationSource : undefined,
    skill: skill && {
      name: skill.name,
      description: skill.description,
      instructions: skill.instructions,
      recipe: skill.recipe,
    },
    reviewScope: scope,
    question,
  });
}
export function captionSources(project: Project, plan: ReturnType<typeof compile>) {
  return {
    audio: plan.clips.some((clip) => clip.audio && clip.start < plan.duration),
    markers: project.markers.some(
      (m) => m.kind === "phrase" && m.at < plan.duration && m.text.trim(),
    ),
  };
}

export function defaultCaptionSource(sources: ReturnType<typeof captionSources>) {
  return sources.markers && !sources.audio ? "markers" : "audio";
}

export const sidecarFormat = z.enum(["srt", "vtt", "txt"]);
const sidecarOptions = z.strictObject({
  formats: z
    .array(sidecarFormat)
    .max(3)
    .refine((formats) => new Set(formats).size === formats.length),
  source: z.enum(["audio", "markers"]),
});
export const exportOptions = sidecarOptions.extend({
  resolution: exportResolution.optional(),
  fps: exportFrameRate.optional(),
});
export type ExportOptions = z.infer<typeof exportOptions>;
export const reportSchema = z.object({
  version: z.string().regex(/^v\d+$/),
  created: z.string(),
  checks: z.array(z.string()),
  beats: z.array(z.int()),
  sidecars: sidecarOptions.optional(),
  captionError: z.string().optional(),
  project: projectSchema,
});
export type Report = z.infer<typeof reportSchema>;
export function changes(old: Project, p: Project) {
  const result: Array<string> = [];
  if (old.portrait !== p.portrait) {
    result.push("Aspect ratio changed");
  }
  for (const key of ["assets", "clips", "notes", "markers"] as const) {
    const before = old[key],
      after = p[key];
    const different =
      after.filter((x, i) => JSON.stringify(x) !== JSON.stringify(before[i])).length +
      Math.max(0, before.length - after.length);
    if (different) {
      result.push(different + " " + key + " changed");
    }
  }
  return result.join(" · ") || "No timeline changes";
}

export const modelName = z
  .string()
  .regex(/^[\w.:/-]{1,150}$/)
  .refine((name) => !name.toLowerCase().includes("cloud"));
export const chatId = z.union([z.uuid(), z.literal("legacy")]);
export const outcome = z.enum(["unapplied", "applied", "dismissed", "undone"]);
const change = z.strictObject({
  animation: animationInfo.optional(),
  description: z.string().max(140),
  clipId: id.optional(),
  // Stored locally so we can verify a duration revision against the live source.
  duration: z
    .strictObject({
      asset: id,
      offset: frame,
      frames: length,
      maxFrames: length,
      originalOffset: frame.optional(),
    })
    .optional(),
});
type Change = z.infer<typeof change>;
export const conversation = z
  .array(
    z.strictObject({
      // Exchanges saved before chat grouping form one project conversation.
      chatId: chatId.default("legacy"),
      completedAt: z.iso.datetime().optional(),
      usedTranscript: z.literal(true).optional(),
      animationSource: id.optional(),
      skillDraft: skillDraft.optional(),
      model: z.string().max(160),
      question: z.string().max(1500),
      answer: z.string().max(4000),
      review: z
        .strictObject({
          request: id,
          outcome,
          changes: z.array(change).min(1).max(10),
        })
        .optional(),
    }),
  )
  .max(100);
export type Conversation = z.infer<typeof conversation>;

const excerpt = (text: string, max: number) =>
  text.length > max ? text.slice(0, max - 1) + "…" : text;

export const recentTurns = (messages: Conversation) => messages.slice(-3);

// Keep history descriptive. No saved tool calls, edit arrays or source paths
// are accepted as instructions for a new turn.
export function chatContext(p: Project, messages: Conversation, question = "") {
  const recent = recentTurns(messages);
  if (!recent.length) {
    return;
  }
  // Keep the original command and proposal in the UI, out of the next prompt.
  const dialogue = recent.flatMap(({ question, answer, review, usedTranscript }, index) =>
    review || usedTranscript
      ? []
      : [
          {
            turn: index + 1,
            user: excerpt(question, 500),
            assistant: excerpt(answer, 700),
          },
        ],
  );
  const previousActions = recent.flatMap(({ review }, index) =>
    review
      ? [
          {
            turn: index + 1,
            outcome: review.outcome,
            changes: review.changes.map(({ clipId, description }) => ({ clipId, description })),
          },
        ]
      : [],
  );
  const reviews = recent.flatMap(({ review }) => (review ? [review] : []));
  const latest = reviews.at(-1);
  const targets = new Set(
    latest && (latest.outcome === "applied" || latest.outcome === "unapplied")
      ? latest.changes.map((c) => c.clipId).filter(Boolean)
      : [],
  );
  const clip = targets.size === 1 ? p.clips.find((c) => targets.has(c.id)) : undefined;
  // An unapplied replacement can refer back to the same applied trim.
  const last = reviews.findLast(
    (r) => r.outcome === "applied" && r.changes.some((c) => c.clipId === clip?.id && c.duration),
  );
  const duration = last?.changes.find((c) => c.clipId === clip?.id && c.duration)?.duration;
  const revision =
    clip &&
    duration &&
    duration.asset === clip.asset &&
    duration.offset === clip.offset &&
    duration.frames === clip.frames &&
    duration.maxFrames >= clip.frames
      ? { clipId: clip.id, maxFrames: duration.maxFrames, originalOffset: duration.originalOffset }
      : undefined;
  const review = recent.at(-1)?.review;
  const pending = recent.at(-1)?.animationSource;
  const info = review?.changes[0]?.animation;
  const animationContext =
    info &&
    (review?.outcome === "applied" || review?.outcome === "unapplied") &&
    p.assets.some((a) => a.kind === "image" && a.id === info.source)
      ? info
      : undefined;
  return {
    // Preserve older outcomes for orientation only. Never restore executable
    // operations, selection, or trim authority from older turns.
    earlierOutcomes: messages
      .slice(0, -recent.length)
      .flatMap(({ review }) =>
        review?.outcome === "applied"
          ? review.changes.map(({ clipId, description }) => ({ clipId, description }))
          : [],
      )
      .filter((c) => !c.clipId || p.clips.some((item) => item.id === c.clipId))
      .slice(-12),
    previousActions,
    conversation: dialogue,
    brief: compositionBrief(
      question,
      recent.slice(recent.findLastIndex((turn) => turn.usedTranscript) + 1),
    ),
    followUpClipId: clip?.id,
    revision,
    animationContext,
    animationSource:
      !review && pending && p.assets.some((a) => a.kind === "image" && a.id === pending)
        ? pending
        : undefined,
  };
}
type ChatContext = ReturnType<typeof chatContext>;

function describe(p: Project, e: Reply["edits"][number], revision?: Revision): Change | undefined {
  if (e.op === "card") {
    return { description: "Insert a " + e.frames + "-frame title card at the " + e.position };
  }
  if (e.op === "beat") {
    return { description: "Add a beat at frame " + e.at };
  }
  if (e.op === "portrait") {
    return p.portrait === e.portrait
      ? undefined
      : { description: e.portrait ? "Switch to portrait" : "Switch to landscape" };
  }
  if (e.op === "place") {
    return { description: "Place an asset on the " + e.track + " track" };
  }
  if (e.op === "insert") {
    return {
      clipId: e.id,
      description: "Insert " + e.frames + " frames at the " + e.position + " of the video",
    };
  }
  if (e.op === "comment") {
    if (p.notes.some((n) => n.at === e.at && n.text.trim() === e.text)) {
      return;
    }
    return { description: "Added a note at frame " + e.at };
  }
  if (e.op === "note") {
    const note = p.notes.find((n) => n.id === e.id);
    if (!note) {
      throw Error("Unknown note");
    }
    if (note.status === e.status) {
      return;
    }
    return { description: "Note " + e.id + " · " + note.status + " → " + e.status };
  }
  const clip = p.clips.find((c) => c.id === e.id);
  if (!clip) {
    throw Error("Unknown clip");
  }
  const clipId = clip.id;
  switch (e.op) {
    case "remove":
      return {
        clipId,
        description: linkedPair(p, clipId) ? "Remove linked video and audio" : "Remove clip",
      };
    case "split":
      return { clipId, description: "Split clip at frame " + e.at };
    case "retitle":
      return clip.card === e.text ? undefined : { clipId, description: "Edit title card" };
    case "holdOpening":
      return (clip.openingHold ?? 0) === e.frames
        ? undefined
        : {
            clipId,
            description: e.frames
              ? "Hold frame " +
                e.frames +
                " over the opening video. Audio and duration stay unchanged."
              : "Restore original opening frames",
          };
    case "fade":
      return clip.fade === e.fade
        ? undefined
        : { clipId, description: e.fade ? "Enable fade" : "Disable fade" };
    case "trim": {
      if (clip.frames === e.frames && clip.offset === e.offset) {
        return;
      }
      const prior = revision?.clipId === clipId ? revision : undefined;
      const sameStart = clip.offset === e.offset;
      const sameEnd = clip.offset + clip.frames === e.offset + e.frames;
      const seconds = (n: number) => Number((n / fps).toFixed(3)) + "s";
      return {
        clipId,
        description:
          "Duration " +
          seconds(clip.frames) +
          " → " +
          seconds(e.frames) +
          " · source frames " +
          e.offset +
          "–" +
          (e.offset + e.frames - 1),
        duration:
          !clip.card && clip.asset && (sameStart || sameEnd)
            ? {
                asset: clip.asset,
                offset: e.offset,
                frames: e.frames,
                maxFrames: sameStart ? (prior?.maxFrames ?? clip.frames) : e.frames,
                originalOffset: sameEnd ? (prior?.originalOffset ?? clip.offset) : undefined,
              }
            : undefined,
      };
    }
    case "move": {
      const from = p.clips.filter((c) => c.track === "video").findIndex((c) => c.id === clipId);
      if (from === e.index) {
        return;
      }
      return { clipId, description: "Video position " + (from + 1) + " → " + (e.index + 1) };
    }
    case "mute":
      if (clip.muted === e.muted) {
        return;
      }
      return { clipId, description: e.muted ? "Mute audio" : "Unmute audio" };
    case "layout":
      if (clip.layout === e.layout) {
        return;
      }
      return { clipId, description: "Layout " + clip.layout + " → " + e.layout };
  }
}

export function prepareReply(p: Project, response: Reply, revision?: Revision) {
  const changes: Array<Change> = [];
  const edits: Reply["edits"] = [];
  const seen = new Set<string>();
  for (const e of proposalReply.parse(response).edits) {
    const summary = describe(p, e, revision);
    if (!summary) {
      continue;
    }
    const key = "id" in e ? e.op + ":" + e.id : e.op === "portrait" ? e.op : JSON.stringify(e);
    if (seen.has(key)) {
      if (edits.some((item) => JSON.stringify(item) === JSON.stringify(e))) {
        continue;
      }
      throw Error("Conflicting changes to the same item. Ask for one change at a time.");
    }
    seen.add(key);
    changes.push(summary);
    edits.push(e);
    // Interpret each operation against the cut produced by its predecessors.
    p = apply(p, [e], revision);
  }
  const answer =
    response.edits.length && !edits.length
      ? "The timeline already matches those changes."
      : response.answer;
  return { response: { answer, edits }, changes, next: p };
}
