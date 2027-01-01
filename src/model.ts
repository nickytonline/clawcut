import { blood, core } from "./blood.js";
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
const manifest = z.strictObject({
  corrections: z
    .array(
      z
        .strictObject({
          asset: id,
          startMs: z.int().nonnegative(),
          endMs: z.int().positive(),
          text: z.string().trim().min(1).max(160),
        })
        .refine((c) => c.startMs < c.endMs),
    )
    .max(5000)
    .optional(),
  version: z.literal(1),
  name: z.string().trim().min(1).max(100),
  portrait: z.boolean(),
  assets: z.array(assetSchema).max(500),
  cardDefaults: cardStyle.optional(),
  cards: z.array(cardAsset).max(500).optional(),
  clips: z.array(clipSchema).max(500),
  notes: z.array(noteSchema).max(500),
  markers: z.array(marker).max(5000),
});

const layers = manifest.pick({
  portrait: true,
  clips: true,
  notes: true,
  markers: true,
  cards: true,
});
const validationMessages = z.array(z.string());
export const projectSchema = manifest.superRefine((p, ctx) => {
  for (const message of validationMessages.parse(
    blood({
      op: "validate",
      cut: editCut(p),
      assets: sources(p.assets),
    }),
  )) {
    ctx.addIssue({ code: "custom", message });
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
  const short = { "1080p": 1080, "1440p": 1440, "4K": 2160 }[resolution];
  const long = core.cc_width(short);
  return portrait ? { width: short, height: long } : { width: long, height: short };
}

export function sources(assets: Array<Asset>) {
  return assets.map(({ id, kind, frames, audio, audioStreams, extractedFrom, width, height }) => ({
    id,
    kind,
    frames,
    audio,
    audioStreams,
    extractedFrom,
    width,
    height,
  }));
}

function editCut({ portrait, clips, notes, markers, cards }: Project) {
  return { portrait, clips, notes, markers, cards };
}

const placement = clipSchema.extend({
  start: z.int().nonnegative(),
  kind: assetSchema.shape.kind.optional(),
  audio: z.boolean().optional(),
  audioStreams: assetSchema.shape.audioStreams,
  extracted: z.literal(true).optional(),
  width: assetSchema.shape.width.optional(),
  height: assetSchema.shape.height.optional(),
});
const timelineSchema = z.strictObject({
  fps: z.int(),
  duration: z.int(),
  clips: z.array(placement),
});
const publicSchema = timelineSchema.extend({
  assets: z.array(
    z.strictObject(assetSchema.shape).pick({
      id: true,
      name: true,
      frames: true,
      kind: true,
      width: true,
      height: true,
      audio: true,
      audioStreams: true,
    }),
  ),
  portrait: z.boolean(),
  cards: manifest.shape.cards,
  notes: z.array(noteSchema.extend({ at: z.int().nonnegative() })),
  markers: manifest.shape.markers,
  captionSources: z.strictObject({ audio: z.boolean(), markers: z.boolean() }),
});

export function compile(p: Project, resolution: ExportResolution = "1080p") {
  const timeline = timelineSchema.parse(
    blood({
      op: "compile",
      clips: p.clips,
      assets: sources(p.assets),
    }),
  );
  const paths = new Map(p.assets.map((a) => [a.id, a.path]));
  return {
    ...timeline,
    ...exportDimensions(resolution, p.portrait),
    clips: timeline.clips.map((c) => ({ ...c, path: c.asset ? paths.get(c.asset) : undefined })),
  };
}

export function publicTimeline(p: Project) {
  return publicSchema.parse(
    blood({
      op: "snapshot",
      cut: editCut(p),
      assets: sources(p.assets).map((source, i) => ({ ...source, name: p.assets[i].name })),
    }),
  );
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
export function changeCut(p: Project, request: object): Project {
  const cut = layers.parse(
    blood({
      ...request,
      cut: editCut(p),
      assets: sources(p.assets),
      defaults: p.cardDefaults ?? systemCardStyle,
    }),
  );
  // A detached clip keeps an explicit empty link in the editor. JSON omits it.
  for (const clip of cut.clips) {
    if (clip.track === "clipAudio") {
      clip.linkedTo ??= undefined;
    }
  }
  return { ...p, ...cut };
}
function modify(p: Project, edit: object): Project {
  return changeCut(p, { op: "edit", edits: [edit], revision: null });
}
export function unlink(p: Project, target: string): Project {
  return modify(p, { op: "unlink", id: target });
}
export function updateClip(p: Project, next: Clip): Project {
  return modify(p, { op: "update", next });
}
export function removeClips(p: Project, targets: Set<string>, paired = true): Project {
  return modify(p, { op: "removeClips", targets: [...targets], paired });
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
  if (p.corrections?.length) {
    const ids = new Set(assets.map((a) => a.id));
    const corrections = p.corrections.filter((c) => ids.has(c.asset));
    if (corrections.length !== p.corrections.length) {
      return { ...p, assets, corrections };
    }
  }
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
  return modify(p, { op: "saveCard", title: card, next: placement });
}

export function addClip(
  p: Project,
  a: LibraryAsset,
  track: Clip["track"],
  at?: number,
  clipId: string = uid(),
): Project {
  return projectSchema.parse(
    modify(p, {
      op: "add",
      asset: a.id,
      kind: a.kind,
      frames: a.frames,
      track,
      at,
      fresh: clipId,
      title: a.kind === "card" ? a : undefined,
    }),
  );
}
export function reorder(p: Project, target: string, index: number) {
  return modify(p, { op: "move", id: target, index });
}
// Trimming past a hold removes it. Splitting inside it keeps the same source
// frame on both sides of the cut. Extending earlier reveals the original video.
export function shiftedHold(c: Clip, delta: number) {
  return core.cc_shift_hold(c.openingHold ?? 0, delta) || undefined;
}
export function split(p: Project, target: string, at: number) {
  return projectSchema.parse(
    modify(p, { op: "split", id: target, at, fresh: uid(), second: uid() }),
  );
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
  return projectSchema.parse(modify(p, { op: "card", text, position, frames, fresh: uid() }));
}

export function apply(p: Project, edits: Reply["edits"], revision?: Revision) {
  const commands = z
    .array(operation)
    .max(10)
    .parse(edits)
    .map((e) => {
      switch (e.op) {
        case "insert":
          return { ...e, fresh: e.id };
        case "split":
          return { ...e, fresh: uid(), second: uid() };
        case "retitle":
          return { ...e, fresh: uid(), displayName: e.text.replaceAll(/\s+/g, " ") };
        case "comment":
        case "beat":
        case "card":
        case "place":
          return { ...e, fresh: uid() };
        default:
          return e;
      }
    });
  return projectSchema.parse(
    changeCut(p, { op: "edit", edits: commands, revision: revision ?? null }),
  );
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
  projectPlan?: ReturnType<typeof compile>,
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
  const plan = projectPlan ?? compile(p);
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
  if (JSON.stringify(old.corrections) !== JSON.stringify(p.corrections)) {
    result.push("Transcript corrected");
  }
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
