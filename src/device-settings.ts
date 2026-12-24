import { z } from "zod";
import { projectPath } from "./editor-tools.js";
import { exportResolution, logLevel, modelName } from "./model.js";

export const preferredModel = z.union([
  modelName,
  z.literal("@openai"),
  z.string().regex(/^@chatgpt\/gpt-[a-z0-9.-]{1,80}$/),
]);

const transcriptFlags = z.strictObject({ local: z.boolean(), shared: z.boolean() });
export const transcriptAccess = z.strictObject({
  defaults: transcriptFlags,
  overrides: transcriptFlags.partial(),
});
const recipient = z.enum(["local", "shared"]);
export const transcriptChange = z.discriminatedUnion("scope", [
  z.strictObject({ scope: z.literal("global"), recipient, allow: z.boolean() }),
  z.strictObject({
    scope: z.literal("project"),
    id: z.string().min(1),
    recipient,
    allow: z.boolean().nullable(),
  }),
]);
export const loggingSettings = z.object({ level: logLevel, overridden: z.boolean() });
export const deviceSettings = z.object({
  projectsDirectory: z.string(),
  globalAssetsDirectory: z.string(),
  autosave: z.boolean(),
  exportResolution,
  modelChoice: preferredModel.optional(),
  mcpAlways: z.boolean().optional(),
  logging: loggingSettings,
});
export const settingsResponse = deviceSettings.extend({
  lastProject: projectPath.optional(),
  logLevel: logLevel.optional(),
});
export type DeviceSettings = z.infer<typeof deviceSettings>;

// The desktop owns persistence. Validate writes there even when the caller is typed.
export const settingInputs = {
  setAutosave: z.strictObject({ enabled: z.boolean() }),
  setExportResolution: z.strictObject({ resolution: exportResolution }),
  setLogLevel: z.strictObject({ level: logLevel }),
  chooseModel: z.strictObject({ id: z.string(), choice: preferredModel }),
  setMcpAlways: z.strictObject({ id: z.string(), allow: z.boolean() }),
};
