import { fileOperations, isFileAction } from "./project-files";
import { useTranscript } from "./Transcript";
import { useState, useCallback, useMemo, useRef } from "react";
import { createStore, useStore } from "zustand";
import { z } from "zod";
import {
  projectSchema,
  cardDurationWarning,
  compile,
  noteFrame,
  reviewScope,
  releaseUnusedSources,
  removeClips,
  split,
} from "./model";
import type { CutControls, TranscriptRequest, TranscriptCorrection } from "./editor-tools";
import type { InputFrom } from "xstate";
import type { textCorrection } from "./transcript-edit";
import type { Passage, SpeechReview, Word } from "./transcript-edit";
import { canReviewSpeech, deleteDialogue } from "./transcript-edit";
import type { LimitFormGuard } from "./ProjectRenderLimits";
import type { Project, EditorAction, PauseReview } from "./model";
import { useSidebar } from "./components/ui/sidebar";
import type { NoteSelection } from "./Library";
import { useMcpSetup } from "./EditorMcp";
import { useModelPreference } from "./AgentModels";
import { useAudioCommands } from "./useAudioCommands";
import { sample } from "./sample";
import { createProjectStore } from "./project-store";
import { useAssetCommands } from "./useAssetCommands";
import { useProjectCommands } from "./useProjectCommands";
import { useProjectHistory } from "./useProjectHistory";
import { useProjectFiles } from "./useProjectFiles";
import { useMachine } from "@xstate/react";
import { skipToken, useQuery } from "@tanstack/react-query";
import { timelineCuts } from "./timeline-cuts";
import { useVideoExport } from "./video-export";
import { dialogEvent, editorDialog } from "./editor-dialog";
import type { PauseSource } from "./editor-dialog";
import { noteNotice } from "./note-notice";
import { useSamplePlayback } from "./usePlaybackEngine";
import { playback } from "./playback";
import { useMediaJobEvents } from "./useDesktopEvents";
import { agentReview } from "./agent-review";

const errorDetails = z.object({
  message: z.string(),
  issues: z.array(z.object({ message: z.string() })).optional(),
});

export function displayError(error: unknown) {
  const details = errorDetails.safeParse(error).data;
  return details?.issues?.[0]?.message ?? details?.message ?? String(error);
}

function useEditorPlayback(p: Project, id: string | undefined, revision: string) {
  const [clock] = useState(() => createStore(() => 132));
  const setAt = clock.setState;
  const [muted, mute] = useState(false);
  const [player, transport] = useMachine(playback);
  const mode = player.value.transport;
  const { scrubAudio } = player.context;
  const scrubNotice =
    player.matches({ feedback: "visible" }) && (scrubAudio ? "Scrub audio on" : "Scrub audio off");
  const playing = mode === "playing";
  const scrubbing = mode === "scrubbingPaused" || mode === "scrubbingPlaying";
  const hearScrub = scrubbing && scrubAudio && !muted;
  // During playback and scrubbing only the preview and time displays follow each desktop frame.
  const at =
    useStore(clock, (frame) => (id && mode !== "paused" ? undefined : frame)) ?? clock.getState();
  const [reviewState, sendReview, review] = useMachine(agentReview);
  const { proposal, job, request: agentRequest, returnFrame } = reviewState.context;
  const pending = proposal?.revision === revision ? proposal : undefined;
  const reviewing = !!pending && reviewState.matches({ review: "preview" });
  const shown = reviewing ? pending.next : p;
  // The Agent always works from the saved or edited project, even during a proposal preview.
  const projectPlan = useMemo(() => compile(p), [p]);
  const plan = useMemo(() => (shown === p ? projectPlan : compile(shown)), [shown, p, projectPlan]);
  const duration = plan.duration;
  function togglePreview() {
    if (!pending) {
      return;
    }
    stop();
    const previous = clock.getState();
    const target = pending.edits.find(
      (edit) => edit.op === "trim" || edit.op === "card" || edit.op === "insert",
    );
    const next = reviewing ? projectPlan : compile(pending.next);
    const item =
      target?.op === "card"
        ? next.clips.find((c) => c.card && !p.clips.some((old) => old.id === c.id))
        : next.clips.find((c) => c.id === target?.id);
    const frame = reviewing ? (returnFrame ?? 0) : (item?.start ?? 0);
    setAt(Math.max(0, Math.min(frame, next.duration - 1)));
    sendReview(reviewing ? { type: "ORIGINAL" } : { type: "PREVIEW", frame: previous });
  }
  useMediaJobEvents(id, review);
  const stop = useCallback(() => {
    transport({ type: "STOP" });
  }, [transport]);
  function movePlayhead(frame: number) {
    setAt(Math.min(Math.max(0, duration - 1), Math.max(0, Math.floor(frame))));
  }
  function seek(frame: number) {
    stop();
    movePlayhead(frame);
  }
  function stepBy(frames: number) {
    const target = clock.getState() + frames;
    seek(target);
    return frames > 0 ? target < duration - 1 : target > 0;
  }
  function scrub(phase: "start" | "move" | "end", frame: number) {
    if (phase === "start") {
      transport({ type: "SCRUB" });
    } else if (!scrubbing) {
      // Another command interrupted the drag.
      return;
    }
    movePlayhead(frame);
    if (phase === "end") {
      transport({ type: clock.getState() >= duration - 1 ? "STOP" : "RELEASE" });
    }
  }
  function play() {
    if (playing) {
      stop();
      return;
    }
    if (!duration || mode !== "paused") {
      return;
    }
    if (clock.getState() >= duration - 1) {
      setAt(0);
    }
    transport({ type: "PLAY" });
  }
  useSamplePlayback(clock, playing && !id, duration, stop);
  return {
    clock,
    setAt,
    transport,
    muted,
    mute,
    scrubAudio,
    scrubNotice,
    playing,
    scrubbing,
    hearScrub,
    at,
    review,
    sendReview,
    proposal,
    job,
    agentRequest,
    pending,
    reviewing,
    shown,
    projectPlan,
    plan,
    duration,
    togglePreview,
    seek,
    scrub,
    stop,
    stepBy,
    play,
  };
}

export function useEditorWorkspace() {
  const desktop = window.desktop;
  const [projectStore] = useState(() => createProjectStore(sample()));
  const p = useStore(projectStore, (state) => state.project);
  const revision = useStore(projectStore, (state) => state.revision);
  const [id, setId] = useState<string>();
  const mcp = useMcpSetup();
  const cutControls = useRef<CutControls | null>(null);
  const limitGuard = useRef<LimitFormGuard>(null);
  const modelPreference = useModelPreference(id);
  const composer = useRef<HTMLTextAreaElement>(null);
  const [selected, setSelected] = useState<string | undefined>("c0");
  const [selection, setSelection] = useState<Array<string>>([]);
  const batch = selection.filter((id) => p.clips.some((c) => c.id === id));
  function select(id?: string, ids: Array<string> = []) {
    setSelected(id);
    setSelection(ids);
  }
  const [activeNote, setActiveNote] = useState<NoteSelection>();
  const [notice, sendNotice] = useMachine(noteNotice);
  const [error, fail] = useState("");
  const reportError = useCallback((error: unknown) => fail(displayError(error)), []);
  const [compare, setCompare] = useState(0);
  const video = useVideoExport(id, p, fail, setCompare);
  const { exporting, configuring, sendExport } = video;
  const isCurrent = () => projectStore.getState().revision === revision;
  const files = useProjectFiles({
    id,
    project: p,
    exporting,
    isCurrent,
    open: reset,
    edit: (next) => edit(next, true),
    onSaved: () => show(""),
    fail: reportError,
  });
  const { resetSave, save, pendingSave, busy, streams, operations, runFileCommand } = files;
  const [dialogs, sendDialog, dialogActor] = useMachine(editorDialog);
  const openDialog = dialogs.context.dialog;
  const assetId = openDialog?.type === "ASSET" ? openDialog.id : undefined;
  const modal = streams ? "audioStreams" : configuring ? "export" : (openDialog?.name ?? "");
  function show(name: string, target?: string, source?: PauseSource) {
    if (
      name !== "projectSettings" &&
      name !== "renderLimits" &&
      limitGuard.current &&
      !limitGuard.current.canLeave()
    ) {
      return;
    }
    if (name === "export") {
      sendDialog({ type: "CLOSE" });
      sendExport({ type: "CONFIGURE" });
      return;
    }
    const event = name ? dialogEvent(name, target, source) : ({ type: "CLOSE" } as const);
    if (event) {
      sendExport({ type: "CLOSE" });
      sendDialog(event);
    }
  }
  const library = useSidebar(272);
  const preview = useEditorPlayback(p, id, revision);
  const cuts = useMemo(
    () => timelineCuts(preview.shown, preview.plan),
    [preview.shown, preview.plan],
  );
  const lastScan = useQuery<PauseReview>({
    queryKey: ["lastPauseScan", revision],
    queryFn: skipToken,
    gcTime: 0,
  });
  const {
    clock,
    setAt,
    reviewing,
    pending,
    sendReview,
    play,
    playing,
    seek,
    stop,
    transport,
    duration,
  } = preview;
  const history = useProjectHistory(projectStore, id, fail);
  const { restore } = history;
  const picked = p.clips.find((c) => c.id === selected);
  const [generation, refresh] = useState(0);
  const assets = useAssetCommands({
    id,
    assetId,
    project: p,
    revision,
    current: projectStore.getState,
    operations,
    pendingSave,
    save,
    reviewing,
    stop,
    close: () => show(""),
    command,
    edit,
    editTimeline,
    select,
    openLibrary: () => library.setOpen(true),
    fail: reportError,
  });
  const audio = useAudioCommands({
    operations,
    id,
    project: p,
    revision,
    isCurrent,
    reviewing,
    stop,
    show,
    edit,
    clearBatch: () => setSelection([]),
    fail: reportError,
  });
  function openNote(id: string) {
    const note = p.notes.find((n) => n.id === id);
    if (!note) {
      return;
    }
    seek(noteFrame(p, note));
    assets.showNotes();
    setActiveNote({ id, editing: true });
    fail("");
  }
  function applyProject(next: Project) {
    setAt(Math.max(0, Math.min(clock.getState(), compile(next).duration - 1)));
    if (activeNote && !next.notes.some((n) => n.id === activeNote.id)) {
      setActiveNote(undefined);
    }
  }
  function edit(next: Project, fromImport = false) {
    try {
      if (reviewing && next !== pending?.next) {
        fail("Show the original or apply the proposed edit before editing.");
        return false;
      }
      if (busy && !fromImport) {
        return false;
      }
      next = releaseUnusedSources(next);
      projectSchema.parse(next);
      stop();
      audio.dismiss();
      projectStore.getState().edit(next);
      applyProject(next);
      if (!next.clips.some((c) => c.id === selected)) {
        select(undefined);
      }
      if (modal !== "timelineCuts") {
        show("");
      }
      fail("");
      return true;
    } catch (error_) {
      fail(displayError(error_));
      return false;
    }
  }
  function reset(project: Project, key: string) {
    sendReview({ type: "RESET" });
    audio.dismiss();
    setCompare(0);
    stop();
    resetSave(project, key);
    projectStore.getState().reset(project);
    setId(key);
    select(undefined);
    setAt(0);
    setActiveNote(undefined);
    assets.resetLibrary();
    show("");

    refresh((g) => g + 1);
    sendExport({ type: "RESET" });
  }
  function runCommand({ action, frame, clipId }: EditorAction) {
    if (action === "seek" && frame !== undefined) {
      seek(frame);
    } else if (action === "select") {
      select(clipId);
    } else if (action === "pause") {
      stop();
    } else if (action === "play") {
      if (!playing) {
        play();
      }
    } else {
      command(action);
    }
  }
  const folders = useProjectCommands({
    id,
    operations,
    runFileCommand,
    stop,
    show,
    fail: reportError,
  });
  const { openProjectWindow, handleFileCommand } = folders;
  function command(action: string, target?: string, source?: PauseSource) {
    if (modal === "reviewCuts" || modal === "timelineCuts" || modal === "reviewTranscript") {
      return;
    }
    if (action === "timelineCuts" && (!id || !cuts.length || preview.agentRequest || exporting)) {
      return;
    }
    if (action === "scrubAudio") {
      transport({ type: "TOGGLE_AUDIO" });
      return;
    }
    fail("");
    try {
      if (!operations.getSnapshot().matches("idle")) {
        return;
      }
      if (openProjectWindow(action)) {
        return;
      }
      if (action === "play") {
        play();
        return;
      }
      if (action === "back" || action === "forward") {
        seek(clock.getState() + (action === "back" ? -1 : 1));
        return;
      }
      if (action === "home" || action === "end") {
        seek(action === "home" ? 0 : duration);
        return;
      }
      if (reviewing && !["shortcuts", "history"].includes(action)) {
        fail("Show the original or apply the proposed edit first.");
        return;
      }
      if (limitGuard.current && isFileAction(action) && fileOperations[action] === "OPEN") {
        if (!limitGuard.current.canLeave()) {
          return;
        }
        sendDialog({ type: "CLOSE" });
      }
      stop();
      if (handleFileCommand(action, picked)) {
        return;
      }
      if (action === "unlink" && picked) {
        audio.unlink(picked.id);
        return;
      }
      if (action === "undo" || action === "redo") {
        audio.dismiss();
        const target = restore(action);
        if (target) {
          applyProject(target);
          show("");
        }
        return;
      }
      if (action === "split" || action === "delete" || action === "clip") {
        if (!picked) {
          return;
        }
        if (action === "split") {
          edit(split(p, picked.id, clock.getState()));
          return;
        }
        if (action === "delete") {
          edit(removeClips(p, new Set([picked.id])));
          return;
        }
      }
      if (action === "transcript" && !speech.available) {
        show("importTranscript");
        return;
      }
      if (action === "notes") {
        assets.showNotes();
        return;
      }
      if (action === "editTranscript") {
        show("");
        assets.showTranscript();
        return;
      }
      if (action === "export" && !id) {
        show(desktop ? "folder" : "desktop");
        return;
      }
      if (action === "export") {
        if (!exporting && duration && !reviewing) {
          stop();
          show("export");
        }
        return;
      }
      show(action, target, source);
    } catch (error_) {
      fail(displayError(error_));
    }
  }
  function editTimeline(next: Project) {
    const warning = cardDurationWarning(p, next);
    return (!warning || confirm(warning + "\n\nChange duration?")) && edit(next);
  }
  const speech = useTranscript(
    id,
    revision,
    p,
    preview.playing ||
      preview.scrubbing ||
      !!files.busy ||
      exporting ||
      modal === "reviewCuts" ||
      modal === "timelineCuts" ||
      modal === "reviewTranscript" ||
      modal === "correctTranscript",
  );
  function speechCurrent() {
    const agent = preview.review.getSnapshot();
    return {
      revision: projectStore.getState().revision,
      status: speech.current(),
      blocked:
        !operations.getSnapshot().matches("idle") ||
        video.actor.getSnapshot().hasTag("busy") ||
        !!agent.context.request ||
        agent.matches({ review: "preview" }),
    };
  }
  function removeTranscript(
    words: Array<Word>,
    selection: Passage,
    expected: { revision: string; version: number },
  ) {
    const result = deleteDialogue(
      {
        project: p,
        review: { ...expected, origin: "editor", request: {}, selection },
        read: () => {
          const current = speechCurrent();
          return {
            ...current,
            blocked:
              current.blocked ||
              !id ||
              !dialogActor.getSnapshot().matches("closed") ||
              video.actor.getSnapshot().matches("configuring"),
          };
        },
        commit: (next, frame) => {
          if (!edit(next)) {
            return false;
          }
          setAt(frame);
          return true;
        },
        cancel: () => {},
      },
      words,
    );
    if (!result.applied) {
      fail(result.error);
    }
    return result.applied;
  }
  function speechTarget(
    origin: SpeechReview["origin"],
    request: TranscriptRequest,
    selection?: Passage,
  ) {
    const status = speech.current();
    if (
      !id ||
      !isCurrent() ||
      busy ||
      modal ||
      exporting ||
      preview.agentRequest ||
      reviewing ||
      status?.revision !== revision ||
      status.version !== speech.status?.version ||
      !canReviewSpeech(origin, status)
    ) {
      return;
    }
    const scope = reviewScope(selected, batch);
    const targets = request.clipId
      ? [request.clipId]
      : selection || request.scope === "timeline"
        ? undefined
        : scope.kind === "selection"
          ? scope.clipIds
          : undefined;
    if (
      (!targets && request.scope === "selection") ||
      targets?.some((key) => !p.clips.some((c) => c.id === key))
    ) {
      return;
    }
    return { origin, targets, revision, version: status.version };
  }
  function reviewTranscript(
    origin: SpeechReview["origin"],
    request: TranscriptRequest,
    selection?: Passage,
    within?: Passage,
  ) {
    const target = speechTarget(origin, request, selection ?? within);
    if (!target) {
      return false;
    }
    stop();
    sendDialog({
      type: "DIALOGUE",
      name: "reviewTranscript",
      review: { ...target, request, selection, within },
    });
    return true;
  }
  function correctTranscript(
    origin: "agent" | "mcp",
    request: TranscriptCorrection,
    direct = false,
    complete?: InputFrom<typeof textCorrection>["complete"],
  ) {
    const target = speechTarget(origin, request);
    if (!target) {
      return false;
    }
    stop();
    sendDialog({
      type: "CORRECTION",
      name: "correctTranscript",
      direct,
      review: { ...target, request },
      complete: (status, count, error) => {
        show("");
        if (error) {
          fail(error);
        }
        if (status === "unchanged") {
          fail("No matching transcript words need correction.");
        }
        complete?.(status, count, error);
      },
    });
    return true;
  }
  return {
    correctTranscript,
    correction: openDialog?.type === "CORRECTION" ? openDialog : undefined,
    removeTranscript,
    speechCurrent,
    reviewTranscript,
    speechReview: openDialog?.type === "DIALOGUE" ? openDialog.review : undefined,
    speech,
    desktop,
    p,
    id,
    revision,
    projectStore,
    history,
    mcp,
    modelPreference,
    composer,
    selected,
    select,
    batch,
    picked,
    activeNote,
    setActiveNote,
    notice,
    sendNotice,
    error,
    fail,
    compare,
    setCompare,
    video,
    files,
    modal,
    cuts,
    lastScan: lastScan.data,
    pauseSuggestions: pending?.cuts ?? lastScan.data,
    cutControls,
    limitGuard,
    pauseSource: openDialog?.type === "CUTS" ? openDialog.source : undefined,
    show,
    library,
    preview,
    generation,
    assets,
    audio,
    openNote,
    edit,
    editTimeline,
    runCommand,
    command,
    folders,
  };
}

export type Workspace = ReturnType<typeof useEditorWorkspace>;
