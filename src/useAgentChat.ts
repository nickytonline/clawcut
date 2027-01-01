import { sessionId } from "./desktop-ipc";
import type { TranscriptStatus } from "./Transcript";
import type { Playhead } from "./TimelinePreview";
import { useCallback, useState, useRef, useLayoutEffect } from "react";
import type { ReactNode, RefObject } from "react";
import { z } from "zod";
import { useLocalCommand } from "./useLocalCommand";
import {
  chatContext,
  applyRenderedClip,
  visualRecipe,
  videoEditIntent,
  inspectClipIntent,
  findPausesIntent,
  transcriptSearch,
  context,
  animationIntent,
  projectSchema,
  assetSchema,
  uid,
} from "./model";
import { localExtraction } from "./audio";
import { transcriptIntent, correctionIntent } from "./transcript-edit";
import type { TranscriptCorrection } from "./editor-tools";
import type { TranscriptRequest } from "./editor-tools";
import { webIntent } from "./domains";
import { sequenceIntent } from "./composition";
import type { Asset, Project, EditorAction, EditorReply, compile } from "./model";
import { useStore } from "zustand";
import { useAgentSession } from "./useAgentSession";
import { useChatScroll } from "./useChatScroll";
import { useMachine, useSelector } from "@xstate/react";
import { sendReview } from "./send-review";
import type { AgentReview } from "./agent-review";
import { useProjectSkills } from "./ProjectSkills";
import { resolveSkill } from "./skills";
import { useOllamaModels, useSubscriptionModels } from "./AgentModels";
import { subscriptions, selectedSubscription } from "./subscription-sign-in";
import type { useModelPreference } from "./AgentModels";
import { useMediaNameSharing } from "./useMediaNameSharing";
import { suggestedIncrease } from "./render-limits";
import type { FileIncrease, RenderLimitFailure } from "./render-limits";

export const promptLimit = 1500;
export const directSendKey = "clawcut.sendWithoutAsking";

export type AgentProps = {
  seekSpeech: (frame: number) => void;
  transcriptAccess?: Pick<TranscriptStatus, "chatgpt" | "copilot" | "openai">;
  sidebarTrigger: ReactNode;
  layoutMenu: ReactNode;
  connectMcp?: () => void;
  openSettings: () => void;
  openRenderLimits: () => void;
  modelPreference: ReturnType<typeof useModelPreference>;
  composer: RefObject<HTMLTextAreaElement | null>;
  project: Project;
  projectPlan: ReturnType<typeof compile>;
  revision: string;
  isCurrent: (expected: string) => boolean;
  run: (action: EditorAction, request: string) => boolean;
  clock: Playhead;
  selected?: string;
  batch?: Array<string>;
  id?: string;
  edit: (p: Project, request: string) => boolean;
  updatingHistory: boolean;
  dismissed: (request: string) => void;
  review: AgentReview;
  togglePreview: () => void;
  reviewCuts?: () => void;
  reviewTranscript?: (request: TranscriptRequest) => boolean;
  correctTranscript?: (request: TranscriptCorrection) => boolean;
  reviewTimelineCuts?: { open: () => void; reason?: never } | { reason: string; open?: never };
  pausePlayback: () => void;
  save: () => void;
};

function useAgentProvider({ id, modelPreference, transcriptAccess }: AgentProps) {
  const { choice } = modelPreference;
  const models = useOllamaModels(id);
  const available = models.data?.length ? models.data : ["qwen2.5:7b"];
  const catalogs = {
    chatgpt: useSubscriptionModels(subscriptions.chatgpt, id),
    copilot: useSubscriptionModels(subscriptions.copilot, id),
  };
  const subscription = selectedSubscription(choice);
  const provider: "chatgpt" | "copilot" | "openai" | undefined =
    subscription?.key ?? (choice === "@openai" ? "openai" : undefined);
  const remote = Boolean(provider);
  const destination = subscription ? subscription.name + " (plan)" : "OpenAI (API billing)";
  const model = subscription
    ? choice.slice(choice.indexOf("/") + 1)
    : remote
      ? "gpt-4.1-mini"
      : choice || available[0];
  const missingLocal = !remote && !!choice && !models.data?.includes(choice);
  const unavailable =
    missingLocal || (!!subscription && !catalogs[subscription.key].data?.includes(model));
  return {
    models,
    available,
    catalogs,
    subscription,
    provider,
    remote,
    destination,
    shareSpeech: provider && transcriptAccess?.[provider],
    model,
    missingLocal,
    unavailable,
  };
}

function requestRoute(
  { project, selected, batch }: Pick<AgentProps, "project" | "selected" | "batch">,
  question: string,
  explicit: boolean,
  activeSkill: ReturnType<typeof resolveSkill>["selected"],
  reference?: Asset,
) {
  const search = explicit ? undefined : transcriptSearch(question);
  const extracting =
    !search && !reference && localExtraction(project, question, selected, activeSkill, batch);
  const inspecting = !search && !extracting && !explicit && inspectClipIntent(question);
  const web =
    !search &&
    !extracting &&
    !explicit &&
    !activeSkill?.recipe &&
    !inspecting &&
    webIntent(question);
  const webChoice = web && web.name === "choose_web_tool" ? web.prompt : undefined;
  const plain = !reference && !explicit && !activeSkill;
  const findPauses = plain && findPausesIntent(question);
  const transcriptEdit = plain && transcriptIntent(question);
  const transcriptCorrection = plain && correctionIntent(question);
  const timelineCuts =
    plain && /^(?:please )?review (?:the |my )?(?:timeline )?cuts[.!]?$/i.test(question);
  const localOnly =
    !!transcriptCorrection ||
    !!transcriptEdit ||
    timelineCuts ||
    !!findPauses ||
    !!search ||
    !!extracting ||
    (!!web && !webChoice) ||
    inspecting ||
    !!activeSkill?.recipe;
  const customEdit = !search && !web && videoEditIntent(question);
  return {
    transcriptCorrection,
    transcriptEdit,
    timelineCuts,
    findPauses,
    search,
    extracting,
    inspecting,
    web,
    webChoice,
    localOnly,
    customEdit,
  };
}

function useRequestContext(
  { id, project, projectPlan, clock, selected, batch }: AgentProps,
  text: string,
  inspect: boolean,
  messages: ReturnType<typeof useAgentSession>["prior"]["data"],
  reference?: Asset,
) {
  const memory = chatContext(project, messages ?? [], text.trim());
  // Track every frame only when the shared timeline context is visible.
  const at = useStore(clock, (frame) => (inspect ? frame : undefined)) ?? clock.getState();
  const clip = selected
    ? project.clips.find((c) => c.id === selected)
    : projectPlan.clips.find(
        (c) => c.track === "video" && c.start <= at && at < c.start + c.frames,
      );
  const asset = project.assets.find((a) => a.id === clip?.asset);
  const skills = useProjectSkills(id);
  const availableSkills = skills.data?.filter((item) => item.approved) ?? [];
  const {
    selected: activeSkill,
    explicit,
    question,
  } = resolveSkill(skills.data ?? [], text.trim());
  const route = requestRoute(
    { project, selected, batch },
    question,
    explicit,
    activeSkill,
    reference,
  );
  const { web, customEdit } = route;

  const prompt = context(
    project,
    question,
    at,
    selected,
    memory,
    activeSkill,
    reference?.id,
    batch,
    projectPlan,
  );
  const composing = z.object({ composition: z.object({}) }).safeParse(JSON.parse(prompt)).success;
  const animationMode = !web && !composing && !customEdit && animationIntent(question, memory);
  const placement = composing && sequenceIntent(question);
  const unknownSkill = !!id && skills.isSuccess && explicit && !activeSkill;
  return {
    memory,
    at,
    clip,
    asset,
    skills,
    availableSkills,
    activeSkill,
    explicit,
    question,
    ...route,
    prompt,
    composing,
    animationMode,
    placement,
    unknownSkill,
  };
}

function useProposalReview(
  { id, review, dismissed, togglePreview, edit, isCurrent, revision, project }: AgentProps,
  installSequence: ReturnType<typeof useAgentSession>["installSequence"],
  setError: (message: string) => void,
) {
  const state = useSelector(review, (snapshot) => snapshot);
  const { proposal, job } = state.context;
  const previewing = state.matches({ review: "preview" });
  const installing = state.hasTag("installing");
  const comparing = state.hasTag("comparison");
  const comparisonReady = state.matches({ review: { comparing: "ready" } });
  const onFrames = useCallback(
    (ready: boolean) => review.send({ type: "FRAMES", ready }),
    [review],
  );
  function dismiss() {
    if (proposal) {
      dismissed(proposal.request);
    }
    if (previewing) {
      togglePreview();
    }
    review.send({ type: "RESET" });
  }
  const opening =
    proposal?.edits.length === 1 && proposal.edits[0].op === "holdOpening"
      ? proposal.edits[0]
      : undefined;
  const visual = proposal && visualRecipe(proposal.edits);
  const comparisonId =
    proposal?.animation?.replaceClip ??
    (proposal?.p.clips.some((c) => c.id === visual?.id && !c.card && c.asset)
      ? visual?.id
      : undefined);
  const compareTitle = opening ? "Compare opening" : "Compare clip";
  const addMedia = useLocalCommand({
    mutationKey: ["installAgentMedia", id],
    mutationFn: async (input: string | { request: string; replace: boolean }) => {
      if (typeof input !== "string") {
        return installSequence(project, input.request, input.replace);
      }
      const request = input;
      if (proposal?.extraction) {
        return projectSchema.parse(
          await window.desktop.invoke("extractAudio", {
            id: sessionId(id),
            project,
            input: proposal.extraction,
          }),
        );
      }
      const asset = assetSchema.parse(
        proposal?.globalAsset
          ? await window.desktop.invoke("importGlobalAsset", {
              id: sessionId(id),
              assetId: proposal.globalAsset.id,
            })
          : proposal?.animation
            ? await window.desktop.invoke("addAnimation", { id: sessionId(id), request, project })
            : await window.desktop.invoke("addImage", { id: sessionId(id), request }),
      );
      return proposal?.animation?.replaceClip
        ? applyRenderedClip(project, proposal.animation.replaceClip, asset)
        : { ...project, assets: [...project.assets, asset] };
    },
    onSuccess: (next, input) => {
      const request = typeof input === "string" ? input : input.request;
      if (review.getSnapshot().context.proposal?.request !== request) {
        return;
      }
      if (!isCurrent(revision) || proposal?.revision !== revision) {
        review.send({ type: "INSTALL_FAILED" });
        setError("Project changed. Ask again to refresh.");
        return;
      }

      if (edit(next, request)) {
        review.send({ type: "RESET" });
      } else {
        review.send({ type: "INSTALL_FAILED" });
      }
    },
    onError: (e, input) => {
      const request = typeof input === "string" ? input : input.request;
      if (review.getSnapshot().context.proposal?.request !== request) {
        return;
      }
      review.send({ type: "INSTALL_FAILED" });
      setError(e.message);
    },
  });
  function install(input: string | { request: string; replace: boolean }) {
    if (review.getSnapshot().can({ type: "INSTALL" })) {
      review.send({ type: "INSTALL" });
      addMedia.mutate(input);
    }
  }
  return {
    proposal,
    job,
    previewing,
    installing,
    comparing,
    comparisonReady,
    onFrames,
    dismiss,
    opening,
    comparisonId,
    compareTitle,
    addMedia,
    install,
  };
}

function useSharingOptions({ id, project, modelPreference: { choice } }: AgentProps) {
  const [disclosure, notify] = useMachine(sendReview);
  const inspect = disclosure.hasTag("inspecting");
  const confirming = disclosure.hasTag("confirming");
  const sharingOpen = disclosure.hasTag("sharing");
  const [directSend, setDirectSend] = useState(() => {
    try {
      return localStorage.getItem(directSendKey) !== "false";
    } catch {
      // If a saved preference is unreadable, keep review available.
      return false;
    }
  });
  const sharing = useMediaNameSharing(id);
  const shareNames = sharing.scope !== "off" && project.assets.length > 0;
  const clearOnce = sharing.clearOnce;
  useLayoutEffect(() => {
    notify({ type: "MODEL_CHANGED" });
    clearOnce();
  }, [choice, notify, clearOnce]);
  return {
    notify,
    inspect,
    confirming,
    sharingOpen,
    sharing,
    shareNames,
    directSend,
    setDirectSend,
  };
}

function providerPending(
  { unavailable, remote }: ReturnType<typeof useAgentProvider>,
  localOnly: boolean,
  sharingPending: boolean,
) {
  return !localOnly && (unavailable || (remote && sharingPending));
}

type SentQuestion = NonNullable<ReturnType<typeof useAgentSession>["sentQuestion"]>;
const retryFields = [
  "question",
  "revision",
  "model",
  "provider",
  "remote",
  "referenceId",
  "selected",
  "at",
  "prompt",
  "id",
  "chatId",
] as const;
type RetryContext = Pick<
  SentQuestion,
  Exclude<(typeof retryFields)[number], "id" | "chatId"> | "batch"
> & { id?: string; chatId?: string };

function useRetryOffer(
  clock: Playhead,
  problem: string | RenderLimitFailure,
  previous: SentQuestion | undefined,
  current: RetryContext,
  waiting: boolean,
  directSend: boolean,
) {
  // During playback the prompt normally follows the clock only while inspected.
  // Subscribe to crossing the failed frame, without re-rendering on every tick.
  const failedFrame = typeof problem !== "string" && problem.nextFileMiB ? previous?.at : undefined;
  const onFailedFrame = useStore(clock, (frame) => frame === failedFrame);
  if (
    !onFailedFrame ||
    typeof problem === "string" ||
    !previous ||
    waiting ||
    (current.remote && !directSend)
  ) {
    return;
  }
  if (!retryFields.every((key) => previous[key] === current[key])) {
    return;
  }
  if (JSON.stringify(current.batch) !== JSON.stringify(previous.batch)) {
    return;
  }
  return suggestedIncrease(problem.renderLimit, problem);
}

function describeProblem(problem: string | RenderLimitFailure) {
  return typeof problem === "string"
    ? { error: problem, canAdjustLimits: false }
    : { error: problem.message, canAdjustLimits: problem.renderLimit !== "fixed" };
}

export function useAgentChat(panel: AgentProps) {
  const {
    id,
    project,
    clock,
    selected,
    batch,
    modelPreference,
    composer,
    review,
    edit,
    isCurrent,
    pausePlayback,
    revision,
    updatingHistory,
    togglePreview,
    save,
  } = panel;
  const { preference } = modelPreference;
  const [text, setText] = useState("");
  const disclosure = useSharingOptions(panel);
  const { inspect, notify, confirming, directSend, sharing, shareNames } = disclosure;
  const [sources, setSources] = useState<EditorReply["web"]>();
  const [problem, setError] = useState<string | RenderLimitFailure>("");
  const { error, canAdjustLimits } = describeProblem(problem);
  const [referenceId, setReferenceId] = useState<string>();
  const session = useAgentSession({
    seekSpeech: panel.seekSpeech,
    id,
    review,
    edit,
    isCurrent,
    pausePlayback,
    setError,
    restoreDraft(value, focus) {
      changeDraft(value);
      if (focus) {
        composer.current?.focus();
      }
    },
    onReply(sources) {
      setSources(sources);
      setReferenceId(undefined);
    },
  });
  const { prior, installSequence, inProgress, status, loading, ask } = session;
  const connection = useAgentProvider(panel);
  const { provider, remote, model } = connection;
  const [chosenChat, chooseChat] = useState<string>();
  const activeChat = chosenChat ?? prior.data?.at(-1)?.chatId;
  const messages = prior.data?.filter((exchange) => exchange.chatId === activeChat);
  const reference = project.assets.find((a) => a.id === referenceId);
  function attach(asset?: Asset) {
    setReferenceId(asset?.id);
    notify({ type: "EDIT" });
    composer.current?.focus();
  }
  const historyIndex = useRef<number | undefined>(undefined);
  const prefix = text.trim() ? text + "\n" : "";
  const remaining = promptLimit - prefix.length;
  function changeDraft(value: string) {
    notify({ type: "EDIT" });
    historyIndex.current = undefined;
    setText(value);
  }
  function insertPrompt(value: string) {
    changeDraft(prefix + value);
    composer.current?.focus();
  }
  function recall(direction: -1 | 1) {
    // Recall is project-wide. Nothing enters the next request until the user sends it.
    const history = prior.data;
    if (
      !history?.length ||
      (historyIndex.current === undefined && (text !== "" || direction === 1))
    ) {
      return false;
    }
    const index = Math.max(0, (historyIndex.current ?? history.length) + direction);
    if (index >= history.length) {
      changeDraft("");
    } else {
      historyIndex.current = index;
      notify({ type: "EDIT" });
      setText(history[index].question);
    }
    return true;
  }

  const intent = useRequestContext(panel, text, inspect, messages, reference);
  const { at, question, prompt, activeSkill, memory, localOnly, skills, unknownSkill } = intent;
  const approval = useProposalReview(panel, installSequence, setError);
  const { proposal, installing, dismiss, previewing } = approval;
  const { list, readingHistory, onScroll, followLatest } = useChatScroll({
    history: prior.data,
    chat: activeChat,
    inProgress,
    proposal: proposal?.request,
    network: session.permissionToken,
    error,
  });
  function switchChat(chat: string) {
    if (inProgress || installing || chat === activeChat) {
      return;
    }
    dismiss();
    sharing.clearOnce();
    setReferenceId(undefined);
    changeDraft("");
    setError("");
    setSources(undefined);
    followLatest();
    chooseChat(chat);
    composer.current?.focus();
  }
  const waiting =
    !!intent.search?.error ||
    (!!referenceId && !reference) ||
    providerPending(connection, localOnly, sharing.pending) ||
    unknownSkill ||
    installing ||
    inProgress ||
    status === "restarting" ||
    updatingHistory ||
    (!!id && (loading || preference.isPending || skills.isPending));
  const draft = {
    model,
    provider,
    remote,
    question: text.trim(),
    revision,
    selected,
    batch,
    referenceId,
  };
  const increase = useRetryOffer(
    clock,
    problem,
    session.sentQuestion,
    { ...draft, id, chatId: activeChat, at, prompt },
    waiting,
    directSend,
  );
  function send(confirmed = false, approved?: FileIncrease) {
    if (!id) {
      save();
      return;
    }
    if (!text.trim() || waiting) {
      return;
    }
    if (intent.transcriptEdit) {
      if (panel.reviewTranscript?.(intent.transcriptEdit)) {
        setError("");
        changeDraft("");
      } else {
        setError(
          "Finish the current edit and check timeline transcription, local transcript access and selection.",
        );
      }
      return;
    }
    if (intent.transcriptCorrection) {
      if (panel.correctTranscript?.(intent.transcriptCorrection)) {
        setError("");
        changeDraft("");
      } else {
        setError(
          "Finish the current edit and check timeline transcription, local transcript access and selection.",
        );
      }
      return;
    }
    if (intent.timelineCuts) {
      if (panel.reviewTimelineCuts?.open) {
        setError("");
        changeDraft("");
        panel.reviewTimelineCuts.open();
      } else {
        setError(
          panel.reviewTimelineCuts?.reason ??
            "No timeline cuts to review. Split or trim a video first, or ask to find pauses.",
        );
      }
      return;
    }
    if (!localOnly && remote && !directSend && !(confirmed && confirming)) {
      notify({ type: "REVIEW" });
      return;
    }
    const request = uid();
    if (!review.getSnapshot().can({ type: "ASK", request })) {
      return;
    }
    const requestFrame = clock.getState();
    if (approved && requestFrame !== at) {
      return;
    }
    notify({ type: "SENT" });
    setError("");
    // The previous proposal stays in history as unapplied. Only the new
    // response can become a proposal, always relative to the live project.
    if (previewing) {
      togglePreview();
    }
    const chatId = activeChat ?? uid();
    followLatest();
    chooseChat(chatId);
    review.send({ type: "ASK", request });
    setSources(undefined);
    ask({
      input: {
        id,
        ...draft,
        increase: approved,
        request,
        chatId,
        project,
        at: requestFrame,
        prompt:
          requestFrame === at
            ? prompt
            : context(
                project,
                question,
                requestFrame,
                selected,
                memory,
                activeSkill,
                reference?.id,
                batch,
                panel.projectPlan,
              ),
        names:
          remote && shareNames && !localOnly
            ? project.assets.map((asset) => asset.name)
            : undefined,
      },
      historyRevision: memory?.revision,
    });
    sharing.clearOnce();
    changeDraft("");
  }

  return {
    panel,
    session,
    approval,
    connection,
    intent,
    activeChat,
    messages,
    sources,
    error,
    canAdjustLimits,
    increase,
    setError,
    list,
    readingHistory,
    onScroll,
    followLatest,
    switchChat,
    waiting,
    send,
    draft: { text, reference, referenceId, attach, remaining, changeDraft, insertPrompt, recall },
    disclosure,
  };
}

export type Chat = ReturnType<typeof useAgentChat>;
