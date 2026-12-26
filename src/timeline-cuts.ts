import { previewWindow } from "./cut-review";
import { compile, updateClip } from "./model";
import type { Project } from "./model";

type Plan = ReturnType<typeof compile>;
type Segment = Plan["clips"][number];
export type TimelineCut = {
  key: string;
  at: number;
  clipId: string;
  name: string;
  kind: "Split" | "Trimmed start" | "Trimmed end" | "Join" | "Source gap";
  skipped: number;
  sourceStart: number;
  blocked?: boolean;
};

// Identify the two source edges, not the absolute playhead time. An earlier
// ripple edit moves a join without changing what was reviewed there.
function edge(clip: Segment | undefined, end: boolean) {
  return clip && [clip.id, clip.asset, clip.offset + (end ? clip.frames : 0)];
}

export function timelineCuts(p: Project, plan: Plan): Array<TimelineCut> {
  const assets = new Map(p.assets.map((a) => [a.id, a]));
  const picture = plan.clips.filter((c) => c.track === "video");
  const cuts: Array<TimelineCut> = [];
  for (let i = 0; i <= picture.length; i++) {
    const left = picture[i - 1];
    const right = picture[i];
    const source = left?.asset && assets.get(left.asset);
    const trimmedEnd =
      left?.kind === "video" && source && left.offset + left.frames < source.frames;
    const trimmedStart = right?.kind === "video" && right.offset > 0;
    // Placing whole recordings, cards or stills is not a split or trim.
    if (!trimmedStart && !trimmedEnd) {
      continue;
    }
    const same = left && right && left.asset === right.asset;
    const gap = same ? right.offset - (left.offset + left.frames) : undefined;
    // Fill an interior gap by extending the outgoing piece. This preserves
    // the incoming clip's opening hold, layout and audio settings.
    const clip = trimmedStart && !same ? right : left;
    const skipped =
      gap !== undefined
        ? Math.max(0, gap)
        : trimmedStart && !trimmedEnd
          ? right.offset
          : trimmedEnd && !trimmedStart && source
            ? source.frames - left.offset - left.frames
            : 0;
    const sourceStart = clip === right ? right.offset - skipped : left.offset + left.frames;
    // A split followed by a move, insert or replacement can look like a trim.
    // Never extend through frames already in use, even if only part of this
    // range overlaps. There is no single unambiguous removal in that case.
    const inUse =
      skipped > 0 &&
      picture.some(
        (other) =>
          other.asset === clip.asset &&
          other.offset < sourceStart + skipped &&
          other.offset + other.frames > sourceStart,
      );
    cuts.push({
      key: JSON.stringify([edge(left, true), edge(right, false)]),
      at: right?.start ?? left.start + left.frames,
      clipId: clip.id,
      name: assets.get(clip.asset ?? "")?.name ?? "Video",
      kind:
        inUse && left && right
          ? "Join"
          : gap === 0
            ? "Split"
            : gap !== undefined && gap > 0
              ? "Source gap"
              : trimmedStart && trimmedEnd
                ? "Join"
                : trimmedStart
                  ? "Trimmed start"
                  : "Trimmed end",
      skipped: inUse ? 0 : skipped,
      sourceStart,
      blocked: !!(clip === right && clip.openingHold),
    });
  }
  return cuts;
}

// A source-only audition must not play unrelated music or narration from
// the shortened timeline. Keep the recording and its linked sound together.
export function timelineExample(plan: Plan, cut: TimelineCut, removed: boolean) {
  if (!removed || !cut.skipped) {
    return previewWindow(plan, cut.at);
  }
  const clips = plan.clips.flatMap((c) =>
    c.id === cut.clipId || c.linkedTo === cut.clipId
      ? [
          {
            ...c,
            start: 0,
            offset: cut.sourceStart,
            frames: cut.skipped,
            openingHold: undefined,
            fade: false,
          },
        ]
      : [],
  );
  return previewWindow({ ...plan, clips, duration: cut.skipped }, 0, cut.skipped, 0);
}

export function withFootage(p: Project, cut: TimelineCut) {
  const restored = restoreFootage(p, cut.key);
  if (restored) {
    return previewWindow(compile(restored), cut.at, cut.at + cut.skipped);
  }
}

// At a join the selected outgoing clip ends just before the incoming one starts.
export function frameInCut(plan: Plan, cut: TimelineCut) {
  const clip = plan.clips.find((c) => c.id === cut.clipId);
  return clip ? Math.min(cut.at, clip.start + clip.frames - 1) : cut.at;
}

// Re-resolve the exact join so a stale row cannot extend a different clip.
export function restoreFootage(p: Project, key: string) {
  const cut = timelineCuts(p, compile(p)).find((candidate) => candidate.key === key);
  if (!cut?.skipped || cut.blocked) {
    return;
  }
  const clip = p.clips.find((c) => c.id === cut.clipId);
  if (!clip) {
    return;
  }
  return updateClip(p, {
    ...clip,
    offset: Math.min(cut.sourceStart, clip.offset),
    frames: clip.frames + cut.skipped,
  });
}
