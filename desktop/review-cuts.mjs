import { z } from "zod";
import { compile, pauseReview } from "../out/model.js";

const analysis = z.union([
  z.strictObject({ reason: z.enum(["no-audio", "silent", "incomplete"]) }),
  z.strictObject({ ranges: pauseReview.shape.ranges }),
]);

export async function scanPauses(project, selected, at, analyze) {
  const { clips } = compile(project);
  const target = selected
    ? clips.find((c) => c.id === selected)
    : clips.find((c) => c.track === "video" && c.start <= at && at < c.start + c.frames);
  const video = target?.linkedTo ? clips.find((c) => c.id === target.linkedTo) : target;
  if (video?.kind !== "video") {
    throw Error("Select a video clip or move the playhead over a recording.");
  }
  if (video.fade) {
    throw Error(
      "Turn off the video fade before reviewing pauses. Splitting would repeat it at every cut.",
    );
  }
  const audio = clips.find((c) => c.linkedTo === video.id) ?? video;
  if (!audio.audio) {
    throw Error("Choose a video with audible embedded or linked audio.");
  }
  const result = analysis.parse(
    await analyze({
      op: "review-pauses",
      path: audio.path,
      offset: audio.offset,
      frames: audio.frames,
    }),
  );
  if ("reason" in result) {
    throw Error(
      {
        "no-audio": "No audio stream was found.",
        silent: "The whole clip is quiet. There are no clear pauses between sounds.",
        incomplete: "The audio does not cover the selected video.",
      }[result.reason],
    );
  }
  let previous = 0;
  for (const { start, end } of result.ranges) {
    if (start <= previous || end - start < 9 || end >= video.frames) {
      throw Error("Invalid pause boundaries.");
    }
    previous = end;
  }
  return { clipId: video.id, ranges: result.ranges };
}
