import { z } from "zod";
import { blood } from "./blood.js";
import { fps } from "./model";
import type { Project, compile } from "./model";

const cuesSchema = z.array(z.strictObject({ start: z.int(), end: z.int(), text: z.string() }));
export type Caption = z.infer<typeof cuesSchema>[number];

export function previewCaptions(markers: Project["markers"], duration: number): Array<Caption> {
  return cuesSchema.parse(blood({ op: "captions", markers, duration, fps }));
}

// HTMLTrackElement.ERROR
const loadFailed = 3;

function clipCues(
  clip: ReturnType<typeof compile>["clips"][number],
  captions: Array<Caption>,
): Array<VTTCue> {
  const cues: Array<VTTCue> = [];
  for (const { start, end, text } of captions) {
    if (start >= clip.start + clip.frames) {
      break;
    }
    if (end > clip.start) {
      cues.push(
        new VTTCue(
          (clip.offset + Math.max(0, start - clip.start)) / fps,
          (clip.offset + Math.min(clip.frames, end - clip.start)) / fps,
          text.replaceAll("&", "&amp;").replaceAll("<", "&lt;"),
        ),
      );
    }
  }
  return cues;
}

// Native tracks use source time. The visible caption follows the timeline
// clock instead so it also covers cards, held frames and overlapping tracks.
export function attachCaptions(
  node: HTMLTrackElement | null,
  clip: ReturnType<typeof compile>["clips"][number],
  captions: Array<Caption>,
) {
  if (!node?.track || !captions.length) {
    return;
  }
  const track = node.track;
  track.mode = "hidden";
  const cues = clipCues(clip, captions);
  const add = () => {
    for (const cue of cues) {
      track.addCue(cue);
    }
  };
  // Chromium fails the load of a track without a source shortly after it is
  // enabled, and clears its cues when it does. Cues added after that remain.
  if (node.readyState === loadFailed) {
    add();
  } else {
    node.addEventListener("error", add, { once: true });
  }
  return () => {
    node.removeEventListener("error", add);
    const attached = new Set(track.cues);
    for (const cue of cues) {
      if (attached.has(cue)) {
        track.removeCue(cue);
      }
    }
  };
}
