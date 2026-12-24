import { z } from "zod";
import { blockedTranscriptAccess, transcriptAccess } from "../out/device-settings.js";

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
