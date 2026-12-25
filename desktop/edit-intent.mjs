import { namedClips } from "../out/model.js";

// Only inspect the new message. A discussion about a previous edit must
// never become permission for the model to run that edit again.
const commands = {
  extract_audio: /^(?:extract|detach|separate)\b.*\b(?:audio|sound|soundtrack)\b/,
  card: /^(?:add|create|make|insert|append|prepend|put|place)\b.*\b(?:title(?:[ -]?card)?|card)\b/,
  retitle: /^(?:rename|change|edit|update|retitle|set)\b.*\b(?:card|title)\b/,
  split: /^split\b/,
  remove:
    /^(?:remove|delete) (?:the |this |that |selected |first |last |video |audio |title )*(?:clip|card)\b/,
  fade: /^(?:fade|enable|disable|add|remove|turn|set)\b.*\bfades?\b|^fade\b/,
  portrait: /^(?:switch|set|change|make)\b.*\b(?:portrait|landscape|aspect ratio)\b/,
  beat: /^(?:add|insert|mark|create|place)\b.*\bbeat\b/,
  place: /^(?:add|insert|place|append|prepend)\b.*\b(?:asset|video|clip|image|music|voice|audio)\b/,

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
      return op !== "image" && op !== "extract_audio";
    }
    if (
      op === "trim" &&
      correction.test(command) &&
      /(?:\bseconds?|\bsecs?|\d+s)\b/.test(command)
    ) {
      return true;
    }
    return commands[op]?.test(command) ?? false;
  });
}

// "This" points to the timeline selection. "It" can still refer to a prior edit.
export function refersToSelection(question) {
  return /\b(?:(?:this|selected) (?:video |audio )?clip|this one)\b|\bthis(?:[.!?,]|$| (?:to|in half|by)\b)/i.test(
    question,
  );
}

// An old clip reference must not override an explicit selection or filename.
export function requestedClip({ project, question, selected, memory, reference }, id) {
  if (reference) {
    const uses = project.clips.filter((clip) => clip.asset === reference.id);
    if (!uses.some((clip) => clip.id === id) || (uses.length > 1 && selected !== id)) {
      return false;
    }
  }
  if (refersToSelection(question)) {
    return reference && !/\bselected (?:video |audio )?clip\b/i.test(question)
      ? true
      : id === selected;
  }
  const named = namedClips(project, question);
  if (named.length) {
    return named.includes(id);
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

// Keep "and keep the end" and lists of filenames with their trim, but
// don't let a second trim inherit the first one's spoken-word constraint.
export function spokenTrims(question) {
  if (!requestedEdit(question, "trim")) {
    return [];
  }
  const parts = question.split(
    /(?:[.!?;,]\s+|\n+|\s+(?:and|then)\s+)(?=(?:please\s+)?(?:trim|cut|shorten|tighten)\b)/i,
  );
  return parts.flatMap((part) => {
    const text = part.toLowerCase().replaceAll(/\s+/g, " ");
    const speech =
      /\b(?:words?|phrase|said|say|spoken|occurrence|mention)\b/.test(text) ||
      (/\btranscripts?\b/i.test(question) && !/\b(?:seconds?|secs?|frames?)\b/.test(text));
    const endTrim =
      /\b(?:end|finish|stop|end point|out[ -]?point) (?:at|on|with|before|after)\b/.test(text) ||
      /\b(?:preserve|keep|leave|retain) (?:(?:its|the|original|current) )*(?:start|beginning)\b/.test(
        text,
      );
    if (!speech || endTrim || !requestedEdit(part, "trim")) {
      return [];
    }
    const verify =
      /\b(?:start|begin) (?:at|on|with)\b/.test(text) &&
      /\b(?:preserve|keep|leave|retain) (?:(?:its|the|original|current) )*end(?:ing)?\b/.test(text);
    const occurrence = /\b(first|last|final) (?:occurrence|mention|time)\b/.exec(text)?.[1];
    return [{ question: part, verify, occurrence }];
  });
}

export function clarifyEdit() {
  return {
    answer: "Which change would you like me to propose? Please specify the action and target.",
    edits: [],
  };
}

// Apply this gate to direct responses as well as MCP calls. Asset IDs outside
// the reference shown in the current context are not valid placement targets.
export function requestedEdits(options, edits) {
  return edits.every(
    (edit) =>
      edit.op !== "insert" &&
      requestedEdit(options.question, edit.op) &&
      (edit.op !== "place" || options.reference?.id === edit.asset) &&
      (!("id" in edit) || edit.op === "note" || requestedClip(options, edit.id)),
  );
}

// A phrase in the question identifies a target, but an explicit restriction
// on moving the playhead also applies to planner-selected speech tools.
export function navigationBlocked(question) {
  const text = question.toLowerCase().replaceAll("’", "'").replaceAll(/\s+/g, " ");
  return (
    /\b(?:read[ -]only|what if|just explain|only explain|(?:just|only) (?:count|summarize))\b/.test(
      text,
    ) ||
    /\b(?:don't|do not|never|without|avoid|no|not) (?:please )?(?:mov(?:e|ing)|jump(?:ing)?|seek(?:ing)?|navigat(?:e|ing)|navigation|reposition(?:ing)?|go(?:ing)? to)\b/.test(
      text,
    ) ||
    /\b(?:leave|keep) (?:the |my )?playhead (?:alone|still|unchanged|in place|where it is|as is)\b/.test(
      text,
    )
  );
}

export function requestedAction(question, action) {
  const text = question
    .trim()
    .toLowerCase()
    .replace(/^(?:(?:can|could|would|will) you )?(?:please )?/, "");
  if (/\b(?:without|never|not|don't|don’t|avoid|what if|unless|instead)\b/.test(text)) {
    return false;
  }
  const verb = /^[a-z]+/.exec(text)?.[0];
  if (action === "seek") {
    return !navigationBlocked(text) && /^(?:seek|jump|go to)\b/.test(text);
  }
  if (action === "import") {
    return /^import\b/.test(text) && !text.includes("://");
  }
  if (
    [
      "agentSettings",
      "projectSettings",
      "history",
      "notes",
      "shortcuts",
      "card",
      "beat",
      "note",
      "clip",
      "transcript",
    ].includes(action)
  ) {
    const label = action.replace("Settings", " settings").toLowerCase();
    return ["show ", "open "].some((prefix) => text.startsWith(prefix + label));
  }
  return verb === action;
}
