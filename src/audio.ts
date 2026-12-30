import { z } from "zod";
import { blood } from "./blood.js";
import {
  changeCut,
  sources as sourceData,
  extraction,
  projectSchema,
  uid,
  namedClips,
} from "./model.js";
import type { Asset, compile, Extraction, Project } from "./model.js";
import type { Skill } from "./skills.js";

const extractionPlan = z.strictObject({
  sources: z.array(z.int().nonnegative()),
  existing: z.array(z.int().nonnegative()),
  eligible: z.array(z.string()),
  silent: z.array(z.string()),
  duplicates: z.array(z.string()),
  message: z.string(),
});

export function planAudio(p: Project, input: Extraction) {
  const { clipIds, stream = 0 } = extraction.parse(input);
  const result = extractionPlan.parse(
    blood({
      op: "extraction",
      clips: p.clips,
      assets: sourceData(p.assets),
      clipIds,
      stream,
    }),
  );
  const sources = new Map<string, Asset>();
  const existing = new Map<string, Asset>();
  for (const i of result.sources) {
    sources.set(p.assets[i].id, p.assets[i]);
  }
  for (const i of result.existing) {
    const wav = p.assets[i];
    if (wav.extractedFrom) {
      existing.set(wav.extractedFrom.asset, wav);
    }
  }
  return { ...result, stream, sources, existing };
}

export function placeAudio(p: Project, plan: ReturnType<typeof planAudio>, created: Array<Asset>) {
  const audio = new Map(plan.existing);
  for (const asset of created) {
    if (asset.extractedFrom?.stream !== plan.stream || asset.kind !== "audio" || !asset.audio) {
      throw Error("Invalid extracted audio.");
    }
    audio.set(asset.extractedFrom.asset, asset);
  }
  const eligible = new Set(plan.eligible);
  const tracks = p.clips
    .filter((c) => eligible.has(c.id))
    .map((c) => {
      const wav = c.asset && audio.get(c.asset);
      if (!wav) {
        throw Error("Missing extracted sound.");
      }
      return { clipId: c.id, asset: wav.id, fresh: uid() };
    });
  const reused = new Set([...plan.existing.values()].map((a) => a.id));
  return projectSchema.parse({
    ...changeCut(p, { op: "placeAudio", audio: tracks }),
    assets: [
      ...p.assets.map((a) => (reused.has(a.id) ? { ...a, timelineOnly: undefined } : a)),
      ...created,
    ],
  });
}

type Clips = ReturnType<typeof compile>["clips"];

const trackRows = z.array(
  z.array(z.strictObject({ index: z.int().nonnegative(), frames: z.int().positive() })),
);
export function runningTracks(clips: Clips, duration?: number): Array<Clips> {
  const rows = trackRows.parse(
    blood({
      op: "tracks",
      duration,
      preview: duration !== undefined,
      clips: clips.map(({ track, asset, offset, start, frames, audio }) => ({
        track,
        asset,
        offset,
        start,
        frames,
        audio,
      })),
    }),
  );
  return rows.map((row) =>
    row.map(({ index, frames }) => {
      const clip = clips[index];
      return frames === clip.frames ? clip : { ...clip, frames };
    }),
  );
}

export function audioRows(clips: Clips) {
  return runningTracks(clips);
}

export function audioProposal(p: Project, input: Extraction) {
  const { eligible, message } = planAudio(p, input);
  return { answer: message, edits: [], ...(eligible.length ? { extraction: input } : null) };
}

// Only literal requests and the bundled command take the model-free route.
export function localExtraction(
  p: Project,
  question: string,
  selected?: string,
  skill?: Skill,
  batch: Array<string> = [],
) {
  const slash = skill?.builtIn && skill.name === "extract-audio";
  const match =
    /^(?:(?:can|could|would) you )?(?:please )?(?:extract|detach|separate) (?:the )?(?:audio|sound)(?: (?:from|for|on) (.+?))?[.!?]*$/i.exec(
      question.trim(),
    );
  if (!slash && (skill || !match)) {
    return;
  }
  const target = (match?.[1] ?? (slash && !match ? question : "")).trim();
  let clipIds: Array<string>;
  if (!target || /^(?:this|the selected|selected|current)(?: video)?(?: clips?)?$/i.test(target)) {
    clipIds = selected
      ? batch.includes(selected) && !/^this/i.test(target)
        ? batch
        : [selected]
      : [];
  } else if (/^(?:all|every)(?: the)?(?: video)?(?: clips?| videos?)?$/i.test(target)) {
    clipIds = p.clips.filter((c) => c.track === "video" && !c.card && c.asset).map((c) => c.id);
  } else if (slash && target.split(/[ ,]+/).every((id) => p.clips.some((c) => c.id === id))) {
    clipIds = target.split(/[ ,]+/);
  } else {
    const named = namedClips(p, target).filter((id) =>
      p.clips.some((c) => c.id === id && c.track === "video"),
    );
    if (!slash && named.length !== 1) {
      return;
    }
    clipIds = named.length === 1 ? named : [];
  }
  if (!clipIds.length) {
    return {
      answer: "Select a video clip, specify clip IDs or use /extract-audio all.",
      edits: [],
    };
  }
  try {
    return audioProposal(p, { clipIds });
  } catch {
    return { answer: "Choose fewer clips and check the project limits.", edits: [] };
  }
}
