import { compile, empty, fps, projectSchema, reorder, updateClip } from "./model.js";
import type { Asset, Clip, Project } from "./model.js";
import { clawcutId, parseBloodshotProject } from "./bloodshot-adapter.js";
import type {
  BloodshotRate,
  NormalizedBloodshotProject,
  NormalizedClip,
  NormalizedMedia,
  NormalizedTake,
} from "./bloodshot-adapter.js";

export type MediaProbe = {
  path: string;
  kind: Asset["kind"];
  frames: number;
  audio: boolean;
  width: number;
  height: number;
};

export type SyncDecisionKind =
  | "overlap"
  | "ambiguous-match"
  | "clawcut-wins"
  | "unsupported"
  | "missing-media";

export type SyncDecision = {
  kind: SyncDecisionKind;
  prompt: string;
  bloodshotClipIds: Array<string>;
  clawcutClipIds: Array<string>;
  choices: Array<string>;
};

export type ClipBinding = {
  bloodshotClipId: string;
  clawcutClipId: string;
  mediaId: string;
  path?: string;
};

export type SyncBindings = {
  clips: Record<string, ClipBinding>;
  media: Record<string, string>;
};

export type SyncSnapshot = {
  bloodshot: NormalizedBloodshotProject;
  project: Project;
  bindings: SyncBindings;
};

export type SyncResult = {
  project: Project;
  snapshot: SyncSnapshot;
  decisions: Array<SyncDecision>;
  bloodshot: NormalizedBloodshotProject;
};

export type ProbeCatalog = Record<string, MediaProbe>;

const AUDIO_TRACK_FLOOR = 10;

export function bloodshotFramesToClawcut(frames: number, rate: BloodshotRate): number {
  return Math.round((frames * fps * rate.denominator) / rate.numerator);
}

export function clawcutFramesToBloodshot(frames: number, rate: BloodshotRate): number {
  return Math.round((frames * rate.numerator) / (fps * rate.denominator));
}

export function convertRange(at: number, duration: number, rate: BloodshotRate) {
  const start = bloodshotFramesToClawcut(at, rate);
  const end = bloodshotFramesToClawcut(at + duration, rate);
  return { start, frames: Math.max(1, end - start) };
}

function extension(path: string) {
  const match = /\.([A-Za-z0-9]{1,8})$/.exec(path);
  return (match?.[1] ?? "bin").toLowerCase();
}

function assetPath(id: string, sourcePath: string) {
  return "media/" + id + "." + extension(sourcePath);
}

function pictureClips(project: NormalizedBloodshotProject) {
  return project.clips.filter((clip) => {
    if (!clip.video || isAudioOnly(project, clip)) {
      return false;
    }
    const media = project.media[clip.src];
    return media.kind !== "unknown";
  });
}

function isAudioOnly(project: NormalizedBloodshotProject, clip: NormalizedClip) {
  const media = project.media[clip.src];
  if (!clip.audio) {
    return false;
  }
  if (!clip.video) {
    return true;
  }
  return media.kind === "file" && clip.track >= AUDIO_TRACK_FLOOR;
}

function rangesOverlap(aAt: number, aDur: number, bAt: number, bDur: number) {
  return aAt < bAt + bDur && aAt + aDur > bAt;
}

function overlaps(a: NormalizedClip, b: NormalizedClip) {
  return rangesOverlap(a.at, a.duration, b.at, b.duration);
}

function basename(path: string) {
  return path.split(/[/\\]/).pop() ?? path;
}

function mediaPath(media: NormalizedMedia, probes: ProbeCatalog) {
  return probes[media.id]?.path ?? media.path;
}

function ensureProbe(
  media: NormalizedMedia,
  probes: ProbeCatalog,
  decisions: Array<SyncDecision>,
  clipIds: Array<string>,
): MediaProbe | undefined {
  const probe = probes[media.id];
  if (probe) {
    return probe;
  }
  decisions.push({
    kind: "missing-media",
    prompt:
      media.kind === "take"
        ? "Render the live take " + media.id + " before importing it into Clawcut."
        : "Media " + media.id + " is missing a local probe.",
    bloodshotClipIds: clipIds,
    clawcutClipIds: [],
    choices: ["Provide a rendered file", "Skip this source"],
  });
  return undefined;
}

function makeAsset(id: string, probe: MediaProbe, rate: BloodshotRate): Asset {
  const frames = Math.max(1, bloodshotFramesToClawcut(probe.frames, rate));
  return {
    id,
    name: basename(probe.path).slice(0, 255),
    path: assetPath(id, probe.path),
    kind: probe.kind,
    frames,
    audio: probe.audio,
    width: probe.kind === "audio" ? 0 : probe.width,
    height: probe.kind === "audio" ? 0 : probe.height,
    peaks: [],
  };
}

function audioLane(index: number): Clip["track"] {
  if (index === 0) {
    return "voice";
  }
  if (index === 1) {
    return "music";
  }
  return "clipAudio";
}

function clipSignature(clip: Clip) {
  return [clip.asset ?? "", clip.offset, clip.frames, clip.start, clip.track].join(":");
}

function indexById<T extends { id: string }>(items: Array<T>) {
  return new Map(items.map((item) => [item.id, item]));
}

function matchClip(
  project: Project,
  bloodshot: NormalizedBloodshotProject,
  clip: NormalizedClip,
  probes: ProbeCatalog,
  bindings: SyncBindings | undefined,
  used: Set<string>,
): { clip?: Clip; ambiguous?: Array<Clip> } {
  const clipsById = indexById(project.clips);
  const bound = bindings?.clips[clip.id];
  if (bound) {
    const found = clipsById.get(bound.clawcutClipId);
    if (found && !used.has(found.id)) {
      return { clip: found };
    }
  }
  const byId = clipsById.get(clip.id);
  if (byId && !used.has(byId.id)) {
    return { clip: byId };
  }
  const path = mediaPath(bloodshot.media[clip.src], probes);
  if (!path) {
    return {};
  }
  const assets = new Map(project.assets.map((asset) => [asset.id, asset]));
  const matches = project.clips.filter((item) => {
    if (used.has(item.id) || !item.asset) {
      return false;
    }
    const asset = assets.get(item.asset);
    if (!asset) {
      return false;
    }
    return asset.name === basename(path) || asset.path.endsWith("/" + basename(path));
  });
  if (matches.length === 1) {
    return { clip: matches[0] };
  }
  if (matches.length > 1) {
    return { ambiguous: matches };
  }
  return {};
}

function primaryPictureTrack(clips: Array<NormalizedClip>) {
  return Math.min(...clips.map((clip) => clip.track));
}

function collectOverlapDecisions(
  picture: Array<NormalizedClip>,
  existing: Project,
): Array<SyncDecision> {
  if (!picture.length) {
    return [];
  }
  const decisions: Array<SyncDecision> = [];
  const primary = primaryPictureTrack(picture);
  const lower = picture.filter((clip) => clip.track === primary);
  const higher = picture.filter((clip) => clip.track !== primary);
  for (const overlay of higher) {
    const hits = lower.filter((clip) => overlaps(clip, overlay));
    if (!hits.length) {
      continue;
    }
    const clawcutHits = existing.clips
      .filter((clip) => clip.track === "video" && hits.some((hit) => hit.id === clip.id))
      .map((clip) => clip.id);
    decisions.push({
      kind: existing.clips.length ? "clawcut-wins" : "overlap",
      prompt:
        "Picture clips " +
        [overlay.id, ...hits.map((clip) => clip.id)].join(", ") +
        " overlap. Clawcut keeps its sequential video track" +
        (existing.clips.length ? " and the current Clawcut cut wins." : "."),
      bloodshotClipIds: [overlay.id, ...hits.map((clip) => clip.id)],
      clawcutClipIds: clawcutHits,
      choices: ["Keep the Clawcut video cut", "Replace with the Bloodshot primary track"],
    });
  }
  return decisions;
}

function unsupportedClip(clip: NormalizedClip): SyncDecision | undefined {
  if (clip.hasRamp || clip.speed !== "1") {
    return {
      kind: "unsupported",
      prompt: "Clip " + clip.id + " uses speed or a ramp that Clawcut cannot represent.",
      bloodshotClipIds: [clip.id],
      clawcutClipIds: [],
      choices: ["Skip this clip", "Render a constant-speed replacement"],
    };
  }
}

function buildAssets(
  bloodshot: NormalizedBloodshotProject,
  probes: ProbeCatalog,
  decisions: Array<SyncDecision>,
) {
  const used = new Set<string>();
  const mediaIds: Record<string, string> = {};
  const assets: Array<Asset> = [];
  for (const media of Object.values(bloodshot.media)) {
    const clipIds = bloodshot.clips.filter((clip) => clip.src === media.id).map((clip) => clip.id);
    if (!clipIds.length) {
      continue;
    }
    const probe = ensureProbe(media, probes, decisions, clipIds);
    if (!probe) {
      continue;
    }
    const id = clawcutId(media.id, used);
    mediaIds[media.id] = id;
    assets.push(makeAsset(id, probe, bloodshot.rate));
  }
  return { assets, mediaIds };
}

function placeVideoClips(
  bloodshot: NormalizedBloodshotProject,
  picture: Array<NormalizedClip>,
  mediaIds: Record<string, string>,
  assets: Map<string, Asset>,
  decisions: Array<SyncDecision>,
) {
  const clips: Array<Clip> = [];
  if (!picture.length) {
    return clips;
  }
  const primary = primaryPictureTrack(picture);
  const sequence = picture
    .filter((clip) => clip.track === primary)
    .slice()
    .sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
  let cursor = 0;
  for (const clip of sequence) {
    const unsupported = unsupportedClip(clip);
    if (unsupported) {
      decisions.push(unsupported);
      continue;
    }
    const assetId = mediaIds[clip.src];
    const asset = assetId ? assets.get(assetId) : undefined;
    if (!asset) {
      continue;
    }
    if (clip.at !== cursor) {
      decisions.push({
        kind: "unsupported",
        prompt:
          "Clip " +
          clip.id +
          " starts at Bloodshot frame " +
          clip.at +
          " with a gap or overlap on the primary picture track. Clawcut video is sequential.",
        bloodshotClipIds: [clip.id],
        clawcutClipIds: [],
        choices: ["Close the gap on import", "Keep Clawcut sequential order"],
      });
    }
    const offset = bloodshotFramesToClawcut(clip.in, bloodshot.rate);
    const frames = convertRange(clip.at, clip.duration, bloodshot.rate).frames;
    const available = Math.max(1, asset.frames - offset);
    clips.push({
      id: clawcutId(clip.id),
      asset: asset.id,
      track: "video",
      start: 0,
      offset: Math.min(offset, Math.max(0, asset.frames - 1)),
      frames: Math.min(frames, available),
      layout: "fit",
      muted: !clip.audio || !asset.audio,
      fade: false,
    });
    cursor = clip.at + clip.duration;
  }
  return clips;
}

function placeAudioClips(
  bloodshot: NormalizedBloodshotProject,
  mediaIds: Record<string, string>,
  assets: Map<string, Asset>,
  decisions: Array<SyncDecision>,
) {
  const audio = bloodshot.clips
    .filter((clip) => isAudioOnly(bloodshot, clip))
    .slice()
    .sort((a, b) => a.track - b.track || a.at - b.at);
  const tracks = [...new Set(audio.map((clip) => clip.track))].sort((a, b) => a - b);
  const laneFor = new Map(tracks.map((track, index) => [track, audioLane(index)]));
  const clips: Array<Clip> = [];
  for (const clip of audio) {
    const unsupported = unsupportedClip(clip);
    if (unsupported) {
      decisions.push(unsupported);
      continue;
    }
    const assetId = mediaIds[clip.src];
    const asset = assetId ? assets.get(assetId) : undefined;
    if (!asset) {
      continue;
    }
    const lane = laneFor.get(clip.track) ?? "clipAudio";
    const start = bloodshotFramesToClawcut(clip.at, bloodshot.rate);
    const offset = bloodshotFramesToClawcut(clip.in, bloodshot.rate);
    const frames = convertRange(clip.at, clip.duration, bloodshot.rate).frames;
    const available = Math.max(1, asset.frames - offset);
    const next: Clip = {
      id: clawcutId(clip.id),
      asset: asset.id,
      track: lane,
      start,
      offset: Math.min(offset, Math.max(0, asset.frames - 1)),
      frames: Math.min(frames, available),
      layout: "fit",
      muted: false,
      fade: false,
    };
    if (
      lane !== "clipAudio" &&
      clips.some(
        (other) =>
          other.track === lane && rangesOverlap(other.start, other.frames, next.start, next.frames),
      )
    ) {
      decisions.push({
        kind: "overlap",
        prompt: "Audio clip " + clip.id + " overlaps another clip on " + lane + ".",
        bloodshotClipIds: [clip.id],
        clawcutClipIds: clips.flatMap((other) => (other.track === lane ? [other.id] : [])),
        choices: ["Keep the earlier Clawcut audio clip", "Move this clip to Clip audio"],
      });
      continue;
    }
    clips.push(next);
  }
  return clips;
}

function bindingsFor(
  bloodshot: NormalizedBloodshotProject,
  project: Project,
  mediaIds: Record<string, string>,
  probes: ProbeCatalog,
): SyncBindings {
  const clips: Record<string, ClipBinding> = {};
  const clipsById = indexById(project.clips);
  for (const clip of bloodshot.clips) {
    const clawcut = clipsById.get(clawcutId(clip.id)) ?? clipsById.get(clip.id);
    if (!clawcut) {
      continue;
    }
    clips[clip.id] = {
      bloodshotClipId: clip.id,
      clawcutClipId: clawcut.id,
      mediaId: clip.src,
      path: mediaPath(bloodshot.media[clip.src], probes),
    };
  }
  return { clips, media: mediaIds };
}

function snapshotOf(
  bloodshot: NormalizedBloodshotProject,
  project: Project,
  bindings: SyncBindings,
): SyncSnapshot {
  return { bloodshot, project, bindings };
}

/** One-shot import of a Bloodshot project into a new or existing Clawcut timeline. */
export function importBloodshotProject(
  input: unknown,
  probes: ProbeCatalog,
  current: Project = empty("Bloodshot import"),
): SyncResult {
  const bloodshot = parseBloodshotProject(input);
  const decisions: Array<SyncDecision> = [];
  const picture = pictureClips(bloodshot);
  decisions.push(...collectOverlapDecisions(picture, current));
  const { assets, mediaIds } = buildAssets(bloodshot, probes, decisions);
  const assetMap = new Map(assets.map((asset) => [asset.id, asset]));
  const video = placeVideoClips(bloodshot, picture, mediaIds, assetMap, decisions);
  const audio = placeAudioClips(bloodshot, mediaIds, assetMap, decisions);
  const imported = projectSchema.parse({
    ...empty(current.name === "Untitled" ? "Bloodshot import" : current.name || "Bloodshot import"),
    portrait: bloodshot.size[1] > bloodshot.size[0],
    assets,
    clips: [...video, ...audio],
    notes: current.notes,
    markers: current.markers,
  });
  const project = current.clips.length
    ? mergeImported(current, imported, bloodshot, probes, decisions)
    : imported;
  const bindings = bindingsFor(bloodshot, project, mediaIds, probes);
  return {
    project,
    snapshot: snapshotOf(bloodshot, project, bindings),
    decisions,
    bloodshot,
  };
}

function mergeImported(
  current: Project,
  imported: Project,
  bloodshot: NormalizedBloodshotProject,
  probes: ProbeCatalog,
  decisions: Array<SyncDecision>,
) {
  const used = new Set<string>();
  const nextClips = current.clips.slice();
  const assets = current.assets.slice();
  for (const asset of imported.assets) {
    if (!assets.some((item) => item.id === asset.id)) {
      assets.push(asset);
    }
  }
  const sourcesByClawcutId = new Map(
    bloodshot.clips.map((item) => [clawcutId(item.id), item] as const),
  );
  for (const clip of imported.clips) {
    const source = sourcesByClawcutId.get(clip.id);
    if (!source) {
      nextClips.push(clip);
      continue;
    }
    const matched = matchClip(current, bloodshot, source, probes, undefined, used);
    if (matched.ambiguous) {
      decisions.push({
        kind: "ambiguous-match",
        prompt:
          "Bloodshot clip " +
          source.id +
          " matches more than one Clawcut clip by file path. Choose which clip to update.",
        bloodshotClipIds: [source.id],
        clawcutClipIds: matched.ambiguous.map((item) => item.id),
        choices: matched.ambiguous.map((item) => item.id),
      });
      continue;
    }
    if (matched.clip) {
      used.add(matched.clip.id);
      const index = nextClips.findIndex((item) => item.id === matched.clip?.id);
      if (index >= 0) {
        nextClips[index] = {
          ...matched.clip,
          asset: clip.asset,
          offset: clip.offset,
          frames: clip.frames,
          start: matched.clip.track === "video" ? 0 : clip.start,
          muted: clip.muted,
        };
      }
      continue;
    }
    nextClips.push(clip);
  }
  return projectSchema.parse({ ...current, assets, clips: nextClips });
}

function clipChanged(before: Clip | undefined, after: Clip | undefined) {
  if (!before || !after) {
    return before !== after;
  }
  return clipSignature(before) !== clipSignature(after);
}

function bloodshotClipChanged(
  before: NormalizedClip | undefined,
  after: NormalizedClip | undefined,
) {
  if (!before || !after) {
    return before !== after;
  }
  return (
    before.at !== after.at ||
    before.in !== after.in ||
    before.duration !== after.duration ||
    before.track !== after.track ||
    before.src !== after.src
  );
}

/** Apply Bloodshot trims and reorders onto Clawcut. Clawcut wins when both sides changed. */
export function syncFromBloodshot(
  current: Project,
  nextInput: unknown,
  probes: ProbeCatalog,
  previous: SyncSnapshot,
): SyncResult {
  const next = parseBloodshotProject(nextInput);
  const decisions: Array<SyncDecision> = [];
  const picture = pictureClips(next);
  decisions.push(...collectOverlapDecisions(picture, current));
  let project = current;
  const used = new Set<string>();
  const previousBloodshotClips = indexById(previous.bloodshot.clips);
  const previousClawcutClips = indexById(previous.project.clips);
  const previousVideos = previous.project.clips.filter((clip) => clip.track === "video");
  const nextPrimary = picture
    .filter((clip) => clip.track === primaryPictureTrack(picture))
    .slice()
    .sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));

  for (const clip of next.clips) {
    const matched = matchClip(project, next, clip, probes, previous.bindings, used);
    if (matched.ambiguous) {
      decisions.push({
        kind: "ambiguous-match",
        prompt:
          "Bloodshot clip " +
          clip.id +
          " matches more than one Clawcut clip. Choose which clip should receive the trim or reorder.",
        bloodshotClipIds: [clip.id],
        clawcutClipIds: matched.ambiguous.map((item) => item.id),
        choices: matched.ambiguous.map((item) => item.id),
      });
      continue;
    }
    if (!matched.clip) {
      continue;
    }
    used.add(matched.clip.id);
    const priorBloodshot = previousBloodshotClips.get(clip.id);
    const priorClawcut = previousClawcutClips.get(matched.clip.id);
    const clawcutEdited = clipChanged(priorClawcut, matched.clip);
    const bloodshotEdited = bloodshotClipChanged(priorBloodshot, clip);
    if (clawcutEdited && bloodshotEdited) {
      decisions.push({
        kind: "clawcut-wins",
        prompt:
          "Clip " +
          matched.clip.id +
          " changed in both Clawcut and Bloodshot. Clawcut keeps its trim and order.",
        bloodshotClipIds: [clip.id],
        clawcutClipIds: [matched.clip.id],
        choices: ["Keep the Clawcut edit", "Accept the Bloodshot trim or reorder"],
      });
      continue;
    }
    if (!bloodshotEdited) {
      continue;
    }
    const offset = bloodshotFramesToClawcut(clip.in, next.rate);
    const frames = convertRange(clip.at, clip.duration, next.rate).frames;
    const start = matched.clip.track === "video" ? 0 : bloodshotFramesToClawcut(clip.at, next.rate);
    project = updateClip(project, {
      ...matched.clip,
      offset,
      frames,
      start,
    });
  }

  const currentVideos = project.clips.filter((clip) => clip.track === "video");
  const previousOrder = previousVideos.map((clip) => clip.id).join(",");
  const currentOrder = currentVideos.map((clip) => clip.id).join(",");
  const nextOrder = nextPrimary
    .map((clip) => previous.bindings.clips[clip.id]?.clawcutClipId ?? clawcutId(clip.id))
    .filter((id) => currentVideos.some((clip) => clip.id === id));
  if (nextOrder.length === currentVideos.length && nextOrder.join(",") !== currentOrder) {
    if (currentOrder !== previousOrder) {
      decisions.push({
        kind: "clawcut-wins",
        prompt: "Video order changed in both Clawcut and Bloodshot. Clawcut keeps its order.",
        bloodshotClipIds: nextPrimary.map((clip) => clip.id),
        clawcutClipIds: currentVideos.map((clip) => clip.id),
        choices: ["Keep the Clawcut order", "Accept the Bloodshot reorder"],
      });
    } else {
      for (const [index, id] of nextOrder.entries()) {
        project = reorder(project, id, index);
      }
    }
  }

  project = projectSchema.parse(project);
  const bindings = previous.bindings;
  return {
    project,
    snapshot: snapshotOf(next, project, bindings),
    decisions,
    bloodshot: next,
  };
}

/** Write Clawcut trims and video order back into a Bloodshot v0.1 document. Clawcut stays canonical. */
export function syncToBloodshot(
  project: Project,
  bloodshotInput: unknown,
  snapshot: SyncSnapshot,
): NormalizedBloodshotProject {
  const bloodshot = parseBloodshotProject(bloodshotInput);
  const plan = compile(project);
  const clipsById = indexById(project.clips);
  const compiledById = indexById(plan.clips);
  const clips = bloodshot.clips.map((clip) => {
    const binding = snapshot.bindings.clips[clip.id];
    const clawcut = binding ? clipsById.get(binding.clawcutClipId) : clipsById.get(clip.id);
    if (!clawcut) {
      return clip;
    }
    const compiled = compiledById.get(clawcut.id);
    const at =
      clawcut.track === "video"
        ? clawcutFramesToBloodshot(compiled?.start ?? 0, bloodshot.rate)
        : clawcutFramesToBloodshot(clawcut.start, bloodshot.rate);
    return {
      ...clip,
      at,
      in: clawcutFramesToBloodshot(clawcut.offset, bloodshot.rate),
      duration: Math.max(1, clawcutFramesToBloodshot(clawcut.frames, bloodshot.rate)),
    };
  });
  const videoOrder = project.clips.filter((clip) => clip.track === "video").map((clip) => clip.id);
  clips.sort((a, b) => {
    const aId = snapshot.bindings.clips[a.id]?.clawcutClipId ?? a.id;
    const bId = snapshot.bindings.clips[b.id]?.clawcutClipId ?? b.id;
    const aIndex = videoOrder.indexOf(aId);
    const bIndex = videoOrder.indexOf(bId);
    if (aIndex >= 0 && bIndex >= 0) {
      return aIndex - bIndex;
    }
    return a.track - b.track || a.at - b.at;
  });
  return { ...bloodshot, clips };
}

/** Parse Bloodshot JSON after a re-render and slot updated media with the cut's in/out points. */
export function renderAndUpdate(
  current: Project,
  nextInput: unknown,
  probes: ProbeCatalog,
  previous: SyncSnapshot,
): SyncResult {
  const synced = syncFromBloodshot(current, nextInput, probes, previous);
  const next = synced.bloodshot;
  const decisions = synced.decisions.slice();
  let project = synced.project;
  const assets = project.assets.slice();
  const mediaIds = Object.assign({}, previous.bindings.media);
  let clips = project.clips.slice();
  const previousBindings = Object.values(previous.bindings.clips);
  const pathByMedia = new Map(previousBindings.map((binding) => [binding.mediaId, binding.path]));
  const nextClipsById = indexById(next.clips);

  for (const media of Object.values(next.media)) {
    const probe = probes[media.id];
    if (!probe) {
      continue;
    }
    const previousPath = pathByMedia.get(media.id);
    const pathChanged = previousPath !== undefined && previousPath !== probe.path;
    const assetId = mediaIds[media.id] ?? previous.bindings.media[media.id];
    const assetsById = indexById(assets);
    if (!pathChanged && assetId && assetsById.has(assetId)) {
      const existing = assetsById.get(assetId);
      const nextFrames = Math.max(1, bloodshotFramesToClawcut(probe.frames, next.rate));
      if (existing && existing.frames !== nextFrames) {
        const replacement = makeAsset(existing.id, probe, next.rate);
        const index = assets.findIndex((asset) => asset.id === existing.id);
        assets[index] = { ...replacement, path: existing.path, name: existing.name };
      }
      continue;
    }
    const used = new Set(assets.map((asset) => asset.id));
    const id = clawcutId(media.id + "_r", used);
    const asset = makeAsset(id, probe, next.rate);
    assets.push(asset);
    mediaIds[media.id] = asset.id;
    const bindingsByClip = new Map<string, ClipBinding>();
    for (const item of previousBindings) {
      if (item.mediaId === media.id) {
        bindingsByClip.set(item.clawcutClipId, item);
      }
    }
    clips = clips.map((clip) => {
      const binding = bindingsByClip.get(clip.id);
      if (!binding) {
        return clip;
      }
      const source = nextClipsById.get(binding.bloodshotClipId);
      if (!source) {
        return clip;
      }
      const offset = bloodshotFramesToClawcut(source.in, next.rate);
      const frames = convertRange(source.at, source.duration, next.rate).frames;
      return {
        ...clip,
        asset: asset.id,
        offset,
        frames: Math.min(frames, Math.max(1, asset.frames - offset)),
      };
    });
  }

  project = projectSchema.parse({ ...project, assets, clips });
  const bindings = bindingsFor(next, project, mediaIds, probes);
  return {
    project,
    snapshot: snapshotOf(next, project, bindings),
    decisions,
    bloodshot: next,
  };
}

type SerializedMedia =
  | string
  | {
      type: "take";
      take: NormalizedTake;
      size?: [number, number];
    };

export function serializeBloodshotProject(project: NormalizedBloodshotProject) {
  const media: Record<string, SerializedMedia> = {};
  for (const entry of Object.values(project.media)) {
    if (entry.kind === "take" && entry.take) {
      media[entry.id] = {
        type: "take",
        take: {
          schema: "motion.take/1",
          film: entry.take.film,
          values: entry.take.values,
        },
        size: entry.size,
      };
    } else if (entry.path) {
      media[entry.id] = entry.path;
    }
  }
  return {
    version: 1 as const,
    size: project.size,
    rate: project.rate.text,
    media,
    clips: project.clips.map((clip) => ({
      id: clip.id,
      src: clip.src,
      at: clip.at,
      in: clip.in,
      duration: clip.duration,
      track: clip.track,
      clock: clip.clock === "time" ? undefined : clip.clock,
      audio: clip.audio ? undefined : false,
      video: clip.video ? undefined : false,
    })),
  };
}
