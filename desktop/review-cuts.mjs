import { z } from "zod";
import { compile, fps, pauseReview } from "../out/model.js";

const analysis = z.union([
  z.strictObject({ reason: z.enum(["no-audio", "silent", "incomplete"]) }),
  z.strictObject({
    ranges: z.array(pauseReview.shape.ranges.element.pick({ start: true, end: true })).max(43_200),
  }),
]);

// These fixed messages contain no paths or private data. MCP clients can read them.
export class PauseScanError extends Error {}

export async function scanPauses(project, clipIds, analyze, includeEdges = false) {
  const { clips } = compile(project);
  const targets = new Set(clipIds);
  const videos = clips.filter((c) => c.kind === "video" && targets.has(c.id));
  if (!videos.length || videos.length !== targets.size) {
    throw new PauseScanError("Select a video clip or clear the selection to scan the timeline.");
  }
  const ranges = [];
  let skipped = 0;
  let reason;
  const linkedAudio = new Map(clips.filter((c) => c.linkedTo).map((c) => [c.linkedTo, c]));
  // Array.fromAsync runs one worker at a time. A failed decode or cancellation aborts the
  // request. Only known ineligible recordings may be skipped.
  await Array.fromAsync(videos, async (video) => {
    const audio = linkedAudio.get(video.id) ?? video;
    if (video.fade || !audio.audio) {
      reason = video.fade
        ? "Turn off the video fade before reviewing pauses. Splitting would repeat it at every cut."
        : "Choose a video with audible embedded or linked audio.";
      skipped++;
      return;
    }
    const result = analysis.parse(
      await analyze({
        op: "review-pauses",
        path: audio.path,
        offset: audio.offset,
        frames: audio.frames,
        includeEdges,
      }),
    );
    if ("reason" in result) {
      reason = {
        "no-audio": "No audio stream was found.",
        silent: "The whole clip is quiet. There are no clear pauses between sounds.",
        incomplete: "The audio does not cover the selected video.",
      }[result.reason];
      skipped++;
      return;
    }
    let previous = -1;
    for (const { start, end } of result.ranges) {
      const edge = start === 0 ? "start" : end === video.frames ? "end" : undefined;
      if (
        start <= previous ||
        end - start < (edge ? 6 : 9) ||
        end > video.frames ||
        (edge && !includeEdges) ||
        end - start === video.frames
      ) {
        throw Error("Invalid pause boundaries.");
      }
      if (ranges.length >= 43_200) {
        throw new PauseScanError("Too many pauses to review at once. Select fewer videos.");
      }
      ranges.push({ clipId: video.id, start: video.start + start, end: video.start + end, edge });
      previous = end;
    }
  });
  if (skipped === videos.length) {
    throw new PauseScanError(
      videos.length === 1
        ? reason
        : "No videos with usable sound and no fade were available to scan.",
    );
  }
  return pauseReview.parse({ clipIds: videos.map((c) => c.id), skipped, ranges });
}

const reviewLabel = "Review in Clawcut";
const applyLabel = (count) => "Apply " + count + (count === 1 ? " cut" : " cuts");
export function cutForm({ included, removedFrames, independent, cuts }) {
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
      (cuts?.skipped ? " Skipped " + cuts.skipped + " with fades or unusable audio." : "") +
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
