import { audioRows } from "./audio";
import type { compile } from "./model";

type Plan = ReturnType<typeof compile>;
type Item = Plan["clips"][number];

export function clipOpacity(clip: Item, elapsed: number) {
  const { frames, fade } = clip;
  if (!fade || frames < 4) {
    return 1;
  }
  const { fadeFrames = 9, leadFrames = 0, tailFrames = 0 } = clip.cardTiming ?? {};
  const count = Math.min(fadeFrames, Math.floor(frames / 2));
  const limit = Math.max(0, Math.floor((frames - 1) / 2) - count);
  return Math.min(
    1,
    fade === "out" ? 1 : Math.max(0, elapsed - Math.min(limit, leadFrames)) / count,
    fade === "in" ? 1 : Math.max(0, frames - elapsed - Math.min(limit, tailFrames)) / count,
  );
}

// Starting a second decoder early at a split can queue the same samples twice.
// Keep continuous audio on one player without changing the editable clips.
function continuousAudio(track: Array<Item>) {
  const spans: Array<Item> = [];
  for (const clip of track) {
    // A different recording may overlap the split on the Clip audio track.
    const index = spans.findLastIndex(
      (span) =>
        span.asset === clip.asset &&
        span.start + span.frames === clip.start &&
        span.offset + span.frames === clip.offset,
    );
    if (index === -1) {
      spans.push(clip);
    } else {
      const previous = spans[index];
      spans[index] = { ...previous, frames: previous.frames + clip.frames };
    }
  }
  return spans;
}

export function previewTracks(plan: Plan) {
  const clips = plan.clips
    .filter((c) => c.start < plan.duration && (c.track === "video" || c.audio))
    .sort((a, b) => a.start - b.start);
  const track = (name: Item["track"]) => clips.filter((c) => c.track === name);
  return [
    track("video"),
    continuousAudio(track("voice")),
    continuousAudio(track("music")),
    // Allocate rows after joining splits so a newly freed row cannot break continuity.
    ...audioRows(continuousAudio(track("clipAudio"))),
  ];
}
