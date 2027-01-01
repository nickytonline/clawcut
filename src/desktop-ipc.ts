import type { mcpTools } from "./mcp-client";
import type { z } from "zod";
import type {
  DeviceSettings,
  loggingSettings,
  settingInputs,
  transcriptAccess,
  transcriptChange,
} from "./device-settings";
import type { profileStatus, setupStatus, Subscription } from "./subscription-sign-in";
import type { CompositionPreview } from "./composition";
import type { DomainRule, networkPrompt, networkDecision, networkRevocation } from "./domains";
import type { sitePrompt, siteDecision } from "./sites";
import type { proposeClipEdit, proposeComposition } from "./editor-tools";
import type { nativeSnapshot, privateText, snapshot } from "./log-contract";
import type {
  Asset,
  CardStyle,
  Conversation,
  EditorReply,
  ExportOptions,
  ExportResolution,
  Extraction,
  PauseReview,
  Project,
  Reply,
  Report,
} from "./model";
import type { Skill, SkillDraft } from "./skills";
import type {
  FileIncrease,
  renderChange,
  RenderLimitFailure,
  renderSettings,
} from "./render-limits";

type Command<Input, Result> = { input: Input; result: Result };
type Session = { id: string };
type Request = Session & { request: string };
type Cut = Session & { project: Project };
type Opened = Cut;
type Preference<K extends keyof typeof settingInputs, Result> = Command<
  z.input<(typeof settingInputs)[K]>,
  Result
>;
type ProjectSettings = {
  folder: string;
  globalAssetsDirectory: string;
  domains: Array<DomainRule>;
  sessionGrants?: Array<DomainRule>;
  sites?: Array<string>;
  temporarySites?: Array<string>;
  approved: boolean;
};
export type SkillChange =
  | { action: "share"; item: Skill; enabled: boolean }
  | { action: "add" }
  | { action: "approve"; item: Skill }
  | { action: "remove"; name: string }
  | { action: "automatic"; name: string; enabled: boolean }
  | { action: "saveDraft"; draft: SkillDraft };

type Ask = Request &
  Cut & {
    increase?: FileIncrease;
    chatId: string;
    revision: string;
    question: string;
    at: number;
    selected?: string;
    batch?: Array<string>;
    referenceId?: string;
    prompt: string;
    names?: Array<string>;
    remote: boolean;
    provider?: "chatgpt" | "copilot" | "openai";
    model: string;
  };

// Only actions available to the sandboxed renderer belong here. IPC still crosses
// a trust boundary, so keep runtime parsing and sender checks in the handlers.
export type DesktopCommands = {
  transcriptAccess: Command<{ id?: string }, z.infer<typeof transcriptAccess>>;
  setTranscriptAccess: Command<z.infer<typeof transcriptChange>, z.infer<typeof transcriptAccess>>;
  transcriptControl: Command<
    Session & {
      event:
        | { type: "SYNC"; revision: string; project: Project; busy: boolean }
        | { type: "PAUSE" | "RESUME" };
    },
    void
  >;
  transcriptPage: Command<
    Session & { revision: string } & (
        | { query: { search?: string; offset?: number; assetId?: string } }
        | { words: true }
      ),
    unknown
  >;
  settings: Command<void, DeviceSettings>;
  setAutosave: Preference<"setAutosave", boolean>;
  setExportResolution: Preference<"setExportResolution", ExportResolution>;
  setLogLevel: Preference<"setLogLevel", z.infer<typeof loggingSettings>>;
  chooseModel: Preference<"chooseModel", string>;
  setMcpAlways: Preference<"setMcpAlways", boolean>;
  chooseProjectsDirectory: Command<void, { projectsDirectory: string }>;
  chooseGlobalAssetsDirectory: Command<void, string>;

  bootstrap: Command<void, Opened | null>;
  new: Command<void, Opened | null>;
  open: Command<void, Opened | null>;
  openProjectPath: Command<Request & { path: string }, Opened>;
  createProjectPath: Command<Request & { path: string }, Opened>;
  beforeNewProject: Command<Session, "save" | "discard" | "cancel">;
  save: Command<Cut, void>;
  changed: Command<Session, boolean>;
  dirty: Command<Session & { value: boolean }, void>;
  reload: Command<Session, Project>;
  projectSettings: Command<Session, ProjectSettings>;
  renderLimits: Command<Session, z.infer<typeof renderSettings>>;
  setRenderLimits: Command<z.infer<typeof renderChange>, z.infer<typeof renderSettings>>;
  saveProjectSettings: Command<
    Session & { domains: Array<DomainRule>; sites?: Array<string> },
    ProjectSettings
  >;
  decideSite: Command<z.infer<typeof siteDecision>, void>;
  revokeSite: Command<Session & { origin: string }, ProjectSettings>;
  revokeNetworkGrant: Command<z.infer<typeof networkRevocation>, ProjectSettings>;
  decideNetworkGrant: Command<z.infer<typeof networkDecision>, void>;
  allowDomain: Command<Session & { rule: DomainRule }, "applied" | "already_allowed">;
  mediaNameSharing: Command<Session, boolean>;
  setMediaNameSharing: Command<Session & { enabled: boolean }, boolean>;

  import: Command<Session & { one: boolean }, Array<Asset>>;
  globalAssets: Command<Session, Array<Asset>>;
  promoteAsset: Command<Session & { asset: Asset }, Asset>;
  renameGlobalAsset: Command<Session & { assetId: string; name: string }, Asset>;
  importGlobalAsset: Command<Session & { assetId: string }, Asset>;
  deleteGlobalAsset: Command<Session & { assetId: string }, void>;
  audioStreams: Command<Cut & { input: Extraction }, number>;
  extractAudio: Command<Cut & { input: Extraction }, Project>;
  reviewPauses: Command<
    Request & Cut & { clipIds: Array<string>; includeEdges: boolean },
    PauseReview
  >;
  cancelPauseScan: Command<Request, void>;
  scrubAudio: Command<Session & { path: string; block: number }, Uint8Array>;
  previewCard: Command<
    Session & { text: string; subtitle?: string; portrait: boolean; cardStyle?: CardStyle },
    string
  >;
  compareOpening: Command<Cut & { clipId: string; frames: number }, Array<string>>;
  compareClip: Command<
    Cut & { clipId: string; edits?: Reply["edits"]; request?: string; start: number },
    Array<string>
  >;
  export: Command<
    Cut & { options: ExportOptions; mcp?: { request: string; revision: string } },
    (Report & { filename?: string }) | null
  >;
  reports: Command<Session, Array<Report>>;
  show: Command<Session & { version: string }, void>;

  agentStatus: Command<
    Session,
    | "starting"
    | "ready"
    | "thinking"
    | "unavailable"
    | "restarting"
    | {
        request: string;
        label: string;
        site?: z.infer<typeof sitePrompt>;
        network?: z.infer<typeof networkPrompt>;
      }
  >;
  models: Command<Session, Array<string>>;
  subscriptionProfile: Command<
    Session & { provider: Subscription["key"] },
    z.infer<typeof profileStatus>
  >;
  copilotModels: Command<Session, Array<string>>;
  connectCopilot: Command<Session, number | null>;
  signOutCopilot: Command<Session, boolean>;
  copilotSetupStatus: Command<Session & { since: number }, z.infer<typeof setupStatus>>;
  chatgptModels: Command<Session, Array<string>>;
  connectChatGPT: Command<Session, number | null>;
  signOutChatGPT: Command<Session, boolean>;
  chatgptSetupStatus: Command<Session & { since: number }, z.infer<typeof setupStatus>>;
  skills: Command<Session, Array<Skill>>;
  updateSkills: Command<Session & { change: SkillChange }, Array<Skill> | null>;
  conversation: Command<Session, Conversation>;
  ask: Command<Ask, EditorReply | { cancelled: true } | RenderLimitFailure>;
  cancelAsk: Command<Request, void>;
  reviewOutcome: Command<Request & { outcome: "applied" | "undone" | "dismissed" }, void>;
  addImage: Command<Request, Asset>;
  addAnimation: Command<Request & Cut & { replace?: boolean }, Project | Asset>;

  previewClipEdit: Command<
    Request & Cut & { increase?: FileIncrease; edit: z.infer<typeof proposeClipEdit>["arguments"] },
    true | RenderLimitFailure
  >;
  previewComposition: Command<
    Request &
      Cut & { increase?: FileIncrease; edit: z.infer<typeof proposeComposition>["arguments"] },
    CompositionPreview | RenderLimitFailure
  >;
  dismissClipEdit: Command<Request, void>;
  dismissMcpExport: Command<Request, void>;
  dismissMcpUpload: Command<Request, void>;
  addMcpUpload: Command<Request & { revision: string }, Asset>;
  mcpSetup: Command<
    Session,
    {
      adapter: string | null;
      mode: "development" | "production" | "packaged" | "unsupported";
      running: boolean;
      tools: z.infer<typeof mcpTools>;
    }
  >;
  editorResult: Command<Request & { value: object }, void>;

  showLogs: Command<Session, void>;
  showOpenShellLogs: Command<Session, void>;
  projectLogs: Command<Session, z.infer<typeof snapshot>>;
  logDetail: Command<Session & { detailId: string }, z.infer<typeof privateText>>;
  clearProjectLogs: Command<Session, boolean>;
  checkIsolation: Command<Session, boolean>;
  exportLogs: Command<Session & { denials: boolean; includeText: boolean }, boolean>;
  openShellLogs: Command<Session, z.infer<typeof nativeSnapshot>>;
  clearOpenShellLogs: Command<Session & { sandbox?: string }, boolean>;
  exportOpenShellLogs: Command<Session & { sandbox?: string; denials: boolean }, boolean>;
};

export type DesktopInvoke = <K extends keyof DesktopCommands>(
  action: K,
  ...args: DesktopCommands[NoInfer<K>]["input"] extends void
    ? []
    : [data: DesktopCommands[NoInfer<K>]["input"]]
) => Promise<DesktopCommands[K]["result"]>;

export function sessionId(id?: string) {
  if (!id) {
    throw Error("Open a project folder first");
  }
  return id;
}
