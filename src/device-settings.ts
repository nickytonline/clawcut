import { z } from "zod";
import { projectPath } from "./editor-tools.js";
import { exportResolution, logLevel, modelName } from "./model.js";

export const preferredModel = z.union([
  modelName,
  z.literal("@openai"),
  z.string().regex(/^@copilot\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/),
  z.string().regex(/^@chatgpt\/gpt-[a-z0-9.-]{1,80}$/),
]);

export const transcriptRecipients = {
  local: "Local Ollama agent",
  shared: "Local MCP clients",
  chatgpt: "ChatGPT plan",
  openai: "OpenAI API",
  copilot: "GitHub Copilot",
} as const;

const transcriptFlags = z.strictObject({
  local: z.boolean(),
  shared: z.boolean(),
  chatgpt: z.boolean(),
  openai: z.boolean(),
  copilot: z.boolean(),
});
export const blockedTranscriptAccess = {
  local: false,
  shared: false,
  chatgpt: false,
  openai: false,
  copilot: false,
};
export const transcriptAccess = z.strictObject({
  // Older installations store only local and shared. An absent override must still inherit.
  defaults: transcriptFlags.extend({
    chatgpt: z.boolean().default(false),
    openai: z.boolean().default(false),
    copilot: z.boolean().default(false),
  }),
  overrides: transcriptFlags.partial(),
});
const recipient = transcriptFlags.keyof();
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
