import { assign, setup } from "xstate";
import type { PauseReview } from "./model";
import type { SpeechReview, SpeechCorrection, textCorrection } from "./transcript-edit";
import type { InputFrom } from "xstate";
import { z } from "zod";

// Desktop commands share the same dispatch path as buttons. An unknown
// command must never open an invisible modal that disables shortcuts.
const standard = z.enum([
  "file",
  "desktop",
  "folder",
  "settings",
  "projectSettings",
  "renderLimits",
  "agentSettings",
  "cardDefaults",
  "removeAllAssets",
  "shortcuts",
  "clip",
  "card",
  "beat",
  "note",
  "transcript",
  "importTranscript",
  "history",
  "timelineCuts",
]);
const asset = z.enum(["renameAsset", "editCard", "moveAsset", "removeAsset"]);
export type PauseSource =
  | { kind: "agent" }
  | { kind: "mcp"; clipId?: string; includeEdges?: boolean; prepared?: PauseReview };
type Open =
  | {
      type: "CORRECTION";
      name: "correctTranscript";
      review: SpeechCorrection;
      direct: boolean;
      complete: InputFrom<typeof textCorrection>["complete"];
    }
  | { type: "DIALOGUE"; name: "reviewTranscript"; review: SpeechReview }
  | { type: "CUTS"; name: "reviewCuts"; source?: PauseSource }
  | { type: "OPEN"; name: z.infer<typeof standard> }
  | { type: "ASSET"; name: z.infer<typeof asset>; id: string };

export function dialogEvent(name: string, id?: string, source?: PauseSource): Open | undefined {
  if (name === "reviewCuts") {
    return { type: "CUTS", name, source };
  }
  const target = asset.safeParse(name);
  if (target.success && id) {
    return { type: "ASSET", name: target.data, id };
  }
  const dialog = standard.safeParse(name);
  return dialog.success ? { type: "OPEN", name: dialog.data } : undefined;
}

export const editorDialog = setup<{ dialog?: Open }, Open | { type: "CLOSE" }>({}).createMachine({
  context: {},
  initial: "closed",
  states: {
    closed: { entry: assign({ dialog: undefined }) },
    standard: {},
    asset: {},
  },
  on: {
    CLOSE: ".closed",
    DIALOGUE: { target: ".standard", actions: assign({ dialog: ({ event }) => event }) },
    CORRECTION: { target: ".standard", actions: assign({ dialog: ({ event }) => event }) },
    CUTS: { target: ".standard", actions: assign({ dialog: ({ event }) => event }) },
    OPEN: { target: ".standard", actions: assign({ dialog: ({ event }) => event }) },
    ASSET: { target: ".asset", actions: assign({ dialog: ({ event }) => event }) },
  },
});
