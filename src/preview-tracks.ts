import { core } from "./blood.js";
import { runningTracks } from "./audio";
import type { compile } from "./model";

type Plan = ReturnType<typeof compile>;
type Item = Plan["clips"][number];

export function clipOpacity(clip: Item, elapsed: number) {
  const { frames, fade } = clip;
  if (!fade || frames < 4) {
    return 1;
  }
  const { fadeFrames = 9, leadFrames = 0, tailFrames = 0 } = clip.cardTiming ?? {};
  const mode = fade === "in" ? 1 : fade === "out" ? 2 : 3;
  return core.cc_opacity(frames, elapsed, mode, fadeFrames, leadFrames, tailFrames);
}

export function previewTracks(plan: Plan) {
  return runningTracks(plan.clips, plan.duration);
}
