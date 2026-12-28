import { RenderLimitError } from "./media-sandbox.mjs";
import { audioProposal } from "../out/audio.js";
import { transcriptDenied } from "./transcript-access.mjs";
import {
  compile,
  namedClips,
  pauseTargets,
  reviewTarget,
  prepareReply,
  time,
  validAction,
} from "../out/model.js";
import { validSceneSources } from "../out/composition.js";
import {
  requestedAction,
  navigationBlocked,
  requestedEdits,
  spokenTrims,
  requestedClip,
  refersToSelection,
  requestedEdit,
  clarifyEdit,
} from "./edit-intent.mjs";
import { visualTarget } from "./visual-edit.mjs";
import { planningDecision, runTrim, silenceRequest } from "./media-mcp.mjs";

const steps = 8;
const answer = (text) => ({ answer: text, edits: [] });
const wordIn = (question, word) =>
  question
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu)
    ?.includes(word.toLowerCase());
const seen = (inspection) => [
  ...new Set(inspection.regions.filter((r) => r.requestMatch).flatMap((r) => r.seen)),
];

// Read-only questions may inspect evidence. A prior proposal or skill cannot
// grant permission to render or write. Fresh proposals always require review.
export function allowsPreview(question) {
  const text = question.trim().toLowerCase().replaceAll("’", "'");
  return (
    !!text &&
    !/\b(?:do not|don't|never|what if|no edits|no changes|without (?:editing|rendering|making)|read.only|just explain|only explain)\b/.test(
      text,
    ) &&
    !/^(?:how|what|why|where|when|who|which|is|are|does|did|has|have|explain|summarize|describe|review|would it|should|tell me|can you (?:tell|explain|describe|summarize)|can you\s*\?$)\b/.test(
      text,
    )
  );
}

function mediaPage(items, offset, labels, question, clips = []) {
  const assets = items
    .slice(offset, offset + 40)
    .map(({ id, name, kind, frames, audio, width, height }) => ({
      id,
      kind,
      frames,
      audio,
      width,
      height,
      ...(labels ? { name } : null),
      // Confirm only terms the user already supplied, never disclose other filename tokens.
      matches: [...new Set(question.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])]
        .filter((word) => wordIn(name, word))
        .slice(0, 6),
      usedBy: clips.filter((c) => c.asset === id).map((c) => c.id),
    }));
  return {
    assets,
    total: items.length,
    next: offset + assets.length < items.length ? offset + assets.length : undefined,
  };
}

// Use word frames from the compiled timeline. Millisecond display times
// and transcript page offsets are not source in-points.
function transcriptPhrases(clips, query, result, trims, duration) {
  const phrases = result.phrases.map((p) => ({ ...p, timecode: time(p.matchStart ?? p.start) }));
  if (
    query.assetId ||
    !query.search ||
    !trims.length ||
    !result.coverage?.total ||
    result.coverage.done !== result.coverage.total ||
    query.offset ||
    query.start ||
    (query.end ?? duration) < duration ||
    result.next !== undefined
  ) {
    return phrases;
  }
  const matches = [];
  for (const trim of trims) {
    if (!trim.question.toLowerCase().includes(query.search.toLowerCase())) {
      continue;
    }
    // Speech belongs to the audible clip. A linked video has the same
    // source timing, but only the requested member may be proposed.
    const groups = Map.groupBy(phrases, (phrase) => {
      const source = clips.get(phrase.clipId);
      if (source?.linkedTo && trim.targets(source.linkedTo)) {
        return source.linkedTo;
      }
      return source && trim.targets(source.id) ? source.id : undefined;
    });
    groups.delete(undefined);
    // A singular request with no distinct named targets must not turn
    // into a proposal to trim every clip that contains the same phrase.
    if (groups.size > 1 && !trim.perClip) {
      return phrases;
    }
    for (const [id, group] of groups) {
      if (group.length > 1 && !trim.occurrence) {
        return phrases;
      }
      const last = trim.occurrence === "last" || trim.occurrence === "final";
      matches.push({ clip: clips.get(id), phrase: group.at(last ? -1 : 0) });
    }
  }
  // Only add hints after ruling out ambiguous matches on every target.
  for (const { clip, phrase } of matches) {
    const removed = phrase.matchStart - clip.start;
    if (removed > 0 && removed < clip.frames) {
      phrase.trimToStart = {
        op: "trim",
        id: clip.id,
        offset: clip.offset + removed,
        frames: clip.frames - removed,
      };
    }
  }
  // Send only the requested occurrences and one frame coordinate system.
  return matches.length && trims.some((trim) => trim.verify)
    ? matches.map(({ clip, phrase }) => ({
        clipId: clip.id,
        text: phrase.text,
        timecode: phrase.timecode,
        trimToStart: phrase.trimToStart,
      }))
    : phrases;
}

export function replacementCheck(before, after, updated) {
  const original = seen(before),
    remaining = seen(after),
    replacement = seen(updated);
  const replaced = new Set(replacement);
  const missed = original.filter((i) => !replaced.has(i));
  const passed =
    before.ocr &&
    after.ocr &&
    updated.ocr &&
    original.length > 0 &&
    !remaining.length &&
    !missed.length;
  return { original, remaining, replacement, missed, passed };
}

const labels = {
  get_transcript: "Finding speech",
  seek_to_speech: "Locating speech",
  list_media: "Reading Media",
  list_global_assets: "Reading Global assets",
  propose_global_import: "Checking the global asset",
  get_editor_state: "Checking the timeline",
  review_cuts: "Finding pauses locally",
  inspect_clip: "Inspecting frames locally",
  propose_clip_edit: "Rendering the clip offline",
  propose_composition: "Rendering scenes offline",
  propose_sequence: "Previewing the cut",
  extract_audio: "Checking audio sources",
  propose_edits: "Checking proposed edits",
  propose_trim: "Checking the trim",
  request_action: "Checking the command",
};

// One immutable editor snapshot per request. Never replay raw Gateway messages,
// file names (unless explicitly enabled), OCR text, or worker errors to a provider.
export async function runEditorAgent(
  prompt,
  options,
  {
    ask,
    inspect,
    render,
    verify,
    status,
    transcript,
    transcriptStatus,
    labelsAllowed = false,
    listGlobals,
    remote = false,
    transcriptRecipient = remote ? undefined : "local",
  },
) {
  const { project, signal, question, selected, reference } = options;
  const input = JSON.parse(prompt);
  const plan = compile(project);
  const clips = new Map(plan.clips.map((c) => [c.id, c]));
  const target = visualTarget(project, question, selected, input.playhead, reference);
  const observations = [];
  const inspections = new Map();
  const mediaIds = new Set();
  const listedGlobals = new Set();
  let globalAssets;
  // Examples in the prompt should use the exact same names as calls.
  const remember = (name, result) =>
    observations.push({
      tool: name === "validation" ? name : "media__" + name,
      result,
    });
  let attempts = 0,
    previous,
    lastIssue;
  const authorized = allowsPreview(question);
  const trims = spokenTrims(question).map((trim) => ({
    ...trim,
    perClip:
      /\b(?:each|both|every)\b/i.test(trim.question) ||
      namedClips(project, trim.question).length > 1,
    targets: (id) =>
      requestedClip(options, id) && requestedClip({ ...options, question: trim.question }, id),
  }));
  const verifiedTrims = trims.filter((trim) => trim.verify);
  const needsMatch = (id) => verifiedTrims.some((trim) => trim.targets(id));
  function matchesSpeech(edit) {
    return observations.some(
      ({ tool, result }) =>
        tool === "media__get_transcript" &&
        result.scope === "timeline" &&
        result.phrases.some(
          ({ trimToStart: trim }) =>
            trim?.id === edit.id && trim.offset === edit.offset && trim.frames === edit.frames,
        ),
    );
  }
  function checkEdits(edits) {
    if (!requestedEdits(options, edits)) {
      return clarifyEdit();
    }
    if (silenceRequest(question) && edits.some((edit) => edit.op === "trim")) {
      if (edits.length !== 1) {
        return answer("Please request a quiet-edge trim on one clip at a time.");
      }
      return runTrim(options, { clipId: edits[0].id, mode: "edge_silence" });
    }
  }
  const read = async (clip, word) => {
    const key = clip.id + "|" + (word ?? "");
    if (!inspections.has(key)) {
      inspections.set(key, await inspect(clip, word ?? question));
    }
    return inspections.get(key);
  };
  for (let step = 1; step <= steps; step++) {
    signal.throwIfAborted();
    if (step > 1) {
      status("Step " + step + " · Planning with results");
    }
    if (
      observations.some(({ tool, result }) => tool === "media__get_transcript" && result.phrases) &&
      !transcriptStatus?.()?.available
    ) {
      return answer("The timeline or transcript access changed. Try again.");
    }
    const speech = transcriptStatus?.();
    const next =
      step === 1 && !speech
        ? prompt
        : JSON.stringify({
            ...input,
            transcript: speech,
            ...(step === 1 ? null : { observations, stepsLeft: steps - step + 1 }),
          });
    if (next.length > 180_000) {
      break;
    }
    const decision = await ask(next);
    signal.throwIfAborted();
    if (decision.invalidDecision) {
      lastIssue = "The model returned an invalid tool call.";
      remember(
        "validation",
        "Invalid JSON or arguments. Retry with one exact tool and its required fields or return an answer with edits: [].",
      );
      continue;
    }
    if (input.composition && decision.edits?.length) {
      return clarifyEdit();
    }
    // Validate both reply envelopes before either can reach review. A
    // duration-only trim tool cannot express a transcript match.
    const call = decision.agentCall && planningDecision.parse(decision.agentCall);
    if (verifiedTrims.length) {
      if (call?.tool === "media__seek_to_speech") {
        remember(
          "validation",
          "A trim needs a transcript read and a proposal. Leave the playhead in place.",
        );
        continue;
      }
      const edits = call?.tool === "media__propose_edits" ? call.arguments.edits : decision.edits;
      if (
        (call?.tool === "media__propose_trim" && needsMatch(call.arguments.clipId)) ||
        edits?.some((edit) => edit.op === "trim" && needsMatch(edit.id) && !matchesSpeech(edit))
      ) {
        lastIssue = "The trim did not match a word in the timeline transcript.";
        remember(
          "validation",
          "Search the timeline for the spoken words. Copy the matching trimToStart exactly, including the source offset and length. If unavailable, ask for clarification.",
        );
        continue;
      }
    }
    if (!call) {
      return decision.edits?.length ? (checkEdits(decision.edits) ?? decision) : decision;
    }
    const { tool, arguments: args } = call;
    const name = tool.slice("media__".length);
    if (previous && (name !== "propose_clip_edit" || !args.replace)) {
      return previous;
    }
    status("Step " + step + " · " + labels[name]);
    if (name === "get_editor_state") {
      const inReview =
        input.reviewScope?.kind === "selection" ? new Set(input.reviewScope.clipIds) : undefined;
      remember(name, {
        selected,
        reviewScope: input.reviewScope,
        playhead: input.playhead,
        duration: plan.duration,
        assetCount: project.assets.length,
        transcript: transcriptStatus?.(),
        clips: plan.clips.map(({ id, asset, audio, kind, start, frames }) => ({
          id,
          inReview: inReview?.has(id),
          asset,
          audio: !!audio,
          kind: kind ?? "card",
          start,
          frames,
        })),
      });
      continue;
    }
    if (name === "review_cuts") {
      // Only the host resolves the target. A missing explicit reference must
      // never silently broaden the review to unrelated clips.
      const targetScope = reviewTarget(question);
      const scope =
        targetScope === "default" && refersToSelection(question) ? "selection" : targetScope;
      const named = new Set(input.reference?.clipIds ?? input.namedClipIds);
      const clipIds =
        reference || (scope === "default" && named.size)
          ? plan.clips.filter((c) => c.kind === "video" && named.has(c.id)).map((c) => c.id)
          : pauseTargets(plan.clips, selected, options.batch, scope, input.playhead);
      if (!clipIds.length) {
        return answer("Which video clips should I review?");
      }
      return { pauseScan: { clipIds, includeEdges: args.includeEdges ?? false } };
    }
    if (name === "seek_to_speech") {
      if (navigationBlocked(question)) {
        return answer("I left the playhead in place.");
      }
      // A model can identify a phrase from this request, never supply the frame.
      if (!question.toLowerCase().includes(args.search.toLowerCase())) {
        return answer("Which spoken words should I find?");
      }
      return { speechSearch: args };
    }
    if (name === "get_transcript") {
      const access = transcriptStatus?.();
      if (!access || !transcriptRecipient || (remote && transcriptRecipient === "local")) {
        return answer(
          "The transcript isn't ready for this timeline. Check Background transcript and try again.",
        );
      }
      if (!access.available) {
        return answer(transcriptDenied(transcriptRecipient));
      }
      const query = { ...args };
      if (args.assetId && !project.assets.some((asset) => asset.id === args.assetId)) {
        // A timeline clip may have linked audio on another track. Search the
        // audible interval in timeline frames, never the untrimmed source.
        const clip = clips.get(args.assetId);
        if (!clip) {
          remember(name, {
            error:
              "Unknown source ID. Omit assetId for timeline speech or use an asset ID from list_media.",
          });
          continue;
        }
        delete query.assetId;
        query.start = Math.max(clip.start, args.start ?? 0);
        query.end = Math.min(clip.start + clip.frames, args.end ?? Infinity);
      }
      if (query.end !== undefined && (query.start ?? 0) >= query.end) {
        remember(name, { error: "Empty transcript range. Check the start and end frames." });
        continue;
      }
      try {
        const result = transcript(query);
        remember(name, {
          ...result,
          scope: query.assetId ? "source" : "timeline",
          phrases: transcriptPhrases(clips, query, result, trims, plan.duration),
        });
      } catch {
        return answer(
          "Couldn’t read the transcript for this timeline. Check Background transcript and try again.",
        );
      }
      continue;
    }
    if (name === "list_media") {
      const page = mediaPage(project.assets, args.offset ?? 0, labelsAllowed, question, plan.clips);
      for (const asset of page.assets) {
        mediaIds.add(asset.id);
      }
      remember(name, page);
      continue;
    }
    if (name === "list_global_assets") {
      if (remote && !/\bglobal\b/i.test(question)) {
        remember(name, "Ask the person to mention Global assets in this request.");
        continue;
      }
      globalAssets ??= await listGlobals();
      const page = mediaPage(globalAssets, args.offset ?? 0, !remote, question);
      for (const asset of page.assets) {
        listedGlobals.add(asset.id);
      }
      remember(name, page);
      continue;
    }
    if (name === "inspect_clip") {
      const clip = clips.get(args.clipId);
      if (
        !clip ||
        (args.clipId !== target?.id && /\b(?:this|selected) (?:video )?clip\b/i.test(question)) ||
        clip.frames > 300 ||
        !["video", "image"].includes(clip.kind) ||
        (args.word && !wordIn(question, args.word))
      ) {
        remember(
          name,
          "Choose an image or video timeline ID up to 300 frames. Use a word from this request only.",
        );
        continue;
      }
      const evidence = await read(clip, args.word);
      remember(name, { clipId: clip.id, word: args.word, ...evidence });
      continue;
    }
    if (name === "request_action") {
      if (!requestedAction(question, args.action) || !validAction(project, args)) {
        return clarifyEdit();
      }
      return { ...answer("Review this command before running it."), command: args };
    }
    if (name === "propose_trim") {
      if (!requestedEdit(question, "trim") || !requestedClip(options, args.clipId)) {
        return clarifyEdit();
      }
      return runTrim(
        options,
        silenceRequest(question) ? { clipId: args.clipId, mode: "edge_silence" } : args,
      );
    }
    if (name === "propose_edits") {
      const checked = checkEdits(args.edits);
      if (checked) {
        return checked;
      }
      try {
        return prepareReply(
          project,
          { answer: "Review the proposed timeline changes.", edits: args.edits },
          options.memory?.revision,
        ).response;
      } catch {
        remember(name, "Invalid edit for this cut. Check targets, ranges and overlaps.");
        continue;
      }
    }
    if (!authorized) {
      return clarifyEdit();
    }
    if (name === "extract_audio") {
      if (
        !requestedEdit(question, "extract_audio") ||
        args.clipIds.some((id) => !requestedClip(options, id))
      ) {
        return clarifyEdit();
      }
      return audioProposal(project, args);
    }
    if (name === "propose_global_import") {
      if (!listedGlobals.has(args.assetId)) {
        remember(name, "Call list_global_assets first and choose an ID from that library.");
        continue;
      }
      if (project.assets.length >= 500) {
        return answer("Remove a project asset before adding another one.");
      }
      const {
        id,
        name: label,
        kind,
        frames,
      } = globalAssets.find((item) => item.id === args.assetId);
      return {
        ...answer(
          "Review the global asset before copying it into this project. The timeline will stay unchanged.",
        ),
        globalAsset: { id, name: label, kind, frames },
      };
    }
    if (name === "propose_clip_edit") {
      if (!target || target.id !== args.clipId || target.frames > 300) {
        return answer("Select the image or video to edit, up to ten seconds.");
      }
      if (
        args.replace &&
        (!wordIn(question, args.replace.from) || !wordIn(question, args.replace.to))
      ) {
        return clarifyEdit();
      }
      const word = args.replace?.from;
      if (!inspections.has(target.id + "|" + (word ?? ""))) {
        status("Checking the original clip");
        const evidence = await read(target, word);
        remember("inspect_clip", { clipId: target.id, word, ...evidence });
        continue;
      }
    } else if (name === "propose_sequence" || name === "propose_composition") {
      const ids = (args.shots ?? args.scenes)
        .map((s) => s.assetId)
        .concat(args.musicId, args.voiceId)
        .filter(Boolean);
      if (ids.some((id) => !mediaIds.has(id))) {
        remember(
          name,
          "Call list_media first. Copy assetId, voiceId and musicId from assets[].id, never selected or usedBy. Check the next page if needed.",
        );
        continue;
      }
      if (args.scenes && !validSceneSources(args.scenes, project.assets)) {
        remember(name, "Invalid Media range. Check the offset, type and available source frames.");
        continue;
      }
    } else {
      throw Error("Unknown agent operation.");
    }
    if (attempts >= 2) {
      break;
    }
    attempts++;
    let pending;
    try {
      pending = await render(name, args, target);
    } catch (error) {
      signal.throwIfAborted();
      if (
        error instanceof RenderLimitError ||
        /isolation|verify the offline|OpenShell|sandbox policy/i.test(error.message)
      ) {
        throw error;
      }
      if (attempts === 2) {
        throw error;
      }
      lastIssue = "The draft could not be rendered.";
      remember(name, {
        error:
          "Render failed. Check valid ranges, audio duration and script. Simplify and try once more.",
        proposal: args,
      });
      continue;
    }
    signal.throwIfAborted();
    if (name !== "propose_clip_edit") {
      return { pending };
    }
    let check;
    if (args.replace) {
      status("Checking the rendered lettering");
      const { from, to } = args.replace;
      const before = await read(target, from);
      const [after, updated] = await verify(pending, target, from, to);
      check = replacementCheck(before, after, updated);
      if (!check.passed && attempts < 2 && step < steps) {
        previous = { pending, video: target, check };
        remember(name, {
          check,
          proposal: args,
          feedback:
            "The replacement was not confirmed on every matching sample. Correct it and resubmit with the same replace fields. Preserve fades.",
        });
        continue;
      }
    }
    return { pending, video: target, check };
  }
  return (
    previous ??
    answer(
      (lastIssue ?? "I reached the tool limit.") + " No changes were applied. Try a smaller task.",
    )
  );
}
