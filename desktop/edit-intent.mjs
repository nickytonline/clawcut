import { namedClips } from "../out/model.js";

// Only inspect the new message. A discussion about a previous edit must
// never become permission for the model to run that edit again.
const commands = {
  trim: /^(?:trim|cut|shorten|tighten|halve|extend|shave|suggest (?:tighter )?trims|propose (?:a )?trim)\b|^(?:keep|remove|reduce|restore|take|make)\b.*\b(?:shorter|longer|half|seconds?|secs?|\d+s|frames?|silence|dead air|pauses?|start|end|beginning|duration)\b/,
  mute: /^(?:mute|unmute|silence|turn (?:on|off) .*(?:sound|audio)|(?:enable|disable) .*(?:sound|audio))\b/,
  layout:
    /^(?:fit|fill|inset)\b|^(?:set|change|switch|make|use|scale)\b.*\b(?:layout|fit|fill|inset)\b/,
  move: /^(?:move|reorder|swap|put|place)\b/,
  note: /^(?:mark|resolve|accept|address|reopen|update|set|close)\b.*\b(?:notes?|addressed|accepted|open)\b/,
  comment: /^(?:add|write|leave|create|insert|pin|make)\b.*\b(?:note|comment)\b|^comment\b/,
  image: /^(?:add|import|download|fetch|save|bring in)\b/,
};

export const correction = /^(?:actually,? |i mean,? )(?:make (?:it|that) )?(.+?)(?: instead)?$/;

export function requestedEdit(question, op) {
  const text = question.trim().toLowerCase().replaceAll("’", "'");
  if (
    /\b(?:don't|do not|never|without|not|no edits|avoid|what if|should i|should we)\b/.test(text)
  ) {
    return false;
  }
  if (op === "note" && /leave note statuses unchanged/.test(text)) {
    return false;
  }
  return text.split(/(?:[.!?;\n]+\s+|,?\s+(?:and|then)\s+)/).some((part) => {
    const command = part.replace(
      /^(?:please |(?:can|could|would|will) you (?:please )?|i(?:'d like| want) you to |then )+/,
      "",
    );
    if (
      /^(?:address|apply|implement|follow)\b.*\bnotes?\b|^propose the timeline edits they request\b/.test(
        command,
      )
    ) {
      return op !== "image";
    }
    if (
      op === "trim" &&
      correction.test(command) &&
      /(?:\bseconds?|\bsecs?|\d+s)\b/.test(command)
    ) {
      return true;
    }
    return commands[op].test(command);
  });
}

// "This" points to the timeline selection. "It" can still refer to a prior edit.
export function refersToSelection(question) {
  return /\b(?:(?:this|selected) (?:video |audio )?clip|this one)\b|\bthis(?:[.!?,]|$| (?:to|in half|by)\b)/i.test(
    question,
  );
}

// An old clip reference must not override an explicit selection or filename.
export function requestedClip({ project, question, selected, memory }, id) {
  const named = namedClips(project, question);
  if (named.length) {
    return named.includes(id);
  }
  if (refersToSelection(question)) {
    return id === selected;
  }
  if (
    /^(?:actually,? make (?:that|it)|i mean|(?:take|cut|trim|remove) another)\b/i.test(question)
  ) {
    return memory?.followUpClipId === id;
  }
  return true;
}

export function asksForEdit(question) {
  return Object.keys(commands).some((op) => requestedEdit(question, op));
}

export function clarifyEdit() {
  return {
    answer: "Which change would you like me to propose? Please specify the action and target.",
    edits: [],
  };
}
