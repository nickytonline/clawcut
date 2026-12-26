import { z } from "zod";
import { compile, fps, pauseReview, pauseTarget } from "../out/model.js";

const analysis = z.union([
  z.strictObject({ reason: z.enum(["no-audio", "silent", "incomplete"]) }),
  z.strictObject({ ranges: pauseReview.shape.ranges }),
]);

// These fixed messages contain no paths or private data. MCP clients can read them.
export class PauseScanError extends Error {}

export async function scanPauses(project, selected, at, analyze) {
  const { clips } = compile(project);
  const video = pauseTarget(clips, selected, at);
  if (video?.kind !== "video") {
    throw new PauseScanError("Select a video clip or move the playhead over a recording.");
  }
  if (video.fade) {
    throw new PauseScanError(
      "Turn off the video fade before reviewing pauses. Splitting would repeat it at every cut.",
    );
  }
  const audio = clips.find((c) => c.linkedTo === video.id) ?? video;
  if (!audio.audio) {
    throw new PauseScanError("Choose a video with audible embedded or linked audio.");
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
    throw new PauseScanError(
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

const reviewLabel = "Review in Clawcut";
const applyLabel = (count) => "Apply " + count + (count === 1 ? " cut" : " cuts");
export function cutForm({ included, removedFrames, independent }) {
  const minutes = Math.floor(removedFrames / (60 * fps));
  const seconds = Number(((removedFrames % (60 * fps)) / fps).toFixed(2));
  const saved = [
    minutes && minutes + (minutes === 1 ? " minute" : " minutes"),
    seconds && seconds + (seconds === 1 ? " second" : " seconds"),
  ]
    .filter(Boolean)
    .join(" ");
  return {
    mode: "form",
    message:
      `Clawcut found ${included} ${included === 1 ? "cut" : "cuts"} that would remove ${saved}. You can undo the batch in one step.` +
      (independent
        ? " Independent audio will stay at its original time and may go out of sync."
        : ""),
    requestedSchema: {
      type: "object",
      properties: {
        choice: {
          type: "string",
          title: "What would you like to do?",
          enum: [reviewLabel, applyLabel(included)],
          default: reviewLabel,
        },
      },
      required: ["choice"],
    },
  };
}

export function cutChoice(answer, { included }) {
  if (answer?.action !== "accept") {
    return;
  }
  const parsed = z
    .strictObject({ choice: z.enum([reviewLabel, applyLabel(included)]) })
    .safeParse(answer.content);
  if (!parsed.success) {
    return;
  }
  return parsed.data.choice === reviewLabel ? "review" : "apply";
}
