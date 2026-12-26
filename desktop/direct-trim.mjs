import { compile } from "../out/model.js";
import { trim } from "./media-mcp.mjs";
import { correction } from "./edit-intent.mjs";

const numbers = "zero one two three four five six seven eight nine ten eleven twelve".split(" ");

function duration(text) {
  if (!text) {
    return;
  }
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
  if (/^(?:(?:the )?(?:selected )?clip|this(?: clip| one)?)$/.test(target) || target === "") {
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

// Discussion can intervene, but a different proposal supersedes this target.
function previousClip(project, review) {
  if (review?.changes.length !== 1) {
    return;
  }
  const { clipId, duration: prior } = review.changes[0];
  const clip = project.clips.find((c) => c.id === clipId);
  if (!prior || !clip || clip.asset !== prior.asset) {
    return;
  }
  if (
    (review.outcome === "unapplied" && clip.offset === (prior.originalOffset ?? prior.offset)) ||
    (review.outcome === "applied" && clip.offset === prior.offset && clip.frames === prior.frames)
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
  const revise = correction.exec(text);
  const more = /^(?:cut|take|trim|remove) another (.+?)(?: off)?$/.exec(text);
  if (revise || more) {
    const clipId = previousClip(project, previousReview);
    const amount = duration((revise ?? more)[1]);
    if (!clipId || !amount) {
      return;
    }
    const fromStart = previousReview.changes[0].duration.originalOffset !== undefined;
    if (more && (!fromStart || previousReview.outcome !== "applied")) {
      return;
    }
    return validatedTrim(clipId, amount, fromStart);
  }

  const keep = /^keep (?:only )?(?:the )?first (.+?)(?: of (.+))?$/.exec(text);
  const set = /^(?:trim|cut)(?: (.+?))? to (?:the first )?(.+?)(?: from the beginning)?$/.exec(
    text,
  );
  const halve = /^cut (.+) in half$/.exec(text);
  if (keep || set || halve) {
    const target = keep?.[2] ?? set?.[1] ?? halve?.[1] ?? "";
    const amount =
      halve || keep?.[1] === "half" ? { mode: "first_half" } : duration(keep?.[1] ?? set?.[2]);
    if (amount && !(set && halve)) {
      return validatedTrim(targetClip(project, target, at, selected), amount);
    }
    return;
  }

  // Preserving the original end is already guaranteed by remove_start.
  // Only accept that qualifier on an otherwise complete start-trim command.
  const startTrim = text.replace(/, keeping (?:its|the) original end$/, "");
  const by =
    /^(?:cut|trim|shorten) (.+?) by (.+?) (?:starting )?from (?:the )?(?:beginning|start|front)$/.exec(
      startTrim,
    );
  const leading =
    /^(?:cut|remove|trim|take) (.+?) (?:off |from )(?:the )?(?:beginning|start|front)(?: of (.+))?$/.exec(
      startTrim,
    ) ?? /^(?:cut|remove|trim|take) (?:the )?first (.+?) off (.+)$/.exec(startTrim);
  const amount = duration(by?.[2] ?? leading?.[1]);
  if (amount) {
    const target = by?.[1] ?? leading?.[2] ?? "";
    return validatedTrim(targetClip(project, target, at, selected), amount, true);
  }
}

function validatedTrim(clipId, amount, fromStart = false) {
  const parsed = trim.safeParse({
    clipId,
    ...amount,
    mode: fromStart ? "remove_start" : amount.mode,
  });
  if (parsed.success) {
    return parsed.data;
  }
}
