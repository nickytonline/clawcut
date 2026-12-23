import type { Playhead } from "./TimelinePreview";
import { useCallback, useState, useRef, useEffect, useLayoutEffect } from "react";
import type { ReactNode, RefObject } from "react";
import { z } from "zod";
import { Menu } from "@base-ui/react/menu";
import {
  ArrowUp,
  ArrowDown,
  Bot,
  AudioLines,
  ChevronDown,
  ChevronRight,
  Cloud,
  Clock,
  ListVideo,
  MessageSquareText,
  ScanSearch,
  Scissors,
  Square,
  Settings,
  TextQuote,
  UserRound,
} from "lucide-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  conversation,
  chatContext,
  applyRenderedClip,
  visualRecipe,
  videoEditIntent,
  inspectClipIntent,
  apply,
  context,
  editorReply,
  animationIntent,
  projectSchema,
  assetSchema,
  projectAssets,
  mediaJob,
  compile,
  cardDurationWarning,
  fps,
  time,
  uid,
} from "./model";
import { localExtraction } from "./audio";
import { AudioReview } from "./AudioReview";
import { webIntent, searchHost } from "./domains";
import { sequenceIntent } from "./composition";
import { CompositionReview } from "./CompositionReview";
import { WebSources } from "./WebSources";
import type { Asset, Project, EditorAction, EditorReply } from "./model";
import { useStore } from "zustand";
import { useMachine, useSelector } from "@xstate/react";
import { sendReview } from "./send-review";
import type { AgentReview } from "./agent-review";
import { Button, Modal } from "./ui";
import { SkillDraftReview, useProjectSkills } from "./ProjectSkills";
import { resolveSkill } from "./skills";
import { useOllamaModels, useChatGPTModels } from "./AgentModels";
import type { useModelPreference } from "./AgentModels";
import { AssetPicker, AssetReference } from "./AgentAsset";
import { OpeningComparison } from "./OpeningComparison";
import { ChatPicker } from "./ChatPicker";
import { useMediaNameSharing } from "./useMediaNameSharing";

const starters = [
  { Icon: ListVideo, label: "Summarize this cut" },
  { Icon: Scissors, label: "Suggest tighter trims" },
  { Icon: MessageSquareText, label: "Review open notes" },
];
const notesPrompt =
  "Read the open notes and propose the timeline edits they request. Explain anything you can't do. Leave note statuses unchanged.";
const promptLimit = 1500;
const seconds = (n: number) => Number((n / fps).toFixed(2)) + "s";

const directSendKey = "clawcut.sendWithoutAsking";

function ChatQuestion({ text }: { text: string }) {
  return (
    <>
      <div className="speaker justify-end">
        <UserRound aria-hidden="true" />
        <strong>You</strong>
      </div>
      <div className="question">{text}</div>
    </>
  );
}

function AgentLabel({ model }: { model?: string }) {
  return (
    <div className="speaker agent-speaker">
      <strong className="inline-flex items-center gap-1.5">
        <Bot aria-hidden="true" />
        Agent
      </strong>
      {model && <span className="min-w-0 wrap-anywhere">{model}</span>}
    </div>
  );
}

export function Agent({
  sidebarTrigger,
  layoutMenu,
  openSettings,
  modelPreference,
  composer,
  review,
  updatingHistory,
  dismissed,
  togglePreview,
  pausePlayback,
  project,
  revision,
  isCurrent,
  run,
  clock,
  selected,
  batch,
  id,
  edit,
  save,
}: {
  sidebarTrigger: ReactNode;
  layoutMenu: ReactNode;
  openSettings: () => void;
  modelPreference: ReturnType<typeof useModelPreference>;
  composer: RefObject<HTMLTextAreaElement | null>;
  project: Project;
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
  pausePlayback: () => void;
  save: () => void;
}) {
  const { choice, preference, saveChoice, selectModel } = modelPreference;
  const [text, setText] = useState("");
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
  const agent = useQuery({
    queryKey: ["agentStatus", id],
    enabled: Boolean(id),
    retry: false,
    refetchInterval: (query) =>
      query.state.data === "ready" || query.state.data === "unavailable" ? 2000 : 400,
    queryFn: async () =>
      z
        .union([
          z.enum(["starting", "ready", "thinking", "unavailable", "restarting"]),
          z.object({ request: mediaJob.shape.request, label: z.string().max(180) }),
        ])
        .parse(await window.desktop.invoke("agentStatus", { id })),
  });
  const activeRequest = typeof agent.data === "object" ? agent.data : undefined;
  const status =
    typeof agent.data === "string"
      ? agent.data
      : activeRequest
        ? "thinking"
        : agent.isError
          ? "unavailable"
          : "starting";
  const models = useOllamaModels(id);
  const prior = useQuery({
    queryKey: ["conversation", id],
    enabled: Boolean(id),
    queryFn: async () => conversation.parse(await window.desktop.invoke("conversation", { id })),
  });
  const [chosenChat, chooseChat] = useState<string>();
  const activeChat = chosenChat ?? prior.data?.at(-1)?.chatId;
  const messages = prior.data?.filter((exchange) => exchange.chatId === activeChat);
  const memory = chatContext(project, messages ?? [], text.trim());
  const available = models.data?.length ? models.data : ["qwen2.5:7b"];
  const chatGPTModels = useChatGPTModels(id);
  const subscription = choice.startsWith("@chatgpt/");
  const provider = subscription ? "chatgpt" : choice === "@openai" ? "openai" : undefined;
  const remote = Boolean(provider);
  const destination = subscription ? "ChatGPT (plan)" : "OpenAI (API billing)";
  const model = subscription
    ? choice.slice("@chatgpt/".length)
    : remote
      ? "gpt-4.1-mini"
      : choice || available[0];
  const missingLocal = !remote && !!choice && !models.data?.includes(choice);
  const unavailable = missingLocal || (subscription && !chatGPTModels.data?.includes(model));
  const list = useRef<HTMLDivElement>(null);
  const [readingHistory, setReadingHistory] = useState(false);
  const sharedText = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (inspect) {
      sharedText.current?.scrollIntoView?.({ block: "nearest" });
    }
  }, [inspect]);
  const cancelReview = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (confirming) {
      cancelReview.current?.focus();
    }
  }, [confirming]);
  const [referenceId, setReferenceId] = useState<string>();
  const reference = project.assets.find((a) => a.id === referenceId);
  const [dragging, setDragging] = useState(false);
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
  // Track every frame only when the shared timeline context is visible.
  const at = useStore(clock, (frame) => (inspect ? frame : undefined)) ?? clock.getState();
  const clip = selected
    ? project.clips.find((c) => c.id === selected)
    : compile(project).clips.find(
        (c) => c.track === "video" && c.start <= at && at < c.start + c.frames,
      );
  const asset = project.assets.find((a) => a.id === clip?.asset);
  const canTrim = asset && asset.kind !== "image";
  const target = selected ? "the selected clip" : "the video clip at the playhead";
  const clipPrompts = [
    { Icon: ListVideo, label: "New video sequence", prompt: "Compose: " },
    ...(asset && asset.kind !== "audio"
      ? [
          { Icon: ScanSearch, label: "Inspect clip", prompt: "Inspect this clip." },
          { Icon: Clock, label: "Custom visual edit", prompt: "Edit: " },
        ]
      : []),
    ...(asset?.kind === "video"
      ? [
          {
            Icon: Clock,
            label: "Fix clipped opening",
            prompt: `Fix the clipped opening of ${target}. Hold frame 3 at the start.`,
          },
        ]
      : []),
    {
      Icon: Clock,
      label: "Keep the first 5 seconds",
      prompt: `Keep only the first 5 seconds of ${target}.`,
    },
    {
      Icon: Scissors,
      label: "Keep the first half",
      prompt: `Keep only the first half of ${target}.`,
    },
    ...(!remote
      ? [
          {
            Icon: AudioLines,
            label: "Remove dead air",
            prompt: `Remove dead air from the beginning and end of ${target}. Keep pauses in the middle.`,
          },
        ]
      : []),
  ];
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
  const [sources, setSources] = useState<EditorReply["web"]>();
  const [error, setError] = useState("");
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
  const task = useMutation({
    mutationFn: async ({
      request,
      chatId,
      question,
      base,
      revision: requestRevision,
      at: requestAt,
      selected: requestSelected,
      batch: requestBatch,
      referenceId: requestReference,
      prompt: requestPrompt,
      names,
      history,
    }: {
      request: string;
      chatId: string;
      question: string;
      base: Project;
      revision: string;
      at: number;
      selected?: string;
      batch?: Array<string>;
      referenceId?: string;
      prompt: string;
      names?: Array<string>;
      history?: ReturnType<typeof chatContext>;
    }) => {
      if (!id) {
        throw Error("Choose a saved project first");
      }
      const response = editorReply.or(z.strictObject({ cancelled: z.literal(true) })).parse(
        await window.desktop.invoke("ask", {
          request,
          chatId,
          project: base,
          revision: requestRevision,
          id,
          question,
          at: requestAt,
          selected: requestSelected,
          batch: requestBatch,
          referenceId: requestReference,
          prompt: requestPrompt,
          names,
          remote,
          provider,
          model,
        }),
      );
      if ("cancelled" in response) {
        return null;
      }
      setSources(response.web);
      return response.edits.length ||
        response.extraction ||
        response.image ||
        response.globalAsset ||
        response.animation ||
        response.composition ||
        response.command
        ? {
            revision: requestRevision,
            extraction: response.extraction,
            command: response.command,
            image: response.image,
            globalAsset: response.globalAsset,
            animation: response.animation,
            composition: response.composition,
            request,
            p: base,
            edits: response.edits,
            next: apply(base, response.edits, history?.revision),
          }
        : undefined;
    },
    onSuccess: async (proposal, v) => {
      if (proposal === null) {
        review.send({ type: "FINISH", request: v.request });
        changeDraft(v.question);
        composer.current?.focus();
        return;
      }
      await prior.refetch();
      setReferenceId(undefined);
      const placement =
        proposal?.composition && !proposal.composition.reviewOnly && sequenceIntent(v.question);
      if (placement === "append" || placement === "replace") {
        const current = () =>
          review.getSnapshot().context.request === v.request && isCurrent(v.revision);
        if (!current()) {
          throw Error("The project changed during rendering. Ask again to refresh.");
        }
        const next = await installSequence(v.base, v.request, placement === "replace");
        if (!current() || !edit(next, v.request)) {
          throw Error("The sequence was not applied. Check the current project and try again.");
        }
        review.send({ type: "FINISH", request: v.request });
        return;
      }
      review.send({ type: "FINISH", request: v.request, proposal });
      if (review.getSnapshot().context.proposal !== proposal) {
        return;
      }
      const picture = proposal && visualRecipe(proposal.edits);
      if (
        proposal &&
        (proposal.composition ||
          proposal.animation?.replaceClip ||
          (picture && proposal.p.clips.some((c) => c.id === picture.id && !c.card && c.asset)))
      ) {
        pausePlayback();
        review.send({ type: "COMPARE" });
      }
    },
    onError: (e, v) => {
      review.send({ type: "FINISH", request: v.request });
      setError(e.message.replace(/^Error invoking remote method 'editor': (?:Error: )?/, ""));
      changeDraft(v.question);
    },
    onSettled: async () => {
      await agent.refetch();
    },
  });
  const inProgress = task.isPending || status === "thinking";
  const requestId = task.isPending ? task.variables.request : activeRequest?.request;
  const stop = useMutation({
    mutationFn: (request: string) => window.desktop.invoke("cancelAsk", { id, request }),
    onSuccess: async () => {
      await agent.refetch();
    },
    onError: (e, request) => {
      if (review.getSnapshot().context.request === request) {
        review.send({ type: "CANCEL_FAILED" });
      }
      setError(e.message);
    },
  });
  const stopping =
    state.matches({ asking: "stopping" }) ||
    (!task.isPending && !!requestId && stop.variables === requestId && !stop.isError);
  function stopRequest() {
    if (requestId && !stopping) {
      setError("");
      review.send({ type: "CANCEL" });
      stop.mutate(requestId);
    }
  }
  const { refetch: refreshHistory } = prior;
  const detached = !task.isPending && activeRequest?.request;
  const previousRequest = useRef(detached);
  useEffect(() => {
    if (previousRequest.current && !detached) {
      void refreshHistory();
    }
    previousRequest.current = detached;
  }, [detached, refreshHistory]);
  useEffect(() => {
    if (list.current && !readingHistory) {
      list.current.scrollTop = list.current.scrollHeight;
    }
  }, [prior.data, activeChat, inProgress, proposal, error, readingHistory]);
  // Docking, resizing and a growing draft all change the available reading space.
  useEffect(() => {
    const view = list.current;
    if (!view || typeof ResizeObserver === "undefined") {
      return;
    }
    const observer = new ResizeObserver(() => {
      if (!view.clientHeight) {
        return;
      }
      if (!readingHistory) {
        view.scrollTop = view.scrollHeight;
      } else if (view.scrollHeight <= view.clientHeight) {
        setReadingHistory(false);
      }
    });
    observer.observe(view);
    return () => observer.disconnect();
  }, [readingHistory]);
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
    setReadingHistory(false);
    chooseChat(chat);
    composer.current?.focus();
  }
  const skills = useProjectSkills(id);
  const availableSkills = skills.data?.filter((item) => item.approved) ?? [];
  const {
    selected: activeSkill,
    explicit,
    question,
  } = resolveSkill(skills.data ?? [], text.trim());
  const extracting = !reference && localExtraction(project, question, selected, activeSkill, batch);
  const inspecting = !extracting && !explicit && inspectClipIntent(question);
  const web =
    !extracting && !explicit && !activeSkill?.recipe && !inspecting && webIntent(question);
  const webChoice = web && web.name === "choose_web_tool" ? web.prompt : undefined;
  const localOnly = !!extracting || (!!web && !webChoice) || inspecting || !!activeSkill?.recipe;
  const customEdit = !web && videoEditIntent(question);

  const prompt = context(project, question, at, selected, memory, activeSkill, reference?.id);
  const composing = z.object({ composition: z.object({}) }).safeParse(JSON.parse(prompt)).success;
  const animationMode = !web && !composing && !customEdit && animationIntent(question, memory);
  const placement = composing && sequenceIntent(question);
  async function installSequence(base: Project, request: string, replace: boolean) {
    return projectSchema.parse(
      await window.desktop.invoke("addAnimation", { id, project: base, request, replace }),
    );
  }
  const addMedia = useMutation({
    mutationFn: async (input: string | { request: string; replace: boolean }) => {
      if (typeof input !== "string") {
        return installSequence(project, input.request, input.replace);
      }
      const request = input;
      if (proposal?.extraction) {
        return projectSchema.parse(
          await window.desktop.invoke("extractAudio", { id, project, input: proposal.extraction }),
        );
      }
      const asset = assetSchema.parse(
        proposal?.globalAsset
          ? await window.desktop.invoke("importGlobalAsset", {
              id,
              assetId: proposal.globalAsset.id,
            })
          : proposal?.animation
            ? await window.desktop.invoke("addAnimation", { id, request, project })
            : await window.desktop.invoke("addImage", { id, request }),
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
  const unknownSkill = !!id && skills.isSuccess && explicit && !activeSkill;
  const waiting =
    (!!referenceId && !reference) ||
    (unavailable && !localOnly) ||
    (remote && !localOnly && sharing.pending) ||
    unknownSkill ||
    installing ||
    inProgress ||
    status === "restarting" ||
    updatingHistory ||
    (!!id && (agent.isPending || preference.isPending || prior.isPending || skills.isPending));
  function send(confirmed = false) {
    if (!id) {
      save();
      return;
    }
    if (!text.trim() || waiting) {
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
    notify({ type: "SENT" });
    setError("");
    // The previous proposal stays in history as unapplied. Only the new
    // response can become a proposal, always relative to the live project.
    if (previewing) {
      togglePreview();
    }
    const chatId = activeChat ?? uid();
    setReadingHistory(false);
    chooseChat(chatId);
    review.send({ type: "ASK", request });
    setSources(undefined);
    task.mutate({
      request,
      chatId,
      question: text.trim(),
      base: project,
      revision,
      at: requestFrame,
      selected,
      batch,
      referenceId,
      prompt:
        requestFrame === at
          ? prompt
          : context(project, question, requestFrame, selected, memory, activeSkill, reference?.id),
      names:
        remote && shareNames && !localOnly ? project.assets.map((asset) => asset.name) : undefined,
      history: memory,
    });
    sharing.clearOnce();
    changeDraft("");
  }
  return (
    <aside
      className="agent pane relative"
      aria-label="Agent"
      onDragOver={(event) => {
        if (id && !task.isPending && event.dataTransfer.types.includes("asset")) {
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
          setDragging(true);
        }
      }}
      onDragLeave={(event) => {
        const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect();
        if (
          event.clientX <= left ||
          event.clientX >= right ||
          event.clientY <= top ||
          event.clientY >= bottom
        ) {
          setDragging(false);
        }
      }}
      onDrop={(event) => {
        setDragging(false);
        if (!event.dataTransfer.types.includes("asset")) {
          return;
        }
        event.preventDefault();
        const dropped = project.assets.find((a) => a.id === event.dataTransfer.getData("asset"));
        if (id && dropped && !task.isPending) {
          attach(dropped);
        }
      }}
    >
      {dragging && (
        <div className="pointer-events-none absolute inset-2 z-20 grid place-items-center rounded-xl border-2 border-dashed border-(--secondary) bg-(--panel) text-sm font-semibold">
          Drop to reference in chat
        </div>
      )}
      <div className="panel-title row">
        {sidebarTrigger}
        <h2>Agent</h2>
        {id && (
          <small
            role="status"
            className="truncate text-[12px] text-(--dim)"
            title="OpenClaw Gateway"
          >
            {
              {
                restarting: "Restarting…",
                starting: "Starting…",
                ready: "Ready",
                thinking: "Thinking…",
                unavailable: "Unavailable",
              }[inProgress ? "thinking" : status]
            }
          </small>
        )}
        <div className="ml-auto flex items-center">
          {id && (
            <ChatPicker
              history={prior.data}
              active={activeChat}
              disabled={inProgress || installing}
              onSelect={switchChat}
              composer={composer}
            />
          )}
          {layoutMenu}
          <Button label="Agent settings" onClick={openSettings}>
            <Settings />
          </Button>
        </div>
      </div>
      <div
        ref={list}
        className="conversation"
        role="log"
        aria-label="Agent conversation"
        onScroll={(event) => {
          const view = event.currentTarget;
          if (view.clientHeight) {
            setReadingHistory(view.scrollHeight - view.scrollTop - view.clientHeight > 32);
          }
        }}
      >
        {!messages?.length && !inProgress ? (
          <div className="welcome">
            <h3>What would you like to edit?</h3>
            {starters.slice(0, 2).map(({ Icon, label }) => (
              <button
                type="button"
                className="suggest"
                key={label}
                disabled={label.length > remaining}
                onClick={() => insertPrompt(label)}
              >
                <Icon />
                {label}
              </button>
            ))}
          </div>
        ) : (
          messages?.map((m, i) => (
            <div key={m.chatId + (m.completedAt ?? i)} className="message">
              <ChatQuestion text={m.question} />
              <AgentLabel model={m.model} />
              <p>{m.answer}</p>
              {id && m.skillDraft && <SkillDraftReview id={id} draft={m.skillDraft} />}
              {m.review && proposal?.request !== m.review.request && (
                <div className="edit-record">
                  <b>
                    {
                      {
                        applied: "Applied",
                        undone: "Undone",
                        dismissed: "Dismissed",
                        unapplied: "Not applied",
                      }[m.review.outcome]
                    }
                  </b>
                  {m.review.changes.map((change, index) => {
                    const clip = project.clips.find((c) => c.id === change.clipId);
                    const name = project.assets.find((a) => a.id === clip?.asset)?.name;
                    return (
                      <div key={index}>
                        {name && name + " · "}
                        {change.description}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ))
        )}
        {sources && (
          <WebSources
            data={sources}
            disabled={!!text.trim() || inProgress}
            draft={(value) => {
              changeDraft(value);
              composer.current?.focus();
            }}
          />
        )}
        {requestId && (
          <div className="message">
            {task.isPending && <ChatQuestion text={task.variables.question} />}
            <AgentLabel />
            <p role="status">
              {stopping
                ? "Stopping…"
                : job?.phase === "running"
                  ? job.mode === "animation"
                    ? job.scene
                      ? "Rendering scene " + job.scene + " of " + job.count + " offline…"
                      : "Rendering animation locally…"
                    : job.mode === "edge_silence"
                      ? "Analyzing audio…"
                      : "Calculating trim…"
                  : job?.phase === "succeeded"
                    ? "Preparing proposal…"
                    : activeRequest
                      ? activeRequest.label.startsWith("Step ")
                        ? activeRequest.label + "…"
                        : activeRequest.label + " is working…"
                      : status === "starting"
                        ? "Starting OpenClaw…"
                        : "Reviewing timeline…"}
            </p>
          </div>
        )}
        {prior.error && <p>Could not load project conversation.</p>}
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        {proposal && (
          <div className="proposal">
            <h3>
              {proposal.composition
                ? "Sequence preview"
                : proposal.animation?.replaceClip
                  ? "Custom edit"
                  : proposal.animation
                    ? "Animation preview"
                    : proposal.globalAsset
                      ? "Global asset"
                      : proposal.image
                        ? "kind" in proposal.image
                          ? "Media preview"
                          : "Image preview"
                        : "Proposed changes"}
            </h3>
            {proposal.animation && !proposal.animation.replaceClip && (
              <>
                <video
                  className="max-h-52 w-full bg-black"
                  controls
                  playsInline
                  preload="metadata"
                  aria-label="Animation preview"
                  src={`cut://${id}/animation/${proposal.animation.token}.mp4`}
                />
                <p className="break-all">
                  {project.assets.find((item) => item.id === proposal.animation?.source)?.name}
                </p>
                <small>
                  {seconds(proposal.animation.frames)} · {proposal.animation.width} ×{" "}
                  {proposal.animation.height} · {proposal.animation.audio ? "With audio" : "Silent"}{" "}
                  · {proposal.animation.renderer} ·{" "}
                  {proposal.animation.codec === "libx264" ? "CPU encoding" : "VideoToolbox"}
                </small>
                <p>Creates a new MP4. Your still and timeline stay unchanged.</p>
                {selected &&
                  asset?.id === proposal.animation.source &&
                  task.variables?.request === proposal.request && (
                    <button
                      type="button"
                      className="soft"
                      disabled={installing || Boolean(text.trim())}
                      onClick={() => {
                        changeDraft(task.variables?.question ?? "");
                        composer.current?.focus();
                      }}
                    >
                      Revise prompt
                    </button>
                  )}
              </>
            )}
            {proposal.extraction && (
              <AudioReview project={proposal.p} input={proposal.extraction} />
            )}
            {proposal.globalAsset && (
              <>
                {proposal.globalAsset.kind !== "audio" && (
                  <img
                    className="max-h-44 max-w-full"
                    alt="Global asset preview"
                    src={`cut://${id}/global/${proposal.globalAsset.id}.jpg`}
                  />
                )}
                <p className="wrap-anywhere">{proposal.globalAsset.name}</p>
                <small>
                  {proposal.globalAsset.kind} · {seconds(proposal.globalAsset.frames)}
                </small>
              </>
            )}
            {proposal.image && (
              <>
                {"thumbnail" in proposal.image && (
                  <>
                    <img
                      className="max-h-44 max-w-full"
                      alt="Media to add to assets"
                      src={"data:image/jpeg;base64," + proposal.image.thumbnail}
                    />
                    <p>
                      {proposal.image.width} × {proposal.image.height}
                    </p>
                  </>
                )}
                {"kind" in proposal.image && (
                  <p>
                    {proposal.image.kind} · {seconds(proposal.image.frames)}
                  </p>
                )}
              </>
            )}
            {proposal.command && (
              <p className="break-words">
                {proposal.command.action}
                {proposal.command.frame !== undefined && " · frame " + proposal.command.frame}
                {proposal.command.clipId && " · clip " + proposal.command.clipId}
              </p>
            )}
            <div className="text-(--warning)">
              {cardDurationWarning(proposal.p, proposal.next, proposal.edits)}
            </div>
            {proposal.edits.map((e, i) => {
              const c = compile(proposal.p).clips.findIndex((c) => "id" in e && e.id === c.id);
              const clip = proposal.p.clips[c];
              if (e.op === "holdOpening") {
                return (
                  <div key={i} className="trim-detail">
                    <strong className="break-all">
                      {proposal.p.assets.find((a) => a.id === clip?.asset)?.name}
                    </strong>
                    <b>
                      {e.frames
                        ? "Hold frame " + e.frames + " · " + seconds(e.frames)
                        : "Restore original opening"}
                    </b>
                    <small>Picture only. Audio and duration stay unchanged.</small>
                  </div>
                );
              }
              if (e.op === "insert") {
                const source = proposal.p.assets.find((a) => a.id === e.asset);
                return (
                  <div key={i} className="trim-detail">
                    <strong className="break-all">{source?.name}</strong>
                    <b>
                      Insert at {e.position} · {seconds(e.frames)}
                    </b>
                    <small>Existing clips are kept. Voice and music stay in place.</small>
                  </div>
                );
              }
              if (e.op === "card") {
                return (
                  <div key={i} className="trim-detail">
                    <strong className="break-words">{e.text}</strong>
                    <b>
                      Title card at {e.position} · {seconds(e.frames)}
                    </b>
                    <small>Existing video shifts. Voice and music stay in place.</small>
                  </div>
                );
              }
              if (e.op === "trim" && clip) {
                const asset = proposal.p.assets.find((a) => a.id === clip.asset);
                return (
                  <div key={i} className="trim-detail">
                    <strong>{asset?.name ?? "Clip " + (c + 1)}</strong>
                    <b>
                      {seconds(clip.frames)} → {seconds(e.frames)}
                    </b>
                    <small>
                      Keep {time(e.offset)} – {time(e.offset + e.frames)} · {e.frames} frames
                    </small>
                    <small>
                      {e.frames > clip.frames
                        ? "Restore " +
                          seconds(e.frames - clip.frames) +
                          (e.offset < clip.offset ? " at the start" : " at the end")
                        : "Remove " +
                          seconds(e.offset - clip.offset) +
                          " from start · " +
                          seconds(clip.offset + clip.frames - e.offset - e.frames) +
                          " from end"}
                    </small>
                    {!clip.card &&
                      clip.track === "video" &&
                      proposal.p.clips.some((item) => item.track !== "video") && (
                        <small>Following video shifts. Voice and music stay in place.</small>
                      )}
                  </div>
                );
              }
              return (
                <p key={i}>
                  {c >= 0 ? "Clip " + (c + 1) + " · " : ""}
                  {e.op} ·{" "}
                  {Object.entries(e)
                    .filter(([k]) => k !== "op")
                    .map(([k, v]) => (k === "id" && c >= 0 ? "" : k + " " + String(v)))
                    .join(" ")}
                </p>
              );
            })}
            {proposal.revision === revision &&
              proposal.edits.some(
                (e) => e.op === "trim" || e.op === "card" || e.op === "insert",
              ) && (
                <button
                  type="button"
                  className="soft"
                  aria-pressed={previewing}
                  onClick={togglePreview}
                >
                  {previewing
                    ? "Show original"
                    : proposal.edits.some((e) => e.op === "insert")
                      ? "Preview insertion"
                      : proposal.edits.some((e) => e.op === "card")
                        ? "Preview title card"
                        : "Preview trim"}
                </button>
              )}
            {proposal.revision !== revision ? (
              <p>Timeline changed. Ask again to refresh.</p>
            ) : proposal.composition ? (
              <button
                type="button"
                className="primary"
                onClick={() => {
                  pausePlayback();
                  review.send({ type: "COMPARE" });
                }}
              >
                Review sequence
              </button>
            ) : comparisonId ? (
              <button
                type="button"
                className="primary"
                onClick={() => {
                  pausePlayback();
                  review.send({ type: "COMPARE" });
                }}
              >
                {compareTitle}
              </button>
            ) : proposal.command ? (
              <button
                type="button"
                className="primary"
                onClick={() => {
                  if (proposal.command && run(proposal.command, proposal.request)) {
                    review.send({ type: "RESET" });
                  }
                }}
              >
                Run command
              </button>
            ) : proposal.extraction ||
              proposal.image ||
              proposal.animation ||
              proposal.globalAsset ? (
              <button
                className="primary"
                type="button"
                disabled={installing}
                onClick={() => install(proposal.request)}
              >
                {proposal.extraction
                  ? installing
                    ? "Extracting audio…"
                    : "Extract audio"
                  : installing
                    ? "Adding…"
                    : "Add to assets"}
              </button>
            ) : (
              <button
                type="button"
                className="primary"
                onClick={() => {
                  try {
                    if (!edit(proposal.next, proposal.request)) {
                      return;
                    }
                    review.send({ type: "RESET" });
                  } catch (error_) {
                    setError(String(error_));
                  }
                }}
              >
                Apply edits
              </button>
            )}
            <button type="button" disabled={installing} onClick={dismiss}>
              Dismiss
            </button>
          </div>
        )}
      </div>
      {readingHistory && (
        <button type="button" className="latest soft" onClick={() => setReadingHistory(false)}>
          <ArrowDown /> Latest
        </button>
      )}
      {proposal?.composition && comparing && id && (
        <Modal
          title="Review sequence"
          close={() => {
            if (!installing) {
              review.send({ type: "CLOSE" });
            }
          }}
        >
          <CompositionReview
            session={id}
            project={project}
            preview={proposal.composition}
            disabled={proposal.revision !== revision || installing}
            apply={(replace) => install({ request: proposal.request, replace })}
          />
          {proposal.revision !== revision && (
            <p role="alert">Timeline changed. Ask again to refresh.</p>
          )}
          {error && <p role="alert">{error}</p>}
          <button
            type="button"
            className="soft mt-2"
            disabled={installing}
            onClick={() => review.send({ type: "CLOSE" })}
          >
            Keep editing
          </button>
        </Modal>
      )}
      <div className="composer">
        {unknownSkill && <p role="status">Unknown skill. Choose one from Prompts.</p>}
        {activeSkill && (
          <div
            role="status"
            className="mb-2 truncate text-[12px] text-(--secondary)"
            title={activeSkill.description}
          >
            {activeSkill.recipe ? "Local replay" : explicit ? "Using" : "Auto-matched"} /
            {activeSkill.name}
          </div>
        )}
        {saveChoice.isError && (
          <p role="alert">Couldn’t save the model preference on this device.</p>
        )}
        {subscription && unavailable && (
          <button type="button" className="context" onClick={openSettings}>
            ChatGPT unavailable · Reconnect
          </button>
        )}
        {remote && !localOnly && !unavailable && (
          <button
            type="button"
            className="sharing-summary"
            aria-haspopup="dialog"
            aria-label="Sharing & send options"
            title="Sharing & send options"
            onClick={() => notify({ type: "SHARING" })}
          >
            <Cloud />
            <span>
              <strong>{destination}</strong> ·{" "}
              {webChoice
                ? "Message with URL hidden"
                : composing
                  ? memory?.brief?.proposal
                    ? "Message, canvas & full prior brief and proposal"
                    : "Message & canvas"
                  : "Message & timeline"}
              {shareNames && <b className="text-(--warning)"> · Media names included</b>}
              {sharing.error && <b className="text-(--warning)"> · Check sharing settings</b>}
            </span>
            <ChevronRight className="ml-auto" />
          </button>
        )}
        {id && !remote && (missingLocal || models.isError || models.data?.length === 0) && (
          <button type="button" className="context" onClick={() => void models.refetch()}>
            {missingLocal ? "Model unavailable" : "Ollama unavailable"} · Retry
          </button>
        )}
        {id && referenceId && (
          <AssetReference
            id={id}
            asset={reference}
            remove={() => attach()}
            disabled={task.isPending}
          />
        )}
        {web && (
          <p className="mb-2 text-xs text-(--secondary)">
            {webChoice
              ? "OpenShell can read the page, list its media or prepare one file for review. " +
                (remote ? "You’ll review any page excerpt before sharing it." : "")
              : web.name === "web_search"
                ? "OpenShell will send only your search query to " + searchHost + "."
                : web.name === "import_web_asset"
                  ? "OpenShell will download one asset for review."
                  : "OpenShell will read the page without running scripts."}
          </p>
        )}
        {extracting && (
          <p role="status" className="mb-2 text-xs text-(--secondary)">
            Local audio · Review before extracting. No model request.
          </p>
        )}
        {inspecting && (
          <p role="status" className="mb-2 text-xs text-(--secondary)">
            Inspect locally · Samples the selected clip for text and changes in brightness. No model
            request or timeline changes.
          </p>
        )}
        {customEdit && (
          <p role="status" className="mb-2 text-xs text-(--secondary)">
            Custom edit · Up to 10 seconds. Clawcut checks frames locally and sends the model text
            positions, match flags, colors and motion estimates. Images and recognized words stay
            local. OpenShell renders a 720p preview offline.
          </p>
        )}
        {composing && (
          <p role="status" className="mb-2 text-xs text-(--secondary)">
            OpenShell can render up to 60 seconds offline from a blank canvas or Media. Sequences
            using Media require review.{" "}
            {placement === "replace"
              ? "New footage replaces the timeline when ready. You can undo it."
              : placement === "append"
                ? "New footage appends to the timeline. You can undo it."
                : "Review before changing your timeline."}
          </p>
        )}
        {animationMode && (
          <p role="status" className="mb-2 text-xs text-(--secondary)">
            The agent can combine local tools in a Python script on a copy of one image in offline
            OpenShell. Review before adding to Media. Up to 10 seconds.
          </p>
        )}
        <textarea
          ref={composer}
          readOnly={task.isPending}
          aria-label="Ask the agent"
          aria-keyshortcuts={requestId ? "Escape" : "ArrowUp ArrowDown"}
          placeholder={
            reference && reference.kind !== "audio"
              ? "Try “Add this at the start for 2 seconds”"
              : prior.data?.length
                ? "Ask the agent…  ↑ for history"
                : "Ask the agent…"
          }
          value={text}
          maxLength={promptLimit}
          onChange={(e) => changeDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape" && requestId && !e.nativeEvent.isComposing) {
              e.preventDefault();
              stopRequest();
              return;
            }
            if (task.isPending || e.nativeEvent.isComposing) {
              return;
            }
            if (
              (e.key === "ArrowUp" || e.key === "ArrowDown") &&
              !e.ctrlKey &&
              !e.metaKey &&
              !e.altKey &&
              !e.shiftKey &&
              e.currentTarget.selectionStart === e.currentTarget.selectionEnd &&
              recall(e.key === "ArrowUp" ? -1 : 1)
            ) {
              e.preventDefault();
              return;
            }
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
        />
        <div className="composer-tools">
          <button
            type="button"
            className="context"
            aria-label="Timeline context"
            title="Timeline context"
            aria-expanded={remote ? inspect : undefined}
            onClick={() => notify({ type: "INSPECT" })}
          >
            <ListVideo /> <span>Timeline context</span>
          </button>
          <Menu.Root>
            <Menu.Trigger
              className="context"
              aria-label="Prompts"
              title="Prompts"
              disabled={task.isPending}
            >
              <TextQuote /> <span>Prompts</span>
            </Menu.Trigger>
            <Menu.Portal>
              <Menu.Positioner
                className="timeline-menu-position"
                side="top"
                align="end"
                sideOffset={8}
                collisionPadding={8}
              >
                <Menu.Popup
                  className="timeline-menu prompt-menu"
                  aria-label="Agent prompts"
                  finalFocus={composer}
                >
                  {!!availableSkills.length && (
                    <>
                      <div className="prompt-heading">Skills</div>
                      {availableSkills.map((item) => {
                        const draft =
                          "/" + item.name + " " + (explicit ? question : text.trimStart());
                        return (
                          <Menu.Item
                            key={item.name}
                            disabled={draft.length > promptLimit}
                            onClick={() => {
                              changeDraft(draft);
                              composer.current?.focus();
                            }}
                          >
                            <span className="truncate">/{item.name}</span>
                          </Menu.Item>
                        );
                      })}
                      <Menu.Separator />
                    </>
                  )}
                  <Menu.Item
                    onClick={() =>
                      insertPrompt(
                        "Animate this image with a slow zoom in and pan left over five seconds.",
                      )
                    }
                    disabled={remaining < 70 || Boolean(text.trim())}
                  >
                    <ListVideo /> Animate image
                  </Menu.Item>
                  <Menu.Separator />
                  <div className="prompt-heading">Timeline</div>
                  {starters.map(({ Icon, label }) => (
                    <Menu.Item
                      key={label}
                      disabled={label.length > remaining}
                      onClick={() => insertPrompt(label)}
                    >
                      <Icon /> {label}
                    </Menu.Item>
                  ))}
                  <Menu.Item
                    onClick={() => insertPrompt(notesPrompt)}
                    disabled={notesPrompt.length > remaining}
                  >
                    <MessageSquareText /> Address open notes
                  </Menu.Item>
                  <Menu.Separator />
                  <div className="prompt-heading">
                    {asset
                      ? (selected ? "Selected · " : "At playhead · ") + asset.name
                      : "Select a video or audio clip"}
                  </div>
                  {clipPrompts.map(({ Icon, label, prompt }) => (
                    <Menu.Item
                      key={label}
                      disabled={
                        (!canTrim && prompt !== "Edit: " && !inspectClipIntent(prompt)) ||
                        prompt.length > remaining
                      }
                      onClick={() => insertPrompt(prompt)}
                    >
                      <Icon /> {label}
                    </Menu.Item>
                  ))}
                </Menu.Popup>
              </Menu.Positioner>
            </Menu.Portal>
          </Menu.Root>
          {id && (
            <AssetPicker
              assets={projectAssets(project)}
              id={id}
              attach={attach}
              composer={composer}
              disabled={task.isPending}
            />
          )}
        </div>
        <div className="row mt-2">
          <div className="provider">
            <span className={remote ? "remote" : ""} />
            <select
              aria-label="Model provider"
              value={remote ? choice : model}
              onFocus={() => {
                if (id) {
                  void models.refetch();
                  void chatGPTModels.refetch();
                }
              }}
              disabled={task.isPending || (!!id && preference.isPending)}
              onChange={(e) => {
                if (e.target.value === "@models") {
                  openSettings();
                } else {
                  selectModel(e.target.value);
                }
              }}
            >
              {(missingLocal ? (models.data ?? []) : available).map((m) => (
                <option value={m} key={m}>
                  Ollama · {m}
                </option>
              ))}
              {chatGPTModels.data?.map((name) => (
                <option key={"chatgpt/" + name} value={"@chatgpt/" + name}>
                  ChatGPT · {name}
                </option>
              ))}
              {unavailable && (
                <option disabled value={choice}>
                  {subscription ? "ChatGPT" : "Ollama"} · {model} (unavailable)
                </option>
              )}
              <option value="@openai">OpenAI API · gpt-4.1-mini</option>
              {id && <option value="@models">Manage models…</option>}
            </select>
            <ChevronDown />
          </div>
          {requestId ? (
            <Button
              label={stopping ? "Stopping request" : "Stop request"}
              title="Stop request (Esc)"
              className="stop-request"
              disabled={stopping}
              onClick={stopRequest}
            >
              <Square fill="currentColor" aria-hidden="true" />
            </Button>
          ) : (
            !confirming && (
              <Button
                label={
                  id
                    ? remote && !localOnly && !directSend
                      ? "Review request"
                      : "Send request"
                    : "Choose a project folder to ask the agent"
                }
                variant="secondary"
                className="send"
                disabled={!text.trim() || waiting}
                onClick={() => send()}
              >
                <ArrowUp />
              </Button>
            )
          )}
        </div>
        {remote && inspect && !localOnly && (
          <div
            ref={sharedText}
            tabIndex={0}
            role="region"
            aria-label="Text shared with the provider"
            className="my-2 max-h-[min(160px,32cqh)] overflow-auto rounded bg-(--field) p-2 text-[12px] select-text"
          >
            {webChoice && (
              <>
                <h3>Web tool selection</h3>
                <pre className="whitespace-pre-wrap [overflow-wrap:anywhere]">
                  {JSON.stringify(JSON.parse(webChoice), null, 2)}
                </pre>
                <h3>Editor context if no web tool is needed</h3>
              </>
            )}
            {selected && clip && (
              <div className="my-1 truncate text-[11px] text-(--secondary)">
                Selected locally · {asset?.name ?? clip.card} · {clip.track}
              </div>
            )}
            <pre className="whitespace-pre-wrap [overflow-wrap:anywhere]">
              {JSON.stringify(JSON.parse(prompt), null, 2)}
            </pre>
          </div>
        )}
        {confirming && (
          <div className="mt-2 border-t border-(--line) pt-2 text-[12px]">
            <div role="status" className="mb-2 [overflow-wrap:anywhere]">
              Send to {destination} · {model}?
            </div>
            <div className="flex justify-end gap-2">
              <button
                ref={cancelReview}
                type="button"
                className="soft"
                onClick={() => {
                  notify({ type: "EDIT" });
                  composer.current?.focus();
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                className="primary"
                disabled={waiting}
                onClick={() => send(true)}
              >
                Send once
              </button>
            </div>
          </div>
        )}
      </div>
      {id && comparisonId && proposal && comparing && proposal.revision === revision && (
        <Modal
          title={compareTitle}
          close={() => {
            if (!installing) {
              review.send({ type: "CLOSE" });
            }
          }}
        >
          <OpeningComparison
            session={id}
            project={proposal.p}
            clipId={comparisonId}
            frames={opening?.frames}
            edits={proposal.edits}
            request={proposal.animation?.replaceClip ? proposal.request : undefined}
            onReady={onFrames}
          />
          {addMedia.isError && <p role="alert">This render is unavailable. Try the edit again.</p>}
          <div className="mt-5 flex justify-end gap-2">
            <button
              type="button"
              className="soft"
              disabled={installing}
              onClick={() => {
                review.send({ type: "CLOSE" });
                if (
                  proposal.animation?.replaceClip &&
                  !text &&
                  task.variables?.request === proposal.request
                ) {
                  const original = task.variables.question;
                  changeDraft(/^edit:/i.test(original) ? original : "Edit: " + original);
                }
                composer.current?.focus();
              }}
            >
              Keep editing
            </button>
            <button
              type="button"
              className="primary"
              disabled={installing || (!!proposal.animation?.replaceClip && !comparisonReady)}
              onClick={() => {
                if (proposal.animation?.replaceClip) {
                  install(proposal.request);
                  return;
                }
                if (edit(proposal.next, proposal.request)) {
                  review.send({ type: "RESET" });
                }
              }}
            >
              Apply change
            </button>
          </div>
        </Modal>
      )}
      {sharingOpen && remote && !localOnly && !unavailable && (
        <Modal title="Sharing & send options" close={() => notify({ type: "CLOSE" })}>
          <div className="sharing-details">
            <h3>
              {destination} · {model}
            </h3>
            <p>
              {webChoice ? (
                <>
                  To choose a web tool, the model receives your message with the URL hidden. If no
                  tool is needed, it may also receive the editor context shown in Timeline context.
                </>
              ) : composing ? (
                <>
                  The model receives your message, canvas settings
                  {memory?.brief?.proposal && " and the full prior brief and proposal"}.
                </>
              ) : (
                <>
                  The model receives your message, clip timings, settings and notes
                  {memory && ", recent chat and edit outcomes"}
                  {activeSkill && ", skill instructions"}
                  {reference && ", and asset metadata"}.
                </>
              )}
            </p>
            <h3>What tools can share</h3>
            <p>
              Up to eight steps can share Media IDs, types, timing, dimensions, audio flags, matches
              to your words, numeric frame checks and tool results. Mentioning Global assets allows
              the same metadata for that library.
            </p>
            <p>Footage, recognized text, file paths and Global asset names stay local.</p>
            <div className="border-t border-(--line) pt-3">
              <label className="my-1.5 flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={directSend}
                  disabled={task.isPending}
                  onChange={(e) => {
                    notify({ type: "EDIT" });
                    setDirectSend(e.target.checked);
                    try {
                      localStorage.setItem(directSendKey, String(e.target.checked));
                    } catch {
                      setError(
                        "Couldn’t save this preference. It applies until you close the project.",
                      );
                    }
                  }}
                />
                Send without asking
              </label>

              <div className="ml-6 mb-3 text-[12px] text-(--dim)">
                Applies across projects and remote providers on this device.
              </div>
              <label className="flex flex-wrap items-center justify-between gap-2">
                Share Media names
                <select
                  className="border border-(--border)"
                  value={sharing.scope}
                  disabled={task.isPending || sharing.pending || !id}
                  onChange={(e) => {
                    notify({ type: "EDIT" });
                    sharing.change(e.target.value);
                  }}
                >
                  <option value="off">Off</option>
                  <option value="once">This request only</option>
                  <option value="project">Always for this project</option>
                </select>
              </label>
              <div className="mt-2 text-[12px] text-(--dim)">
                This covers all project assets. “Always” includes future additions and applies to
                both remote providers on this device.
              </div>
              {sharing.error && (
                <div role="alert">
                  Couldn’t confirm the saved preference. Check it again before reopening this
                  project.
                  <button
                    type="button"
                    className="soft"
                    disabled={sharing.pending}
                    onClick={sharing.retry}
                  >
                    Retry
                  </button>
                </div>
              )}
              {shareNames && (
                <div
                  className="mt-2 max-h-24 overflow-auto rounded bg-(--field) p-2 wrap-anywhere select-text"
                  tabIndex={0}
                  role="region"
                  aria-label="Media names to share"
                >
                  {project.assets.map((asset) => asset.name).join(", ")}
                </div>
              )}
            </div>
            <div className="mt-5 flex justify-end">
              <button type="button" className="primary" onClick={() => notify({ type: "CLOSE" })}>
                Done
              </button>
            </div>
          </div>
        </Modal>
      )}
      {!remote && inspect && (
        <Modal title="Timeline context" close={() => notify({ type: "INSPECT" })}>
          {webChoice && (
            <>
              <h3>Web tool selection</h3>
              <pre>{JSON.stringify(JSON.parse(webChoice), null, 2)}</pre>
              <h3>Editor context if no web tool is needed</h3>
            </>
          )}
          {selected && clip && (
            <p>
              Selected clip · {asset?.name ?? clip.card} · {clip.track} · {clip.id}
            </p>
          )}
          <p>
            {inspecting
              ? "This inspection stays on this device."
              : activeSkill
                ? "OpenClaw sends the text below, including skill instructions, to Ollama."
                : "Clawcut handles simple duration trims and asset placements locally. For other requests, OpenClaw sends the text below to Ollama."}{" "}
            Clawcut saves the last 100 exchanges in this project.
          </p>
          {memory && !composing ? (
            <>
              <h3>Previous actions</h3>
              <p>For reference only. Each new proposal starts from the current timeline.</p>
              <pre>{JSON.stringify(memory.previousActions, null, 2)}</pre>
              <h3>Recent discussion</h3>
              <p>Up to three turns from this chat. Edit requests appear above as outcomes only.</p>
              <pre>{JSON.stringify(memory.conversation, null, 2)}</pre>
            </>
          ) : (
            !composing && <p>This chat has no previous messages.</p>
          )}
          {customEdit && (
            <p>
              When you send, local inspection adds estimated text boxes, match flags, colors and
              motion to this request.
            </p>
          )}
          <h3>{composing ? "Video brief" : "Current request and timeline"}</h3>
          <pre>
            {JSON.stringify(
              JSON.parse(prompt),
              (key, value: unknown) =>
                key === "previousActions" || key === "conversation" ? undefined : value,
              2,
            )}
          </pre>
        </Modal>
      )}
    </aside>
  );
}
