import { randomUUID } from "node:crypto";
import { fps, namedAssets } from "../out/model.js";

const clarify = (answer) => ({ answer, edits: [] });

// Resolve only explicit placement commands. Never infer a person's identity
// from the image or substitute an unrelated timeline selection.
export function assetInsert(project, question, reference) {
  const text = question.trim().toLowerCase();
  if (
    !/^(?:(?:can|could|would) you )?(?:please )?(?:add|insert|put|place|use|prepend|append)\b/.test(
      text,
    ) ||
    /\b(?:don't|don’t|do not|not|never|avoid|replace|remove|delete|move|note|comment|(?:add|insert) (?:a )?title|fade|transition|caption|text|effect|if|unless|instead)\b|https?:\/\//.test(
      text,
    )
  ) {
    return;
  }
  const start =
    /\b(?:(?:at|to) (?:the )?(?:very )?(?:start|beginning|front)|before (?:the )?(?:first clip|title card)|prepend|open(?:ing)? (?:stinger|shot)|as (?:an? |the )?intro)\b/.test(
      text,
    );
  const end = /\b(?:(?:at|to) (?:the )?end|append|as (?:an? |the )?outro)\b/.test(text);
  if (start === end) {
    return;
  }
  const headshot = /\bhead[ -]?shot\b/.test(text);
  const named = namedAssets(project, text);
  if (
    !reference &&
    !named.length &&
    !headshot &&
    !/\b(?:stinger|photo|picture|image)\b/.test(text)
  ) {
    return;
  }
  const latest = /\b(?:latest|newest|last)\b/.test(text);
  const matches =
    headshot && !named.some((item) => text.includes(item.name.toLowerCase()))
      ? project.assets.filter((a) => a.kind === "image" && /head[ _-]?shot/i.test(a.name))
      : named;
  const asset = reference ?? (matches.length === 1 || latest ? matches.at(-1) : undefined);
  if (!asset) {
    return clarify(
      "Which asset should I use? Drag it from Media into the message box or choose Add asset, then send the request again.",
    );
  }
  if (asset.kind === "audio" || (headshot && asset.kind !== "image")) {
    return clarify("Choose an image or video in Add asset for this visual edit.");
  }
  const duration = /(?<![\w.])(-?(?:\d+(?:\.\d+)?|\.\d+))[ -]?(?:seconds?|secs?|s)\b/.exec(text);
  const frames = duration ? Math.round(Number(duration[1]) * fps) : asset.frames;
  if (frames < 1 || frames > 6 * 3600 * fps || (asset.kind === "video" && frames > asset.frames)) {
    return clarify("Choose a valid duration within the available footage.");
  }
  const position = start ? "start" : "end";
  const boundary = project.clips.filter((clip) => clip.track === "video").at(start ? 0 : -1);
  if (boundary?.asset === asset.id && boundary.frames === frames && boundary.offset === 0) {
    return clarify("This asset is already at the " + position + " of the video.");
  }
  return {
    answer:
      "I propose adding the " +
      asset.kind +
      " at the " +
      position +
      " of the video. Existing clips are kept. Voice and music stay in place.",
    edits: [{ op: "insert", id: randomUUID(), asset: asset.id, position, frames }],
  };
}
