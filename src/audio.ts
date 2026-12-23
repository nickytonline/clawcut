import { compile, extraction, projectSchema, uid, namedClips } from "./model.js";
import type { Asset, Clip, Extraction, Project } from "./model.js";
import type { Skill } from "./skills.js";

export function planAudio(p: Project, input: Extraction) {
  const { clipIds, stream = 0 } = extraction.parse(input);
  const plan = compile(p);
  const targets = new Set(clipIds);
  const assets = new Map(p.assets.map((a) => [a.id, a]));
  const recordings = new Map<string, Asset>();
  for (const asset of p.assets) {
    const origin = asset.extractedFrom;
    if (asset.kind === "audio" && origin?.stream === stream && !recordings.has(origin.asset)) {
      recordings.set(origin.asset, asset);
    }
  }
  const sources = new Map<string, Asset>();
  const existing = new Map<string, Asset>();
  const eligible: Array<string> = [];
  const silent: Array<string> = [];
  const duplicates: Array<string> = [];
  for (const clip of plan.clips) {
    if (!targets.delete(clip.id)) {
      continue;
    }
    const source = clip.asset ? assets.get(clip.asset) : undefined;
    if (
      source?.kind !== "video" ||
      !source.audio ||
      (source.audioStreams !== undefined && stream >= source.audioStreams)
    ) {
      silent.push(clip.id);
      continue;
    }
    const wav = recordings.get(source.id);
    if (
      plan.clips.some(
        (c) =>
          c.linkedTo === clip.id ||
          (wav &&
            c.asset === wav.id &&
            c.start === clip.start &&
            c.offset === clip.offset &&
            c.frames === clip.frames),
      )
    ) {
      duplicates.push(clip.id);
      continue;
    }
    eligible.push(clip.id);
    if (wav) {
      existing.set(source.id, wav);
    } else {
      sources.set(source.id, source);
    }
  }
  if (targets.size) {
    throw Error("A selected clip no longer exists.");
  }
  if (p.assets.length + sources.size > 500 || p.clips.length + eligible.length > 500) {
    throw Error("Extraction would exceed the 500 asset or clip limit. Select fewer clips.");
  }
  const skipped = [
    silent.length && silent.length + " without the requested audio",
    duplicates.length && duplicates.length + " already extracted",
  ]
    .filter(Boolean)
    .join(", ");
  const message =
    (eligible.length
      ? "Extract audio from " +
        eligible.length +
        (eligible.length === 1 ? " clip" : " clips") +
        " and link it below the video."
      : "No audio to extract.") + (skipped ? " Skipped " + skipped + "." : "");
  return { eligible, sources, existing, stream, message, silent, duplicates };
}

export function placeAudio(p: Project, plan: ReturnType<typeof planAudio>, created: Array<Asset>) {
  const audio = new Map(plan.existing);
  for (const asset of created) {
    if (asset.extractedFrom?.stream !== plan.stream || asset.kind !== "audio" || !asset.audio) {
      throw Error("Invalid extracted audio.");
    }
    audio.set(asset.extractedFrom.asset, asset);
  }
  const added: Array<Clip> = [];
  const eligible = new Set(plan.eligible);
  const clips = p.clips.map((c) => {
    if (!eligible.has(c.id)) {
      return c;
    }
    const wav = c.asset && audio.get(c.asset);
    if (!wav) {
      throw Error("Missing extracted sound.");
    }
    added.push({
      id: uid(),
      asset: wav.id,
      track: "clipAudio",
      linkedTo: c.id,
      start: 0,
      frames: c.frames,
      offset: c.offset,
      layout: "fit",
      fade: false,
      muted: c.muted,
    });
    return { ...c, muted: true };
  });
  const reused = new Set([...plan.existing.values()].map((a) => a.id));
  return projectSchema.parse({
    ...p,
    assets: [
      ...p.assets.map((a) => (reused.has(a.id) ? { ...a, timelineOnly: undefined } : a)),
      ...created,
    ],
    clips: [...clips, ...added],
  });
}

// Unlinked audio can stay put when picture edits move a linked pair across it.
// Pack overlapping clips onto separate rows for both the timeline and playback.
export function audioRows(clips: ReturnType<typeof compile>["clips"]) {
  const rows: Array<typeof clips> = [];
  for (const clip of clips
    .filter((c) => c.track === "clipAudio")
    .sort((a, b) => a.start - b.start)) {
    const row = rows.find((items) => {
      const last = items.at(-1);
      return last && last.start + last.frames <= clip.start;
    });
    if (row) {
      row.push(clip);
    } else {
      rows.push([clip]);
    }
  }
  return rows;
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
