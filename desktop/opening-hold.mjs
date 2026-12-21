import { compile, fps, namedClips } from "../out/model.js";

const clarify = (answer) => ({ answer, edits: [] });

// Resolve explicit opening fixes locally, including when a remote provider
// is selected. A short trial is a proposal, never a claim of visual detection.
export function openingRepair(project, question, selected, at, reference) {
  const text = question
    .trim()
    .toLowerCase()
    .replace(/^(?:(?:can|could|would) you )?(?:please )?/, "");
  if (
    /\b(?:do not|don['’]t|never|no edits|not|avoid|unless|what if|instead|notes?|captions?|should|explain|why|how)\b/.test(
      text,
    )
  ) {
    return;
  }
  const opening = /\b(?:intro|opening|start|beginning|first|initial)\b/.test(text);
  const clear = /^(?:clear|remove|reset) (?:the )?opening hold\b/.test(text);
  const hold = /^(?:hold|freeze|use)\b/.test(text) && /\bframes?\b/.test(text) && opening;
  const issue = /\b(?:cut off|clipped|cropped|cutting off|partially hidden)\b/.test(text);
  const fix = /^(?:fix|repair|correct)\b/.test(text);
  if (
    !clear &&
    !hold &&
    !(
      opening &&
      ((fix && (issue || /\b(?:opening|initial|first) (?:few )?frames?\b/.test(text))) ||
        (issue && /\bframes?\b/.test(text) && !text.includes("?")))
    )
  ) {
    return;
  }
  if (
    /\b(?:audio|sound|music|voice|volume|timing|silence|end|last)\b/.test(text) &&
    !/\b(?:keep|preserve|unchanged|without)\b/.test(text)
  ) {
    return;
  }
  const clips = compile(project).clips;
  const first = /\b(?:intro|first (?:video )?clip)\b/.test(text);
  const named = namedClips(project, question);
  const matches = clips.filter((c) =>
    reference ? c.asset === reference.id : named.includes(c.id),
  );
  const clip =
    reference || named.length
      ? matches.length === 1
        ? matches[0]
        : matches.find((c) => c.id === selected)
      : first
        ? clips.find((c) => c.track === "video")
        : selected
          ? clips.find((c) => c.id === selected)
          : clips.find((c) => c.track === "video" && at >= c.start && at < c.start + c.frames);
  if (!clip || clip.kind !== "video" || (!clear && clip.frames < 2)) {
    return clarify("Select one video clip with at least two frames to repair its opening.");
  }
  const number = /\bframe\s*#?(-?\d+(?:\.\d+)?)\b|(-?\d+(?:\.\d+)?)\s+frames?\b/.exec(text);
  const frames = clear
    ? 0
    : number
      ? Number(number[1] ?? number[2])
      : Math.min(Math.round(fps / 10), clip.frames - 1);
  if (
    !clear &&
    (!Number.isInteger(frames) ||
      frames < 1 ||
      frames > fps ||
      frames >= clip.frames ||
      (hold && !number))
  ) {
    return clarify(
      "Choose a whole frame from 1 to " +
        Math.min(fps, clip.frames - 1) +
        " in this clip. Frame 0 is the original opening.",
    );
  }
  return {
    answer: clear
      ? "Restore the original opening video. Audio and timing stay unchanged."
      : "Try holding frame " +
        frames +
        " over the first " +
        frames +
        " frame" +
        (frames === 1 ? "" : "s") +
        ". This briefly freezes the whole picture. Compare both versions before applying. Audio and timing stay unchanged.",
    edits: [{ op: "holdOpening", id: clip.id, frames }],
  };
}
