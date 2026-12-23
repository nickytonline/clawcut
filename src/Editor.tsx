import {
  lazy,
  Suspense,
  useState,
  useEffect,
  useEffectEvent,
  useCallback,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import type { ReactNode } from "react";
import { useQuery, useMutation, useQueryClient, useIsMutating } from "@tanstack/react-query";
import { createStore, useStore } from "zustand";
import { AppearanceSetting } from "./AppearanceSetting";
import { CardFields, CardFace, readCard, styleFields } from "./CardFields";
import { Timecode, TimelinePreview, clipOpacity } from "./TimelinePreview";
import { z } from "zod";
import {
  FolderOpen,
  ChevronDown,
  Undo2,
  Redo2,
  Download,
  Keyboard,
  History,
  Check,
  Play,
  Pause,
  SkipBack,
  SkipForward,
  StepBack,
  StepForward,
  Expand,
  Volume2,
  VolumeX,
  Film,
  Upload,
  Save,
  ArrowLeft,
  ArrowRight,
  FilePlus,
  FileText,
  Logs,
  ShieldCheck,
  Monitor,
  Minimize,
  Settings,
} from "lucide-react";
import {
  mediaJob,
  linkedPair,
  updateClip,
  unlink,
  projectSchema,
  logLevel,
  exportResolution,
  captionSources,
  defaultExportResolution,
  assetSchema,
  reportSchema,
  addClip,
  cardAsset,
  matchingCard,
  saveCard,
  cardDurationWarning,
  cardStyle,
  compile,
  fps,
  noteFrame,
  libraryAssets,
  moveToGlobal,
  releaseUnusedSources,
  removeAssets,
  renameAsset,
  removeClips,
  reorder,
  split,
  time,
  uid,
} from "./model";
import type {
  Project,
  Clip,
  Asset,
  CardAsset,
  LibraryAsset,
  EditorAction,
  ExportOptions,
} from "./model";
import { ExportForm } from "./ExportForm";
import { Button, Modal, Divider, SeekButton, playback, isElement } from "./ui";
import { Sidebar, SidebarTrigger, useSidebar } from "./components/ui/sidebar";
import { HistoryView } from "./HistoryView";
import { Library, RenameAssetForm } from "./Library";
import type { NoteSelection } from "./Library";
import { Agent } from "./Agent";
import { AgentLayoutMenu, useAgentLayout } from "./AgentLayout";
import { EditorMcp } from "./EditorMcp";
import { useModelPreference } from "./AgentModels";
import { planAudio } from "./audio";
import { Timeline } from "./Timeline";
import { sample, screens } from "./sample";
import { createProjectStore } from "./project-store";
import { useProjectSave } from "./useProjectSave";
import { useMachine } from "@xstate/react";
import { projectOperation, operationLabels } from "./project-operation";
import { agentReview } from "./agent-review";
import { ScrubAudio } from "./ScrubAudio";

const scrubAudioKey = "clawcut.scrubAudio";
function initialScrubAudio() {
  try {
    return localStorage.getItem(scrubAudioKey) !== "false";
  } catch {
    return true;
  }
}

const ProjectSettings = lazy(() => import("./ProjectSettings"));
const loggingSettings = z.object({ level: logLevel, overridden: z.boolean() });

function LogLevelSetting({ initial }: { initial: z.infer<typeof loggingSettings> }) {
  const save = useMutation({
    mutationFn: async (level: string) =>
      loggingSettings.parse(await window.desktop.invoke("setLogLevel", { level })),
  });
  const current = save.data ?? initial;
  return (
    <section className="mt-5 border-t border-(--line) pt-4">
      <label className="row font-semibold">
        Log level
        <select
          aria-describedby="log-level-description"
          value={current.level}
          disabled={current.overridden || save.isPending}
          onChange={(event) => save.mutate(event.target.value)}
        >
          {logLevel.options.map((level) => (
            <option key={level} value={level}>
              {level === "info" ? "Info (default)" : level[0].toUpperCase() + level.slice(1)}
            </option>
          ))}
        </select>
      </label>
      <p id="log-level-description" className="mt-2 text-(--secondary)">
        {current.overridden
          ? "CLAWCUT_LOG_LEVEL sets the level for this session."
          : "Applies to new Clawcut events across all projects. Debug and Trace include ChatGPT sign-in diagnostics."}
      </p>
      {save.isError && <p role="alert">Couldn’t save the log level. Try again.</p>}
    </section>
  );
}

const keys: Record<string, string> = {
  s: "split",
  n: "note",
  m: "beat",
  Enter: "clip",
  Backspace: "delete",
  Delete: "delete",
  ArrowLeft: "back",
  ArrowRight: "forward",
  " ": "play",
  Home: "home",
  End: "end",
  "?": "shortcuts",
};
const errorDetails = z.object({
  message: z.string(),
  issues: z.array(z.object({ message: z.string() })).optional(),
});
function displayError(error: unknown) {
  const details = errorDetails.safeParse(error).data;
  return details?.issues?.[0]?.message ?? details?.message ?? String(error);
}
export function Editor() {
  const desktop = window.desktop;
  const [projectStore] = useState(() => createProjectStore(sample()));
  const p = useStore(projectStore, (state) => state.project);
  const revision = useStore(projectStore, (state) => state.revision);
  const canUndo = useStore(projectStore, (state) => state.past.length > 0);
  const canRedo = useStore(projectStore, (state) => state.future.length > 0);
  const [id, setId] = useState<string>();
  const modelPreference = useModelPreference(id);
  const composer = useRef<HTMLTextAreaElement>(null);
  const [clock] = useState(() => createStore(() => 132));
  const setAt = clock.setState;
  const [selected, setSelected] = useState<string | undefined>("c0");
  const [selection, setSelection] = useState<Array<string>>([]);
  const batch = selection.filter((id) => p.clips.some((c) => c.id === id));
  function select(id?: string, ids: Array<string> = []) {
    setSelected(id);
    setSelection(ids);
  }
  const [operation, transition, operations] = useMachine(projectOperation);
  const busy = operationLabels[operation.value];
  const streams = operation.matches("choosingStream") ? operation.context.streams : undefined;
  const [audioNotice, setAudioNotice] = useState("");
  const [activeNote, setActiveNote] = useState<NoteSelection>();
  const [revealCard, setRevealCard] = useState<string>();
  const [assetId, setAssetId] = useState<string>();
  const [showReopenNotice, setShowReopenNotice] = useState(false);
  const [reopenNoticeDismissed, setReopenNoticeDismissed] = useState(false);
  const [dialogName, show] = useState("");
  const modal = streams ? "audioStreams" : dialogName;
  const [error, fail] = useState("");
  const [tab, changeTab] = useState("Media");
  const [projectsDirectory, setProjectsDirectory] = useState("Documents/Clawcut");
  const [globalFolder, setGlobalFolder] = useState("");
  const [logging, setLogging] = useState<z.infer<typeof loggingSettings>>();
  const library = useSidebar(272);
  const { agent, layout, change, max } = useAgentLayout(library.open ? library.width : 0);
  const agentLeft = layout === "left";
  const [bottom, B] = useState(298);
  const [full, expand] = useState(false),
    [muted, mute] = useState(false);
  const [scrubAudio, setScrubAudio] = useState(initialScrubAudio);
  const [scrubNotice, setScrubNotice] = useState("");
  function changeScrubAudio(enabled: boolean) {
    setScrubAudio(enabled);
    try {
      localStorage.setItem(scrubAudioKey, String(enabled));
    } catch {
      // Keep the preference for this window if device storage is unavailable.
    }
  }
  useEffect(() => {
    if (scrubNotice) {
      const timer = setTimeout(() => setScrubNotice(""), 1600);
      return () => clearTimeout(timer);
    }
  }, [scrubNotice]);
  const [actor] = useState(playback);
  const mode = useSyncExternalStore(
    (fn) => {
      const sub = actor.subscribe(fn);
      return () => sub.unsubscribe();
    },
    () => actor.getSnapshot().value,
  );
  const playing = mode === "playing";
  const scrubbing = mode === "scrubbingPaused" || mode === "scrubbingPlaying";
  const hearScrub = scrubbing && scrubAudio && !muted;
  // During playback and scrubbing only the preview and time displays follow each desktop frame.
  const at =
    useStore(clock, (frame) => (id && mode !== "paused" ? undefined : frame)) ?? clock.getState();
  const bootstrapped = useRef(false);
  const [compare, setCompare] = useState(0);
  const [reviewState, sendReview, review] = useMachine(agentReview);
  // Undo and redo restore the original objects. Associate the resulting
  // snapshot with its review without writing chat IDs into the project.
  const [agentEdits] = useState(() => new WeakMap<Project, string>());
  const client = useQueryClient();
  const outcomeKey = ["reviewOutcome", id];
  const updatingHistory = useIsMutating({ mutationKey: outcomeKey }) > 0;
  const record = useMutation({
    mutationKey: outcomeKey,
    mutationFn: async (data: { request: string; outcome: "applied" | "undone" | "dismissed" }) =>
      desktop.invoke("reviewOutcome", { id, ...data }),
    onSuccess: () => client.invalidateQueries({ queryKey: ["conversation", id] }),
    onError: () => fail("Could not save the review outcome to chat history."),
  });
  const { proposal, job, request: agentRequest, returnFrame } = reviewState.context;
  const pending = proposal?.revision === revision ? proposal : undefined;
  const reviewing = !!pending && reviewState.matches({ review: "preview" });
  const shown = reviewing ? pending.next : p;
  const plan = useMemo(() => compile(shown), [shown]),
    duration = plan.duration;
  function togglePreview() {
    if (!pending) {
      return;
    }
    stop();
    const previous = clock.getState();
    const target = pending.edits.find(
      (edit) => edit.op === "trim" || edit.op === "card" || edit.op === "insert",
    );
    const next = compile(reviewing ? p : pending.next);
    const item =
      target?.op === "card"
        ? next.clips.find((c) => c.card && !p.clips.some((old) => old.id === c.id))
        : next.clips.find((c) => c.id === target?.id);
    const frame = reviewing ? (returnFrame ?? 0) : (item?.start ?? 0);
    setAt(Math.max(0, Math.min(frame, next.duration - 1)));
    sendReview(reviewing ? { type: "ORIGINAL" } : { type: "PREVIEW", frame: previous });
  }
  useEffect(() => {
    if (id) {
      return desktop?.onMediaJob?.((value) => {
        const event = mediaJob.safeParse(value);
        if (event.success && event.data.session === id) {
          sendReview({ type: "JOB", job: event.data });
        }
      });
    }
  }, [desktop, id, sendReview]);
  const current = plan.clips.find(
    (c) => c.track === "video" && at >= c.start && at < c.start + c.frames,
  );
  const picked = p.clips.find((c) => c.id === selected);
  const pair = picked && linkedPair(p, picked.id);
  const globalTab = tab === "Global";
  const globalKey = ["globalAssets", id];
  const globals = useQuery({
    queryKey: globalKey,
    enabled: !!id && globalTab,
    networkMode: "always",
    retry: false,
    queryFn: async () => z.array(assetSchema).parse(await desktop.invoke("globalAssets", { id })),
  });
  const targetAsset = (globalTab ? globals.data : libraryAssets(p))?.find(
    (asset) => asset.id === assetId,
  );
  const editingCard =
    modal === "editCard" && targetAsset?.kind === "card" ? targetAsset : undefined;
  const inUse = targetAsset && p.clips.some((clip) => clip.asset === targetAsset.id);
  const removal =
    modal === "removeAllAssets" ? "all" : modal === "removeAsset" && !globalTab && targetAsset;
  const source = p.assets.find((a) => a.id === picked?.asset);
  const linkedCard = picked?.card ? p.cards?.find((card) => card.id === picked.asset) : undefined;
  const match = modal === "clip" && picked ? matchingCard(p, picked) : undefined;
  const activeCard = editingCard ?? linkedCard ?? match;
  const placements = activeCard ? p.clips.filter((c) => c.asset === activeCard.id).length : 0;
  const saveCardLabel = placements > 1 ? "Update all " + placements : "Save card";
  const thumb = (a: Asset) =>
    id ? "cut://" + id + "/" + a.id + ".jpg" : screens[Number(a.id.slice(1))];
  const media = p.assets.find((a) => a.id === current?.asset);
  const invoke = (action: string, extra: object = {}) => desktop.invoke(action, { id, ...extra });
  const [generation, refresh] = useState(0);
  const reports = useQuery({
    queryKey: ["reports", id],
    enabled: Boolean(id),
    queryFn: async () => z.array(reportSchema).parse(await invoke("reports")),
  });
  const external = useQuery({
    queryKey: ["changed", id],
    enabled: Boolean(id),
    refetchInterval: 3000,
    retry: false,
    queryFn: async () => z.boolean().parse(await invoke("changed")),
  });
  const { autosave, saved, setSaved, dirty, saving, save, pendingSave } = useProjectSave(
    id,
    p,
    !!busy || !!external.data,
    fail,
  );
  const resolution = useQuery({
    queryKey: ["exportResolution"],
    enabled: !!desktop,
    networkMode: "always",
    retry: false,
    staleTime: Infinity,
    queryFn: async () =>
      z
        .object({ exportResolution: exportResolution.default(defaultExportResolution) })
        .parse(await window.desktop.invoke("settings")).exportResolution,
  });
  const saveResolution = useMutation({
    networkMode: "always",
    mutationFn: async (value: string) =>
      exportResolution.parse(
        await window.desktop.invoke("setExportResolution", { resolution: value }),
      ),
    onSuccess: (value) => client.setQueryData(["exportResolution"], value),
  });
  const preferredResolution = resolution.data ?? defaultExportResolution;
  const render = useMutation({
    mutationFn: async ({
      options,
      remember,
      mcp,
    }: {
      options: ExportOptions;
      remember: boolean;
      mcp?: { request: string; revision: string };
    }) => {
      const report = reportSchema
        .extend({ filename: z.string().optional() })
        .nullable()
        .parse(await invoke("export", { project: p, options, ...(mcp ? { mcp } : null) }));
      if (!report) {
        return null;
      }
      let remembered = false;
      if (remember && options.resolution) {
        try {
          await saveResolution.mutateAsync(options.resolution);
          remembered = true;
        } catch {
          fail("Video exported, but the default resolution couldn’t be saved.");
        }
      }
      return { ...report, remembered };
    },
    onSettled: (report) => {
      // Cancellation creates no version. A failed copy can still leave a
      // completed render in the project's history.
      if (report === null) {
        return;
      }
      void reports.refetch();
      setCompare(0);
      if (report?.captionError) {
        fail("MP4 saved without additional files. " + report.captionError);
      }
    },
    onError: (e) => fail(e.message),
  });
  const { data: exported, reset: resetExport } = render;
  useEffect(() => {
    if (!exported) {
      return;
    }
    const timer = setTimeout(resetExport, 3000);
    return () => clearTimeout(timer);
  }, [exported, resetExport]);
  const stop = useCallback(() => {
    actor.send({ type: "STOP" });
  }, [actor]);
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
      actor.send({ type: "SCRUB" });
    } else if (!scrubbing) {
      // Another command interrupted the drag.
      return;
    }
    movePlayhead(frame);
    if (phase === "end") {
      actor.send({ type: clock.getState() >= duration - 1 ? "STOP" : "RELEASE" });
    }
  }
  function showNotes() {
    library.setOpen(true);
    changeTab("Notes");
  }
  function openNote(id: string) {
    const note = p.notes.find((n) => n.id === id);
    if (!note) {
      return;
    }
    seek(noteFrame(p, note));
    showNotes();
    setActiveNote({ id, editing: true });
    fail("");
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
    actor.send({ type: "PLAY" });
  }
  useEffect(() => {
    if (!playing || id) {
      return;
    }
    const start = performance.now();
    const startFrame = clock.getState();
    let handle = 0;
    function tick(now: number) {
      const frame = startFrame + Math.floor(((now - start) * fps) / 1000);
      setAt(Math.min(frame, duration - 1));
      if (frame >= duration) {
        stop();
      } else {
        handle = requestAnimationFrame(tick);
      }
    }
    handle = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(handle);
  }, [playing, duration, stop, id, setAt, clock]);
  function applyProject(next: Project) {
    setAt(Math.max(0, Math.min(clock.getState(), compile(next).duration - 1)));
    if (activeNote && !next.notes.some((n) => n.id === activeNote.id)) {
      setActiveNote(undefined);
    }
  }
  function edit(next: Project, fromImport = false) {
    try {
      if (reviewing && next !== pending.next) {
        fail("Show the original or apply the proposed edit before editing.");
        return false;
      }
      if (busy && !fromImport) {
        return false;
      }
      next = releaseUnusedSources(next);
      projectSchema.parse(next);
      stop();
      setAudioNotice("");
      projectStore.getState().edit(next);
      applyProject(next);
      if (!next.clips.some((c) => c.id === selected)) {
        select(undefined);
      }
      show("");
      fail("");
      return true;
    } catch (error_) {
      fail(displayError(error_));
      return false;
    }
  }
  const globalEdit = useMutation({
    networkMode: "always",
    mutationFn: async (
      change:
        | { action: "promoteAsset"; asset: Asset; move?: boolean }
        | { action: "renameGlobalAsset"; assetId: string; name: string }
        | { action: "importGlobalAsset"; assetId: string; move?: boolean }
        | { action: "deleteGlobalAsset"; assetId: string },
    ) => {
      const { action } = change;
      if (action === "importGlobalAsset" && p.assets.length >= 500) {
        throw Error("Remove an asset before adding more. Projects support up to 500 assets.");
      }
      const result = await invoke(
        action,
        action === "promoteAsset"
          ? { asset: change.asset }
          : action === "renameGlobalAsset"
            ? { assetId: change.assetId, name: change.name }
            : { assetId: change.assetId },
      );
      return action === "deleteGlobalAsset" ? undefined : assetSchema.parse(result);
    },
    onMutate: () => {
      stop();
      fail("");
      show("");
    },
    onSuccess: async (asset, change) => {
      if (change.action === "importGlobalAsset" && asset) {
        if (projectStore.getState().revision !== revision) {
          throw Error("Project changed. Add the global asset again.");
        }
        const next = { ...p, assets: [...p.assets, asset] };
        if (!edit(next, true)) {
          return;
        }
        changeTab("Media");
        if (change.move) {
          // Only retire the global copy once the project manifest points to its own media.
          await pendingSave();
          await save(next);
          await invoke("deleteGlobalAsset", { assetId: change.assetId });
          await client.invalidateQueries({ queryKey: globalKey });
        }
        return;
      }
      if (change.action === "promoteAsset" && change.move) {
        if (projectStore.getState().revision !== revision) {
          throw Error("Project changed. The global copy was added and the project asset was kept.");
        }
        edit(moveToGlobal(p, change.asset.id), true);
      }
      await client.invalidateQueries({ queryKey: globalKey });
      changeTab("Global");
    },
    onError: (error) => fail(displayError(error)),
    onSettled: () => transition({ type: "FINISH" }),
  });
  function updateAssets(change: Parameters<typeof globalEdit.mutate>[0]) {
    if (operations.getSnapshot().can({ type: "UPDATE_ASSETS" })) {
      transition({ type: "UPDATE_ASSETS" });
      globalEdit.mutate(change);
    }
  }
  function add(a: LibraryAsset, t: Clip["track"] = "voice", pos?: number) {
    try {
      const next = addClip(p, a, t, pos);
      edit(next);
      select(next.clips.find((c) => !p.clips.some((d) => d.id === c.id))?.id);
    } catch (error_) {
      fail(displayError(error_));
    }
  }
  function reset(project: Project, key: string) {
    sendReview({ type: "RESET" });
    setAudioNotice("");
    setCompare(0);
    stop();
    setSaved(project);
    projectStore.getState().reset(project);
    setId(key);
    select(undefined);
    setAt(0);
    setActiveNote(undefined);
    changeTab("Media");
    show("");

    refresh((g) => g + 1);
    render.reset();
  }
  async function switchByPath(path: string, action: "open" | "create") {
    if (
      !operations.getSnapshot().can({ type: "OPEN" }) ||
      dirty ||
      render.isPending ||
      projectStore.getState().revision !== revision
    ) {
      throw Error("The project changed or is busy.");
    }
    transition({ type: "OPEN" });
    try {
      const result = z
        .object({ id: z.string(), project: projectSchema })
        .parse(await invoke(action === "open" ? "openProjectPath" : "createProjectPath", { path }));
      // Install the new MCP listener before acknowledging the project switch.
      flushSync(() => reset(result.project, result.id));
      return result.id;
    } finally {
      transition({ type: "FINISH" });
    }
  }
  async function files(action: string) {
    if (!desktop) {
      show("desktop");
      return;
    }
    if (!operations.getSnapshot().matches("idle")) {
      return;
    }
    if (action === "settings") {
      const settings = z
        .object({
          projectsDirectory: z.string(),
          globalAssetsDirectory: z.string(),
          logging: loggingSettings,
        })
        .parse(await desktop.invoke("settings"));
      setProjectsDirectory(settings.projectsDirectory);
      setGlobalFolder(settings.globalAssetsDirectory);
      setLogging(settings.logging);
      show("settings");
      return;
    }
    if (action === "chooseGlobalAssetsDirectory") {
      fail("");
      const folder = z.string().parse(await desktop.invoke(action));
      if (folder !== globalFolder) {
        setGlobalFolder(folder);
        await client.resetQueries({ queryKey: ["globalAssets"] });
        await client.resetQueries({ queryKey: ["projectSettings"] });
      }
      return;
    }
    if (action === "chooseProjectsDirectory") {
      const settings = z
        .object({ projectsDirectory: z.string() })
        .parse(await desktop.invoke(action));
      setProjectsDirectory(settings.projectsDirectory);
      return;
    }
    if (!id && !["new", "open", "bootstrap"].includes(action)) {
      show("folder");
      return;
    }
    if (render.isPending && ["new", "open", "reload"].includes(action)) {
      throw Error("Wait for the export to finish");
    }
    transition({
      type:
        action === "save"
          ? "SAVE"
          : action === "import" || action === "replace"
            ? "IMPORT"
            : "OPEN",
    });
    try {
      // Finish a background write before deciding what still needs saving or discarding.
      const writing = pendingSave();
      const onDisk = writing ? await writing : saved;
      if (
        ["open", "reload"].includes(action) &&
        p !== onDisk &&
        !confirm("Discard unsaved changes?")
      ) {
        return;
      }
      if (action === "new" && id && p !== onDisk) {
        transition({ type: "CONFIRM_NEW" });
        const choice = z
          .enum(["save", "discard", "cancel"])
          .parse(await invoke("beforeNewProject"));
        if (choice === "cancel" || projectStore.getState().revision !== revision) {
          return;
        }
        if (choice === "save") {
          transition({ type: "SAVE_FIRST" });
          await save(p);
          if (projectStore.getState().revision !== revision) {
            return;
          }
        }
        transition({ type: "CONTINUE" });
        // Discard only takes effect when reset installs a new project.
      }
      if (action === "new" || action === "open" || action === "bootstrap") {
        const result = z
          .object({ id: z.string(), project: projectSchema })
          .nullable()
          .parse(await invoke(action));
        if (result) {
          reset(result.project, result.id);
        }
      } else if (action === "reload" && id) {
        reset(projectSchema.parse(await invoke("reload")), id);
        void external.refetch();
      } else if (action === "save") {
        if (!writing || p !== onDisk) {
          await save(p);
        }
        show("");
      } else {
        const assets = z
          .array(assetSchema)
          .parse(await invoke("import", { one: action === "replace" }));
        if (!assets.length) {
          return;
        }
        if (action === "replace" && picked) {
          const a = assets[0];
          const offset = a.kind === "image" ? 0 : Math.min(picked.offset, a.frames - 1);
          const frames =
            a.kind === "image" ? picked.frames : Math.min(a.frames - offset, picked.frames);
          edit(
            {
              ...p,
              assets: [...p.assets, a],
              clips: p.clips.map((c) =>
                c === picked ? { ...c, asset: a.id, offset, frames, openingHold: undefined } : c,
              ),
            },
            true,
          );
        } else {
          edit({ ...p, assets: [...p.assets, ...assets] }, true);
        }
      }
    } finally {
      transition({ type: "FINISH" });
    }
  }
  async function extract(clipIds: Array<string>, stream?: number) {
    const type = stream === undefined ? "CHECK_AUDIO" : "EXTRACT";
    if (!operations.getSnapshot().can({ type }) || reviewing) {
      return;
    }
    if (!id || !desktop) {
      show(desktop ? "folder" : "desktop");
      return;
    }
    stop();
    fail("");
    setAudioNotice("");
    transition({ type });
    try {
      const input = { clipIds, stream };
      const info = planAudio(p, input);
      if (!info.eligible.length) {
        setAudioNotice(info.message);
        return;
      }
      if (stream === undefined) {
        const count = z
          .int()
          .min(1)
          .max(256)
          .parse(await invoke("audioStreams", { project: p, input }));
        if (projectStore.getState().revision !== revision) {
          throw Error("Project changed. Select the clips again.");
        }
        if (count > 1) {
          show("");
          transition({ type: "CHOOSE", streams: { clipIds, count, revision } });
          return;
        }
        transition({ type: "EXTRACT" });
      }
      show("");
      const next = projectSchema.parse(await invoke("extractAudio", { project: p, input }));
      if (projectStore.getState().revision !== revision) {
        throw Error("Project changed. Select the clips again.");
      }
      if (edit(next, true)) {
        setSelection([]);
        if (info.silent.length || info.duplicates.length) {
          setAudioNotice(info.message);
        }
      }
    } catch (error_) {
      fail(displayError(error_));
    } finally {
      transition({ type: "FINISH" });
    }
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
  function command(action: string) {
    if (action === "scrubAudio") {
      changeScrubAudio(!scrubAudio);
      setScrubNotice(scrubAudio ? "Scrub audio off" : "Scrub audio on");
      return;
    }
    fail("");
    try {
      if (!operations.getSnapshot().matches("idle")) {
        return;
      }
      if (action === "projectSettings" || action === "agentSettings") {
        stop();
        show(!desktop ? "desktop" : id ? action : "folder");
        return;
      }
      const logAction = action === "logs" || action === "openShellLogs";
      if (logAction && id && desktop) {
        show("");
        void desktop
          .invoke(action === "logs" ? "showLogs" : "showOpenShellLogs", { id })
          .catch((error_: unknown) => fail(displayError(error_)));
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
      if (reviewing && !logAction && !["shortcuts", "history"].includes(action)) {
        fail("Show the original or apply the proposed edit first.");
        return;
      }
      stop();
      if (
        [
          "new",
          "open",
          "bootstrap",
          "save",
          "import",
          "replace",
          "reload",
          "settings",
          "chooseProjectsDirectory",
        ].includes(action)
      ) {
        void files(action).catch((error_: unknown) => fail(displayError(error_)));
        return;
      }
      if (action === "unlink" && picked) {
        edit(unlink(p, picked.id));
        return;
      }
      if (action === "undo" || action === "redo") {
        setAudioNotice("");
        const back = action === "undo";
        const state = projectStore.getState();
        const target = state[back ? "undo" : "redo"]();
        if (target) {
          const request = agentEdits.get(back ? state.project : target);
          if (request) {
            record.mutate({ request, outcome: back ? "undone" : "applied" });
          }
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
      if (action === "notes") {
        showNotes();
        return;
      }
      if ((action === "export" || logAction) && !id) {
        show(desktop ? "folder" : "desktop");
        return;
      }
      if (action === "export") {
        if (!render.isPending && duration && !reviewing) {
          stop();
          show("export");
        }
        return;
      }
      show(action);
    } catch (error_) {
      fail(displayError(error_));
    }
  }
  const onCommand = useEffectEvent(command);
  const bootstrap = useEffectEvent(() => {
    void files("bootstrap").catch((error_: unknown) => fail(displayError(error_)));
  });
  useEffect(() => {
    function key(e: KeyboardEvent) {
      const target = isElement(e.target) ? e.target : null;
      if (
        e.defaultPrevented ||
        modal ||
        target?.closest('dialog, [role="menu"], input, textarea, select, [contenteditable=true]')
      ) {
        return;
      }
      if (e.key === "Escape") {
        expand(false);
        return;
      }
      if (target?.matches("button") && [" ", "Enter"].includes(e.key)) {
        return;
      }
      if (e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (!e.repeat) {
          onCommand("scrubAudio");
        }
        return;
      }
      const action =
        e.metaKey || e.ctrlKey
          ? e.key.toLowerCase() === "z"
            ? e.shiftKey
              ? "redo"
              : "undo"
            : ""
          : keys[e.key];
      if (action) {
        e.preventDefault();
        onCommand(action);
      }
    }
    window.addEventListener("keydown", key);
    const cleanup = desktop?.listen(onCommand);
    if (desktop && !bootstrapped.current) {
      bootstrapped.current = true;
      bootstrap();
    }
    return () => {
      window.removeEventListener("keydown", key);
      cleanup?.();
    };
  }, [desktop, modal]);
  const videoClips = p.clips.filter((c) => c.track === "video");
  const order = picked ? videoClips.indexOf(picked) : -1;
  const problem = error || external.error?.message || reports.error?.message;
  const errorBox = problem && (
    <div role="alert" className="error">
      {problem}
      <button type="button" onClick={() => fail("")}>
        Dismiss
      </button>
    </div>
  );
  const dialog = (title: string, content: ReactNode) => (
    <Modal
      title={title}
      close={() => {
        if (streams) {
          transition({ type: "CANCEL" });
        }
        show("");
        fail("");
      }}
    >
      {errorBox}
      {content}
    </Modal>
  );
  function editTimeline(next: Project) {
    const warning = cardDurationWarning(p, next);
    return (!warning || confirm(warning + "\n\nChange duration?")) && edit(next);
  }
  function storeCard(fields: ReturnType<typeof readCard>, existing?: CardAsset, placement?: Clip) {
    const card = cardAsset.safeParse({
      id: existing?.id ?? uid(),
      kind: "card",
      name: existing?.originalName ? existing.name : fields.card.replaceAll(/\s+/g, " "),
      originalName: existing?.originalName,
      ...fields,
    });
    if (!card.success) {
      fail(displayError(card.error));
      return;
    }
    if (editTimeline(saveCard(p, card.data, placement)) && (!placement || !existing)) {
      library.setOpen(true);
      changeTab("Media");
      setRevealCard(card.data.id);
    }
  }
  function removalDialog(target: LibraryAsset | "all") {
    const all = target === "all";
    const ids = new Set(all ? libraryAssets(p).map((asset) => asset.id) : [target.id]);
    const next = removeAssets(p, ids);
    const uses = p.clips.length - next.clips.length;
    const clips = `${uses} timeline ${uses === 1 ? "clip" : "clips"}`;
    return dialog(
      all ? "Delete all assets?" : "Delete asset?",
      <>
        {all ? (
          <p>
            This will remove {ids.size} {ids.size === 1 ? "asset" : "assets"} and {clips} from this
            project, including media hidden by filters.
          </p>
        ) : (
          <>
            <p className="wrap-anywhere">
              <strong>{target.name}</strong>{" "}
              {target.kind === "card"
                ? "will be deleted from Assets. Timeline copies will stay in place."
                : uses === 0
                  ? "will be deleted from this project. It isn’t on the timeline."
                  : `will be deleted from this project along with ${clips}.`}
            </p>
            {uses > 0 && target.kind !== "audio" && (
              <p className="mt-2">Video gaps will close. Voice and music will stay in place.</p>
            )}
          </>
        )}
        <p className="mt-2">Files on disk will stay intact. You can undo this change.</p>
        <div className="mt-5 flex justify-end gap-3">
          <button type="button" className="soft" onClick={() => show("")}>
            Cancel
          </button>
          <button type="button" className="primary" onClick={() => edit(next)}>
            {all ? "Delete all assets" : "Delete asset"}
          </button>
        </div>
      </>,
    );
  }
  const fileButtons = (
    <div className="stack">
      {[
        [FilePlus, "New project", "new"],
        [FolderOpen, "Open project", "open"],
        [Save, "Save project", "save"],
        [Upload, "Add media", "import"],
        [FileText, "Import transcript", "transcript"],
        [Settings, "Global settings", "settings"],
        [Settings, "Project settings", "projectSettings"],
        [Logs, "Project logs", "logs"],
        [ShieldCheck, "OpenShell logs", "openShellLogs"],
      ].map(([Icon, label, k]) => (
        <button type="button" key={String(k)} onClick={() => command(String(k))}>
          <Icon />
          {String(label)}
        </button>
      ))}
    </div>
  );
  const libraryTrigger = (
    <SidebarTrigger sidebar={library} side={agentLeft ? "right" : "left"} label="Media and Notes" />
  );
  const agentTrigger = (
    <SidebarTrigger sidebar={agent} side={agentLeft ? "left" : "right"} label="Agent" />
  );
  return (
    <main
      data-agent-layout={layout}
      style={{ gridTemplateRows: "auto minmax(0,1fr) min(" + bottom + "px,48vh)" }}
    >
      <header className="row">
        <div className="flex items-center gap-3">
          <div className="brand">
            <span className="brand-icon">
              <img src="./claw.svg" width="44" alt="" />
            </span>
            Clawcut
          </div>
          <i />
          <button
            type="button"
            className="project"
            title="Project menu"
            onClick={() => show("file")}
          >
            <FolderOpen />
            {p.name}
            <ChevronDown />
          </button>
          <Button label="Global settings" onClick={() => command("settings")}>
            <Settings />
          </Button>
          <button
            type="button"
            className="saved"
            aria-live="polite"
            title="Save project"
            onClick={() => command("save")}
          >
            {busy ||
              (saving ? (
                "Saving…"
              ) : dirty ? (
                "Save changes"
              ) : id ? (
                <>
                  <Check /> Saved
                </>
              ) : (
                "Sample project"
              ))}
          </button>
        </div>
        <div className="flex items-center gap-1">
          {id && desktop?.onEditorCall && (
            <EditorMcp
              key={id}
              session={id}
              project={p}
              clock={clock}
              selected={picked?.id}
              revision={revision}
              busy={
                !!busy ||
                !!modal ||
                !!proposal ||
                !!agentRequest ||
                render.isPending ||
                resolution.isLoading ||
                saveResolution.isPending
              }
              edit={edit}
              run={runCommand}
              unsaved={dirty}
              switchByPath={switchByPath}
              preferredResolution={preferredResolution}
              exportVideo={async (options, remember, mcp) => {
                stop();
                const report = await render.mutateAsync({ options, remember, mcp });
                if (!report) {
                  return { status: "cancelled" };
                }
                return {
                  status: "exported",
                  version: report.version,
                  filename: report.filename,
                  resolution: options.resolution,
                  formats: report.sidecars?.formats ?? [],
                  captionError: !!report.captionError,
                  remembered: report.remembered,
                };
              }}
            />
          )}
          <Button label="Undo (⌘Z)" disabled={!canUndo} onClick={() => command("undo")}>
            <Undo2 />
          </Button>
          <Button label="Redo (⇧⌘Z)" disabled={!canRedo} onClick={() => command("redo")}>
            <Redo2 />
          </Button>
          <i />
          <Button label="Keyboard shortcuts (?)" onClick={() => command("shortcuts")}>
            <Keyboard />
          </Button>
          <Button label="Export history" onClick={() => command("history")}>
            <History />
          </Button>
          <Button
            label="Export video"
            variant="secondary"
            className="ml-3"
            disabled={render.isPending || !!busy || !duration || reviewing}
            onClick={() => command("export")}
          >
            {exported ? <Check /> : <Download />}
            <span role="status">
              {render.isPending ? "Exporting…" : exported ? "Exported" : "Export"}
            </span>
          </Button>
        </div>
      </header>
      <div inert={!!busy} className="workspace">
        <Sidebar sidebar={library}>
          <Library
            side={agentLeft ? "right" : "left"}
            sidebarTrigger={library.open && libraryTrigger}
            p={p}
            tab={tab}
            changeTab={changeTab}
            activeNote={activeNote}
            openNote={openNote}
            finishNote={(id) => setActiveNote({ id, editing: false })}
            noteModified={() => {
              if (!reopenNoticeDismissed) {
                setShowReopenNotice(true);
              }
            }}
            command={command}
            audioPreview={
              id && library.open && !full
                ? { session: id, playing: playing || hearScrub, pauseTimeline: stop }
                : undefined
            }
            globalAssets={globals.data}
            globalStatus={
              !id ? (
                <p className="p-3">Open a project in the desktop app to use Global assets.</p>
              ) : globals.isError ? (
                <div className="p-3">
                  <p role="alert">Couldn’t load global assets.</p>
                  <button
                    type="button"
                    className="soft mt-2"
                    onClick={() => void globals.refetch()}
                  >
                    Retry
                  </button>
                </div>
              ) : globals.isPending ? (
                <p role="status" className="p-3">
                  Loading global assets…
                </p>
              ) : null
            }
            reveal={
              revealCard ? { id: revealCard, done: () => setRevealCard(undefined) } : undefined
            }
            editCard={(id) => {
              setAssetId(id);
              command("editCard");
            }}
            thumb={globalTab ? (a) => "cut://" + id + "/global/" + a.id + ".jpg" : thumb}
            move={
              id
                ? (asset) => {
                    setAssetId(asset.id);
                    command("moveAsset");
                  }
                : undefined
            }
            promote={id ? (asset) => updateAssets({ action: "promoteAsset", asset }) : undefined}
            add={
              globalTab
                ? (asset) => {
                    if (reviewing) {
                      fail("Show the original or apply the proposed edit before editing.");
                      return;
                    }
                    updateAssets({ action: "importGlobalAsset", assetId: asset.id });
                  }
                : add
            }
            rename={(asset) => {
              setAssetId(asset.id);
              command("renameAsset");
            }}
            remove={(asset) => {
              setAssetId(asset.id);
              command("removeAsset");
            }}
            edit={edit}
            seek={seek}
            left={library.width}
            resize={library.resize}
            key={generation}
          />
        </Sidebar>
        <section className={"viewer " + (full ? "full" : "")}>
          <div className="panel-title row">
            <div className="flex gap-2 items-center">
              {!full && (agentLeft ? !agent.open && agentTrigger : !library.open && libraryTrigger)}
              <h2>{reviewing ? "Proposed cut" : "Preview"}</h2>
            </div>
            <div className="flex gap-2 items-center">
              <button
                type="button"
                className="ratio"
                title="Switch aspect ratio"
                onClick={() => edit({ ...p, portrait: !p.portrait })}
              >
                <Monitor />
                {p.portrait ? "9:16" : "16:9"}
                <ChevronDown />
              </button>
              <Button label="Expand preview" onClick={() => expand(!full)}>
                {full ? <Minimize /> : <Expand />}
              </Button>
              {!full && (agentLeft ? !library.open && libraryTrigger : !agent.open && agentTrigger)}
            </div>
          </div>
          <div className="stage" aria-label="Video preview">
            {id && hearScrub && <ScrubAudio id={id} plan={plan} clock={clock} />}
            {duration === 0 ? (
              <button type="button" className="empty" onClick={() => command("import")}>
                <Film />
                Add media to the timeline to preview
              </button>
            ) : id ? (
              <TimelinePreview
                key={id + generation}
                id={id}
                plan={plan}
                clock={clock}
                playing={playing}
                muted={muted}
                stop={stop}
              />
            ) : (
              <div
                className={"sample " + current?.layout + (p.portrait ? " portrait" : "")}
                style={{
                  opacity: current ? clipOpacity(current, at - current.start) : 1,
                }}
              >
                {media ? (
                  <img src={thumb(media)} alt="Sample preview" />
                ) : (
                  <CardFace
                    text={current?.card ?? ""}
                    subtitle={current?.subtitle}
                    style={current?.cardStyle}
                    portrait={p.portrait}
                  />
                )}
              </div>
            )}
          </div>
          <div className="transport">
            <div className="timer">
              <Timecode clock={clock} /> <span>/ {time(duration)}</span>
            </div>
            <div className="controls">
              <SeekButton label="Rewind 5 seconds" frames={-5 * fps} step={stepBy}>
                <SkipBack fill="currentColor" />
              </SeekButton>
              <SeekButton label="Previous frame (←)" frames={-1} step={stepBy}>
                <StepBack />
              </SeekButton>
              <Button
                label={playing ? "Pause" : "Play"}
                className="play"
                disabled={!duration}
                onClick={play}
              >
                {playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
              </Button>
              <SeekButton label="Next frame (→)" frames={1} step={stepBy}>
                <StepForward />
              </SeekButton>
              <SeekButton label="Forward 5 seconds" frames={5 * fps} step={stepBy}>
                <SkipForward fill="currentColor" />
              </SeekButton>
            </div>
            <div className="flex items-center justify-end gap-1">
              <Button label="Toggle preview sound" onClick={() => mute(!muted)}>
                {muted ? <VolumeX /> : <Volume2 />}
              </Button>
            </div>
          </div>
        </section>
        <Sidebar sidebar={agent}>
          <Divider
            axis={agentLeft ? "left" : "right"}
            label="Agent panel width"
            value={agent.width}
            min={264}
            max={max}
            change={agent.resize}
          />
          <Agent
            layoutMenu={<AgentLayoutMenu layout={layout} change={change} />}
            sidebarTrigger={agent.open && agentTrigger}
            openSettings={() => command("agentSettings")}
            modelPreference={modelPreference}
            composer={composer}
            review={review}
            updatingHistory={updatingHistory}
            dismissed={(request) => record.mutate({ request, outcome: "dismissed" })}
            togglePreview={togglePreview}
            pausePlayback={stop}
            key={id}
            project={p}
            revision={revision}
            run={(action, request) => {
              if (
                busy ||
                modal ||
                render.isPending ||
                projectStore.getState().revision !== revision
              ) {
                return false;
              }
              runCommand(action);
              record.mutate({ request, outcome: "applied" });
              return true;
            }}
            selected={selected}
            batch={batch}
            clock={clock}
            id={id}
            isCurrent={(expected) => projectStore.getState().revision === expected}
            edit={(next, request) => {
              if (projectStore.getState().revision !== revision || !edit(next)) {
                return false;
              }
              agentEdits.set(projectStore.getState().project, request);
              record.mutate({ request, outcome: "applied" });
              return true;
            }}
            save={() => command(desktop ? "folder" : "desktop")}
          />
        </Sidebar>
      </div>
      <div inert={!!busy || reviewing} className="relative timeline-panel">
        <Divider
          axis="bottom"
          label="Timeline height"
          value={bottom}
          min={240}
          max={470}
          change={B}
        />
        <Timeline
          p={shown}
          plan={plan}
          proposed={reviewing ? undefined : pending?.next}
          working={job?.phase === "running" ? job.clipId : undefined}
          selected={selected}
          select={select}
          batch={batch}
          extract={(ids) => void extract(ids)}
          activeNoteId={activeNote?.id}
          openNote={openNote}
          clock={clock}
          seek={seek}
          scrub={scrub}
          cancelScrub={stop}
          command={command}
          add={add}
          edit={editTimeline}
          thumb={thumb}
        />
      </div>
      {!modal && errorBox}
      {!modal && scrubNotice && !problem && !audioNotice && (
        <div role="status" className="notice pointer-events-none bg-(--panel)">
          {scrubNotice}
        </div>
      )}
      {!modal && audioNotice && (
        <button className="notice" type="button" onClick={() => setAudioNotice("")}>
          <span role="status">{audioNotice}</span> · Dismiss
        </button>
      )}
      {modal === "audioStreams" &&
        streams &&
        dialog(
          "Extract audio",
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (streams.revision !== revision) {
                fail("Project changed. Select the clips again.");
                return;
              }
              void extract(streams.clipIds, Number(new FormData(e.currentTarget).get("stream")));
            }}
          >
            <label>
              Audio stream
              <select name="stream" defaultValue="0">
                {Array.from({ length: streams.count }, (_, i) => (
                  <option key={i} value={i}>
                    Stream {i + 1}
                    {i === 0 ? " (playback)" : ""}
                  </option>
                ))}
              </select>
            </label>
            {streams.clipIds.length > 1 && <p>Clips without this stream will be skipped.</p>}
            <button className="primary" type="submit">
              Extract audio
            </button>
          </form>,
        )}
      {showReopenNotice && (
        <Modal
          title="Note reopened"
          close={() => {
            setShowReopenNotice(false);
            show("");
          }}
        >
          <p>This note was modified, so its status has been set back to Open.</p>
          <label className="notice-choice">
            <input
              type="checkbox"
              onChange={(event) => {
                if (event.target.checked) {
                  setReopenNoticeDismissed(true);
                }
              }}
            />
            Don’t show this again
          </label>
          <button type="button" className="primary" onClick={() => setShowReopenNotice(false)}>
            Continue editing
          </button>
        </Modal>
      )}
      {external.data && (
        <button type="button" className="notice" onClick={() => command("reload")}>
          Project changed on disk · Reload
        </button>
      )}
      {modal === "file" && dialog(p.name, fileButtons)}
      {modal === "renameAsset" &&
        targetAsset &&
        dialog(
          globalTab ? "Rename global asset" : "Rename asset",
          <RenameAssetForm
            asset={targetAsset}
            cancel={() => show("")}
            save={(name) =>
              globalTab
                ? updateAssets({ action: "renameGlobalAsset", assetId: targetAsset.id, name })
                : edit({
                    ...p,
                    assets: p.assets.map((a) =>
                      a.id === targetAsset.id ? renameAsset(a, name) : a,
                    ),
                    cards: p.cards?.map((a) =>
                      a.id === targetAsset.id ? renameAsset(a, name) : a,
                    ),
                  })
            }
          />,
        )}
      {modal === "moveAsset" &&
        targetAsset &&
        targetAsset.kind !== "card" &&
        dialog(
          globalTab ? "Move to project?" : "Move to Global assets?",
          <>
            <p className="wrap-anywhere">
              <strong>{targetAsset.name}</strong>
            </p>
            <p className="mt-2">
              {globalTab
                ? "Clawcut will save this project, including any unsaved edits, before deleting the global copy. Undo won’t restore the global copy."
                : inUse
                  ? "This asset will move from Assets to Global assets. Existing clips will keep playing from the media saved in this project."
                  : "This asset will move from Assets to Global assets, where you can use it in any project on this device."}
            </p>
            <div className="mt-5 flex justify-end gap-3">
              <button type="button" className="soft" onClick={() => show("")}>
                Cancel
              </button>
              <button
                type="button"
                className="primary"
                onClick={() =>
                  updateAssets(
                    globalTab
                      ? { action: "importGlobalAsset", assetId: targetAsset.id, move: true }
                      : { action: "promoteAsset", asset: targetAsset, move: true },
                  )
                }
              >
                {globalTab ? "Save and move" : "Move to Global assets"}
              </button>
            </div>
          </>,
        )}
      {globalTab &&
        modal === "removeAsset" &&
        targetAsset &&
        dialog(
          "Delete global asset?",
          <>
            <p className="wrap-anywhere">
              Permanently delete <strong>{targetAsset.name}</strong> from Global assets on this
              device? Copies in projects will stay intact.
            </p>
            <div className="mt-5 flex justify-end gap-3">
              <button type="button" className="soft" onClick={() => show("")}>
                Cancel
              </button>
              <button
                type="button"
                className="primary"
                onClick={() =>
                  updateAssets({ action: "deleteGlobalAsset", assetId: targetAsset.id })
                }
              >
                Delete global asset
              </button>
            </div>
          </>,
        )}
      {removal && removalDialog(removal)}
      {modal === "cardDefaults" &&
        dialog(
          "Title card defaults",
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const next = cardStyle.safeParse(styleFields(new FormData(event.currentTarget)));
              if (!next.success) {
                fail(displayError(next.error));
                return;
              }
              edit({ ...p, cardDefaults: next.data });
            }}
          >
            <CardFields session={id} portrait={p.portrait} defaults={p.cardDefaults} defaultsOnly />
            <div className="flex items-center justify-between gap-3">
              <p className="text-(--dim)">Applies to new cards in this project.</p>
              <button type="submit" className="primary">
                Apply defaults
              </button>
            </div>
          </form>,
        )}
      {(modal === "projectSettings" || modal === "agentSettings") &&
        id &&
        dialog(
          modal === "projectSettings" ? "Project Settings" : "Agent Settings",
          <Suspense fallback={<p role="status">Loading settings…</p>}>
            <ProjectSettings
              key={id}
              id={id}
              view={modal}
              editCardDefaults={() => show("cardDefaults")}
              cardDefaults={p.cardDefaults}
              choice={modelPreference.choice}
              onChoose={
                agentRequest || modelPreference.preference.isPending
                  ? undefined
                  : (value) => {
                      modelPreference.selectModel(value);
                      show("");
                      requestAnimationFrame(() => composer.current?.focus());
                    }
              }
            />
          </Suspense>,
        )}
      {modal === "settings" &&
        dialog(
          "Global settings",
          <>
            <p className="mb-4 text-(--secondary)">
              These settings apply to every project on this device.
            </p>
            <AppearanceSetting />
            {[
              {
                label: "Projects folder",
                path: projectsDirectory,
                action: "chooseProjectsDirectory",
              },
              {
                label: "Global assets folder",
                path: globalFolder,
                action: "chooseGlobalAssetsDirectory",
              },
            ].map(({ label, path, action }) => (
              <section className="folder-setting" key={action}>
                <div className="row">
                  <label className="font-semibold" htmlFor={action}>
                    {label}
                  </label>
                  <button
                    type="button"
                    className="soft"
                    aria-label={"Choose " + label.toLowerCase()}
                    disabled={
                      action === "chooseGlobalAssetsDirectory" &&
                      (!!agentRequest || !!proposal || !!busy)
                    }
                    onClick={() =>
                      void files(action).catch((error_: unknown) => fail(displayError(error_)))
                    }
                  >
                    <FolderOpen /> Choose folder…
                  </button>
                </div>
                <textarea id={action} aria-label={label} readOnly rows={1} value={path} />
                {action === "chooseGlobalAssetsDirectory" && (
                  <p className="mt-2 text-(--secondary)">
                    All projects and their agents use this library. Switching folders leaves
                    existing files in place.
                  </p>
                )}
              </section>
            ))}
            <section className="mt-5 border-t border-(--line) pt-4">
              <label className="flex items-center gap-2 font-semibold">
                <input
                  type="checkbox"
                  aria-describedby="autosave-description"
                  checked={autosave.checked}
                  disabled={autosave.disabled}
                  onChange={(event) => autosave.set(event.target.checked)}
                />
                Autosave
              </label>
              <p id="autosave-description" className="mt-1 text-(--secondary)">
                Save changes to any project on this device after two seconds without edits.
              </p>
              {autosave.error && <p role="alert">{autosave.error}</p>}
            </section>
            <section className="mt-5 border-t border-(--line) pt-4">
              <label className="flex items-center gap-2 font-semibold">
                <input
                  type="checkbox"
                  aria-describedby="scrub-audio-description"
                  aria-keyshortcuts="Shift+S"
                  checked={scrubAudio}
                  onChange={(event) => changeScrubAudio(event.target.checked)}
                />
                Play audio while scrubbing
              </label>
              <p id="scrub-audio-description" className="mt-1 text-(--secondary)">
                Hear audio as you drag the playhead unless the preview is muted. Toggle with
                <kbd className="ml-1">Shift + S</kbd>.
              </p>
            </section>
            <section className="mt-5 border-t border-(--line) pt-4">
              <label className="row font-semibold">
                Default export resolution
                <select
                  value={preferredResolution}
                  disabled={resolution.isLoading || saveResolution.isPending}
                  onChange={(event) => saveResolution.mutate(event.target.value)}
                >
                  {exportResolution.options.map((value) => (
                    <option key={value} value={value}>
                      {value}
                    </option>
                  ))}
                </select>
              </label>
              {saveResolution.isError && <p role="alert">Couldn’t save the export resolution.</p>}
            </section>
            {logging && <LogLevelSetting initial={logging} />}
          </>,
        )}
      {modal === "desktop" &&
        dialog(
          "Desktop project required",
          <p>
            This browser sample lets you try timeline edits. Run <code>npm start</code> to open the
            desktop editor for project folders, imports, OpenClaw and exports.
          </p>,
        )}
      {modal === "folder" &&
        dialog(
          "Choose a project folder",
          <>
            <p>This sample is temporary. Create or open a project to work with your own media.</p>
            <div className="stack">
              <button type="button" onClick={() => command("new")}>
                New project
              </button>
              <button type="button" onClick={() => command("open")}>
                Open project
              </button>
            </div>
          </>,
        )}
      {modal === "shortcuts" &&
        dialog(
          "Keyboard shortcuts",
          Object.entries({
            ...keys,
            "Shift + S": "toggle audio while scrubbing",
            "Shift + F10": "asset or timeline menu",
            F2: "rename focused asset",
            "↑ / ↓": "agent prompt history (start empty)",
            "⌘ / Ctrl Z": "undo",
            "⇧ ⌘ / Ctrl Z": "redo",
          }).map(([k, v]) => (
            <div className="row py-1 capitalize" key={k}>
              {v}
              <kbd>{k === " " ? "Space" : k}</kbd>
            </div>
          )),
        )}
      {modal === "clip" &&
        picked &&
        dialog(
          source?.name ?? "Edit card",
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const data = new FormData(e.currentTarget);
              const fields = picked.card ? readCard(data) : null;
              const clip = projectSchema.shape.clips.element.safeParse({
                ...picked,
                frames: Number(data.get("frames")),
                offset: Number(data.get("offset")),
                start: Number(data.get("start")),
                layout: data.get("layout") ?? "fit",
                muted: pair && !picked.linkedTo ? true : data.has("muted"),
                fade: data.has("fade"),
                openingHold: Number(data.get("openingHold")) || undefined,
                ...fields,
                track:
                  picked.track === "video" || picked.linkedTo ? picked.track : data.get("track"),
              });
              if (!clip.success) {
                fail(displayError(clip.error));
                return;
              }
              const saveNew = e.nativeEvent.submitter?.getAttribute("value") === "new";
              const existing = linkedCard ?? (data.has("linkCard") ? match : undefined);
              if (fields && (saveNew || existing)) {
                storeCard(fields, saveNew ? undefined : existing, clip.data);
              } else {
                editTimeline(updateClip(p, clip.data));
              }
            }}
          >
            {picked.card && (
              <>
                {linkedCard ? (
                  <p className="mb-3 max-w-xl wrap-anywhere text-(--secondary)">
                    Saving updates “{linkedCard.name}” in Assets and{" "}
                    {placements > 1
                      ? "all " + placements + " timeline cards"
                      : "this timeline card"}
                    .{placements > 1 && " Save as new card to change only this one."}
                  </p>
                ) : match ? (
                  <label className="max-w-xl wrap-anywhere">
                    <input type="checkbox" name="linkCard" /> Link to and update “{match.name}” in
                    Assets
                    {placements > 0 &&
                      " and its " + placements + " linked " + (placements === 1 ? "card" : "cards")}
                  </label>
                ) : (
                  <p className="mb-3 text-(--secondary)">
                    This timeline card is independent of Assets.
                  </p>
                )}
                <CardFields session={id} initial={picked} portrait={p.portrait} />
              </>
            )}
            {source && source.kind !== "image" && (
              <label>
                Source in-point (frames)
                <input name="offset" min="0" type="number" defaultValue={picked.offset} />
              </label>
            )}
            {!picked.card && (
              <label>
                Duration (frames at 30 fps)
                <input name="frames" required type="number" min="1" defaultValue={picked.frames} />
              </label>
            )}
            {source?.kind === "video" && (
              <label>
                Opening hold (frames)
                <input
                  name="openingHold"
                  type="number"
                  min="0"
                  max={fps}
                  defaultValue={picked.openingHold ?? 0}
                />
                <small>
                  Show this frame from the start. Zero restores the original. Sound stays in sync.
                </small>
              </label>
            )}
            {picked.track === "video" ? (
              <>
                <label>
                  Layout
                  <select name="layout" defaultValue={picked.layout}>
                    <option value="fit">Fit</option>
                    <option value="fill">Fill and crop</option>
                    <option value="inset">Inset</option>
                  </select>
                </label>
                {!picked.card && (
                  <label>
                    <input name="fade" type="checkbox" defaultChecked={picked.fade === true} /> Fade
                    in and out
                  </label>
                )}
                <div className="row">
                  <Button
                    label="Move earlier"
                    disabled={order <= 0}
                    onClick={() => edit(reorder(p, picked.id, order - 1))}
                  >
                    <ArrowLeft /> Earlier
                  </Button>
                  <Button
                    label="Move later"
                    disabled={order >= videoClips.length - 1}
                    onClick={() => edit(reorder(p, picked.id, order + 1))}
                  >
                    Later <ArrowRight />
                  </Button>
                </div>
              </>
            ) : picked.linkedTo ? null : (
              <>
                <label>
                  Track
                  <select name="track" defaultValue={picked.track}>
                    <option value="clipAudio">Clip audio</option>
                    <option value="voice">Voice</option>
                    <option value="music">Music</option>
                  </select>
                </label>
                <label>
                  Start frame
                  <input name="start" type="number" min="0" defaultValue={picked.start} />
                </label>
              </>
            )}
            {pair && (
              <p>
                Audio and video move and trim together.{" "}
                <button type="button" className="soft" onClick={() => command("unlink")}>
                  Unlink
                </button>
              </p>
            )}
            {!picked.card && (!pair || picked.linkedTo) && (
              <label>
                <input name="muted" type="checkbox" defaultChecked={picked.muted} /> Mute audio
              </label>
            )}
            <div className="row">
              {source && !pair && (
                <Button label="Replace take" onClick={() => command("replace")}>
                  Replace take
                </Button>
              )}
              <button type="submit" className="primary">
                {linkedCard ? saveCardLabel : "Apply"}
              </button>
              {picked.card && (
                <button type="submit" className="soft" value="new">
                  Save as new card
                </button>
              )}
            </div>
          </form>,
        )}
      {(modal === "card" || editingCard) &&
        dialog(
          editingCard ? "Edit card" : "Add card",
          <form
            onSubmit={(event) => {
              event.preventDefault();
              storeCard(readCard(new FormData(event.currentTarget)), editingCard);
            }}
          >
            {editingCard && placements > 0 && (
              <p className="mb-3 text-(--secondary)">
                Saving updates{" "}
                {placements === 1
                  ? "one linked timeline card"
                  : "all " + placements + " linked timeline cards"}
                .
              </p>
            )}
            <CardFields
              defaults={p.cardDefaults}
              session={id}
              initial={editingCard}
              portrait={p.portrait}
            />
            <div className="flex justify-end gap-3">
              <button type="button" className="soft" onClick={() => show("")}>
                Cancel
              </button>
              <button type="submit" className="primary">
                {editingCard ? saveCardLabel : "Add to Assets"}
              </button>
            </div>
          </form>,
        )}
      {["beat", "note", "transcript"].includes(modal) &&
        dialog(
          (
            {
              beat: "Story beat",
              note: "Add note",
              transcript: "Transcript markers",
            } as Record<string, string>
          )[modal],
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const data = new FormData(e.currentTarget),
                text = String(data.get("text")).trim();
              if (modal === "note") {
                const pin = data.has("pin");
                const noteId = uid();
                const added = edit({
                  ...p,
                  notes: [
                    ...p.notes,
                    {
                      id: noteId,
                      text,
                      status: "open",
                      at,
                      clip: pin ? selected : undefined,
                      end: !pin && data.get("end") ? Number(data.get("end")) : undefined,
                    },
                  ],
                });
                if (added) {
                  setActiveNote({ id: noteId, editing: false });
                  showNotes();
                }
              } else if (modal === "beat") {
                edit({ ...p, markers: [...p.markers, { id: uid(), text, at, kind: "beat" }] });
              } else {
                const markers = text.split("\n").map((line) => {
                  const [seconds, ...words] = line.trim().split(/\s+/);
                  return {
                    id: uid(),
                    at: Math.round(Number(seconds) * fps),
                    text: words.join(" "),
                    kind: "phrase" as const,
                  };
                });
                edit({ ...p, markers: [...p.markers, ...markers] });
                showNotes();
              }
            }}
          >
            <label>
              {modal === "transcript"
                ? "One phrase per line, starting with seconds"
                : time(at) + " · frame " + at}
              {modal === "transcript" && (
                <input
                  aria-label="Load timestamped text"
                  type="file"
                  accept=".txt,text/plain"
                  onChange={(e) => {
                    const input = e.currentTarget;
                    const field = input.form?.querySelector("textarea");
                    const file = input.files?.[0];
                    if (file && field) {
                      void file
                        .text()
                        .then((value) => {
                          field.value = value;
                        })
                        .catch((error_: unknown) => fail(displayError(error_)));
                    }
                  }}
                />
              )}
              <textarea
                required
                name="text"
                placeholder={
                  modal === "transcript" ? "0 Welcome\n4.5 Open the dashboard" : "Enter text…"
                }
              />
            </label>
            {modal === "note" && (
              <>
                <label>
                  End frame (optional)
                  <input name="end" type="number" min={at} />
                </label>
                {picked && (
                  <label>
                    <input type="checkbox" name="pin" /> Pin to selected clip instead
                  </label>
                )}
              </>
            )}
            <button type="submit" className="primary">
              Add
            </button>
          </form>,
        )}
      {modal === "export" &&
        dialog(
          "Export video",
          <ExportForm
            portrait={p.portrait}
            preferredResolution={preferredResolution}
            loading={resolution.isLoading || saveResolution.isPending}
            {...captionSources(p, plan)}
            cancel={() => show("")}
            submit={(options, remember) => {
              show("");
              render.mutate({ options, remember });
            }}
          />,
        )}
      {modal === "history" &&
        dialog(
          "Export history",
          <HistoryView
            items={reports.data ?? []}
            index={compare}
            choose={setCompare}
            id={id}
            p={p}
            reveal={(v) =>
              void invoke("show", { version: v }).catch((error_: unknown) =>
                fail(displayError(error_)),
              )
            }
          />,
        )}
    </main>
  );
}
