import { z } from "zod";
import { time } from "../out/model.js";
import {
  blockedTranscriptAccess,
  transcriptAccess,
  transcriptRecipients,
} from "../out/device-settings.js";

export const permissions = z.strictObject({
  defaults: transcriptAccess.shape.defaults,
  projects: z.record(z.string().regex(/^[a-f0-9]{64}$/), transcriptAccess.shape.overrides),
});

// Never send the folder identity or another project's choices to the renderer.
export function accessFor({ transcriptPermissions }, key) {
  return {
    defaults: { ...blockedTranscriptAccess, local: true, ...transcriptPermissions?.defaults },
    overrides: transcriptPermissions?.projects[key] ?? {},
  };
}

export function effectiveAccess({ defaults, overrides }) {
  return { ...defaults, ...overrides };
}

export function changeAccess(settings, change, key) {
  const { defaults, overrides } = accessFor(settings, key);
  const projects = settings.transcriptPermissions?.projects ?? {};
  if (change.scope === "global") {
    defaults[change.recipient] = change.allow;
  } else {
    if (change.allow === null) {
      delete overrides[change.recipient];
    } else {
      overrides[change.recipient] = change.allow;
    }
    if (Object.keys(overrides).length) {
      projects[key] = overrides;
    } else {
      delete projects[key];
    }
  }
  return { defaults, projects };
}

export function transcriptDenied(recipient) {
  return `To find spoken words, choose Project Settings → Transcript access → ${transcriptRecipients[recipient]} → Allow. This shares requested text and timings, including unused takes.`;
}

// Use only the current cut. The word match may start well after the phrase.
export function findTimelineSpeech(
  speech,
  revision,
  recipient,
  { search, occurrence = "first" },
  onRead,
) {
  if (!speech || !revision || speech.status().revision !== revision) {
    return {
      answer:
        "The transcript isn't ready for this timeline. Check Background transcript and try again.",
    };
  }
  if (!speech.allowed(recipient)) {
    return { answer: transcriptDenied(recipient) };
  }
  const { frames, coverage, correction, ambiguous } = speech.locate(search, recipient, revision);
  onRead?.();
  if (!coverage.total) {
    return {
      answer: "There’s no audible dialogue track on the current timeline.",
      status: "no_dialogue",
    };
  }
  if (ambiguous) {
    return { answer: "Several spellings match. Try a longer phrase.", status: "ambiguous" };
  }
  const partial = coverage.done < coverage.total;
  if (!frames.length) {
    return {
      answer: partial
        ? "No match in the processed audio yet. Check Background transcript for progress."
        : "No exact match or clear spelling correction. Try a shorter phrase.",
      status: partial ? "incomplete" : "not_found",
    };
  }
  if (partial) {
    return {
      answer:
        "Some audio is still unprocessed. Search again after transcription finishes to locate the requested occurrence.",
      status: "incomplete",
    };
  }
  const frame = occurrence === "last" ? frames.at(-1) : frames[0];
  const label = correction ? `Closest match “${correction}”` : "Found";
  return {
    answer: `${label} at ${time(frame)}.`,
    frame,
    status: "matched",
    approximate: !!correction,
  };
}
