import { compile } from "../out/model.js";
import { trim } from "./media-mcp.mjs";

const numbers = "zero one two three four five six seven eight nine ten eleven twelve".split(" ");

function duration(text) {
  const match = /^(\d+(?:[.,]\d+)?|[a-z]+) *(?:s|secs?|seconds?)$/.exec(text);
  if (!match) {
    return;
  }
  const value = match[1].replace(",", ".");
  const seconds = /^\d/.test(value) ? Number(value) : numbers.indexOf(value);
  if (seconds > 0) {
    return { mode: "first_seconds", seconds };
  }
}

function targetClip(project, target, at, selected) {
  if (/^(?:the )?(?:selected )?clip$/.test(target) || target === "") {
    return selected;
  }
  if (/^(?:the )?(?:video )?clip at the playhead$/.test(target)) {
    return compile(project).clips.find(
      (c) => c.track === "video" && c.start <= at && at < c.start + c.frames,
    )?.id;
  }

  // Match the entire target, never just a filename somewhere in a longer request.
  const assets = project.assets.filter((asset) => {
    const name = asset.name.toLowerCase();
    return [name, name.replace(/\.[^.]+$/, "")].some(
      (candidate) => target === candidate || target === "the " + candidate,
    );
  });
  const matches = project.clips.filter((c) => assets.some((a) => a.id === c.asset));
  return matches.length === 1 ? matches[0].id : matches.find((c) => c.id === selected)?.id;
}

// Only an immediately preceding duration proposal can make a correction unambiguous.
function previousClip(project, review) {
  if (review?.changes.length !== 1) {
    return;
  }
  const { clipId, duration: prior } = review.changes[0];
  const clip = project.clips.find((c) => c.id === clipId);
  if (!prior || !clip || clip.asset !== prior.asset || clip.offset !== prior.offset) {
    return;
  }
  if (
    review.outcome === "unapplied" ||
    (review.outcome === "applied" && clip.frames === prior.frames)
  ) {
    return clip.id;
  }
}

// Accept complete commands only. Anything else stays on the OpenClaw path.
export function directTrim(project, question, at, selected, previousReview) {
  const text = question
    .toLowerCase()
    .replace(/^please +/, "")
    .replace(/[.!]$/, "");
  const keep = /^keep (?:only )?(?:the )?first (.+?)(?: of (.+))?$/.exec(text);
  const set = /^(?:trim|cut)(?: (.+?))? to (?:the first )?(.+?)(?: from the beginning)?$/.exec(
    text,
  );
  const halve = /^cut (.+) in half$/.exec(text);
  const correction = /^(?:actually,? |i mean,? )(?:make it )?(.+?)(?: instead)?$/.exec(text);
  if ((!keep && !set && !halve && !correction) || (set && halve)) {
    return;
  }
  const value = keep?.[1] ?? set?.[2] ?? correction?.[1];
  const amount = halve || keep?.[1] === "half" ? { mode: "first_half" } : duration(value);
  if (!amount) {
    return;
  }
  const target = keep?.[2] ?? set?.[1] ?? halve?.[1] ?? "";
  const clipId = correction
    ? previousClip(project, previousReview)
    : targetClip(project, target, at, selected);
  if (!clipId) {
    return;
  }
  const parsed = trim.safeParse({ clipId, ...amount });
  if (parsed.success) {
    return parsed.data;
  }
}
