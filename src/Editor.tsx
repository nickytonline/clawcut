import { useState } from "react";
import type { ReactNode } from "react";
import { CardFace } from "./CardFields";
import { Timecode, TimelinePreview } from "./TimelinePreview";
import { clipOpacity } from "./preview-tracks";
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
  Captions,
  Volume2,
  VolumeX,
  Film,
  Monitor,
  Minimize,
  Settings,
} from "lucide-react";
import { captionSources, fps, time } from "./model";
import { Button, Divider, SeekButton } from "./ui";
import { Sidebar, SidebarTrigger } from "./components/ui/sidebar";
import { Library } from "./Library";
import { Agent } from "./Agent";
import { AgentLayoutMenu, useAgentLayout } from "./AgentLayout";
import { EditorMcp } from "./EditorMcp";
import { Timeline } from "./Timeline";
import { useEditorShortcuts } from "./useEditorShortcuts";
import { useDesktopCommands } from "./useDesktopEvents";
import { ScrubAudio } from "./ScrubAudio";
import { useEditorWorkspace } from "./useEditorWorkspace";
import type { Workspace } from "./useEditorWorkspace";
import { EditorFeedback } from "./EditorFeedback";
import { useTranscriptEditing } from "./TranscriptEditor";

export function Editor() {
  const workspace = useEditorWorkspace();
  const {
    p,
    id,
    selected,
    select,
    batch,
    activeNote,
    files,
    modal,
    library,
    preview,
    generation,
    assets,
    audio,
    openNote,
    edit,
    editTimeline,
    command,
  } = workspace;

  const { busy } = files;

  const { stop, clock, reviewing, shown, plan, pending, job, seek, scrub } = preview;
  const { agent, layout, change, max, libraryWidth, libraryMax } = useAgentLayout(
    library.open ? library.width : 0,
  );
  const agentLeft = layout === "left";
  const [bottom, setBottom] = useState(298);
  const [full, expand] = useState(false);
  const dialogue = useTranscriptEditing(workspace, !full && library.open);
  useEditorShortcuts(!!modal, command, () => expand(false));
  useDesktopCommands(command);
  const libraryTrigger = (
    <SidebarTrigger sidebar={library} side={agentLeft ? "right" : "left"} label="Project" />
  );
  const agentTrigger = (
    <SidebarTrigger sidebar={agent} side={agentLeft ? "left" : "right"} label="Agent" />
  );
  const collapsedAgent = !agent.open && agentTrigger;
  const collapsedLibrary = !library.open && libraryTrigger;
  return (
    <main
      data-agent-layout={layout}
      style={{ gridTemplateRows: "auto minmax(0,1fr) min(" + bottom + "px,48vh)" }}
    >
      <EditorToolbar {...workspace} />
      <div inert={!!busy} className="workspace">
        <WorkspaceLibrary
          {...workspace}
          library={{ ...library, width: libraryWidth }}
          maxWidth={libraryMax}
          transcript={dialogue.panel}
          agentLeft={agentLeft}
          full={full}
          trigger={libraryTrigger}
        />

        <Viewer
          id={id}
          p={p}
          edit={edit}
          preview={preview}
          generation={generation}
          assets={assets}
          command={command}
          full={full}
          expand={expand}
          left={agentLeft ? collapsedAgent : collapsedLibrary}
          right={agentLeft ? collapsedLibrary : collapsedAgent}
        />
        <Sidebar sidebar={agent}>
          <Divider
            axis={agentLeft ? "left" : "right"}
            label="Agent panel width"
            value={agent.width}
            min={264}
            max={max}
            change={agent.resize}
          />
          <WorkspaceAgent
            {...workspace}
            trigger={agent.open && agentTrigger}
            layoutMenu={<AgentLayoutMenu layout={layout} change={change} />}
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
          change={setBottom}
        />
        <Timeline
          passage={dialogue.selection}
          p={shown}
          plan={plan}
          proposed={reviewing ? undefined : pending?.next}
          canReviewCuts={!!id && !preview.agentRequest && !workspace.video.exporting}
          cuts={workspace.cuts}
          suggestions={workspace.pauseSuggestions}
          working={job?.phase === "running" ? job.clipId : undefined}
          selected={selected}
          select={select}
          batch={batch}
          extract={audio.extract}
          activeNoteId={activeNote?.id}
          openNote={openNote}
          clock={clock}
          seek={seek}
          scrub={scrub}
          cancelScrub={stop}
          command={command}
          add={assets.place}
          edit={editTimeline}
          thumb={assets.thumb}
        />
      </div>

      <EditorFeedback {...workspace} />
    </main>
  );
}

function EditorToolbar(workspace: Workspace) {
  const { p, id, preview, files, history, video, command, show } = workspace;
  const { busy, saving, dirty } = files;
  const { canUndo, canRedo } = history;
  const { exporting, exported } = video;
  const { reviewing, duration } = preview;
  return (
    <header className="row">
      <div className="flex items-center gap-3">
        <button type="button" className="project" title="Project menu" onClick={() => show("file")}>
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
        <EditorConnection {...workspace} />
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
          disabled={exporting || !!busy || !duration || reviewing}
          onClick={() => command("export")}
        >
          {exported ? <Check /> : <Download />}
          <span role="status">{exporting ? "Exporting…" : exported ? "Exported" : "Export"}</span>
        </Button>
      </div>
    </header>
  );
}

function EditorConnection({
  correctTranscript,
  reviewTranscript,
  desktop,
  p,
  id,
  mcp,
  batch,
  picked,
  cutControls,
  show,
  command,
  revision,
  modal,
  preview,
  files,
  video,
  edit,
  runCommand,
}: Workspace) {
  const { busy, dirty, switchByPath } = files;
  const { resolution, saveResolution, preferredResolution, exporting, startExport } = video;
  const { clock, stop, proposal, agentRequest } = preview;
  return (
    <>
      {id && desktop?.onEditorCall && (
        <EditorMcp
          key={id}
          ref={mcp.ref}
          openRenderLimits={() => command("renderLimits")}
          session={id}
          project={p}
          clock={clock}
          selected={picked?.id}
          batch={batch}
          cutControls={modal === "reviewCuts" ? cutControls : undefined}
          reviewTranscript={(request) => reviewTranscript("mcp", request)}
          correctTranscript={(request, direct, complete) =>
            correctTranscript("mcp", request, direct, complete)
          }
          reviewCuts={(target) => {
            stop();
            show("reviewCuts", undefined, target);
          }}
          revision={revision}
          busy={
            !!busy ||
            !!modal ||
            !!proposal ||
            !!agentRequest ||
            exporting ||
            resolution.isLoading ||
            saveResolution.isPending
          }
          edit={edit}
          run={runCommand}
          unsaved={dirty}
          switchByPath={switchByPath}
          preferredResolution={preferredResolution}
          exportDialog={video.configuring ? video.format : undefined}
          exportSettingsPending={resolution.isLoading || saveResolution.isPending}
          exportVideo={async (options, remember, mcp) => {
            stop();
            const report = await startExport({ options, remember, mcp });
            if (!report) {
              return { status: "cancelled" };
            }
            return {
              status: "exported",
              version: report.version,
              filename: report.filename,
              resolution: options.resolution,
              fps: options.fps,
              formats: report.sidecars?.formats ?? [],
              captionError: !!report.captionError,
              remembered: report.remembered,
            };
          }}
        />
      )}
    </>
  );
}

function Viewer({
  id,
  p,
  edit,
  preview,
  generation,
  assets,
  command,
  full,
  expand,
  left,
  right,
}: Pick<Workspace, "id" | "p" | "edit" | "preview" | "generation" | "assets" | "command"> & {
  full: boolean;
  expand: (full: boolean) => void;
  left: ReactNode;
  right: ReactNode;
}) {
  const { clock, duration, playing, muted, mute, reviewing, stepBy, play } = preview;
  const [showCaptions, setShowCaptions] = useState(false);
  const captionsAvailable = id && captionSources(preview.shown, preview.plan).markers;

  return (
    <section className={"viewer " + (full ? "full" : "")}>
      <div className="panel-title row">
        <div className="flex gap-2 items-center">
          {!full && left}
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
          {!full && right}
        </div>
      </div>
      <PreviewStage
        showCaptions={showCaptions}
        id={id}
        preview={preview}
        p={p}
        assets={assets}
        command={command}
        generation={generation}
      />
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
          {captionsAvailable && (
            <Button
              label="Toggle preview captions"
              aria-pressed={showCaptions}
              onClick={() => setShowCaptions(!showCaptions)}
            >
              <Captions />
            </Button>
          )}
          <Button label="Toggle preview sound" onClick={() => mute(!muted)}>
            {muted ? <VolumeX /> : <Volume2 />}
          </Button>
        </div>
      </div>
    </section>
  );
}

function PreviewStage({
  showCaptions,
  id,
  preview,
  p,
  assets,
  command,
  generation,
}: Pick<Workspace, "id" | "preview" | "p" | "assets" | "command" | "generation"> & {
  showCaptions: boolean;
}) {
  const { clock, plan, duration, playing, muted, stop, hearScrub, at } = preview;
  const current = plan.clips.find(
    (c) => c.track === "video" && at >= c.start && at < c.start + c.frames,
  );
  const media = p.assets.find((a) => a.id === current?.asset);

  return (
    <div className="stage" aria-label="Video preview">
      {id && hearScrub && <ScrubAudio id={id} plan={plan} clock={clock} />}
      {duration === 0 ? (
        <button type="button" className="empty" onClick={() => command("import")}>
          <Film />
          Add media to the timeline to preview
        </button>
      ) : id ? (
        <TimelinePreview
          markers={preview.shown.markers}
          showCaptions={showCaptions}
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
            <img src={assets.thumb(media)} alt="Sample preview" />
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
  );
}

function WorkspaceAgent({
  correctTranscript,
  reviewTranscript,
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
  batch,
  preview,
  files,
  video,
  modal,
  edit,
  runCommand,
  command,
  cuts,
  trigger,
  layoutMenu,
}: Workspace & { trigger: ReactNode; layoutMenu: ReactNode }) {
  const { updatingHistory, record, recordEdit } = history;
  const { busy } = files;
  const { exporting } = video;
  const { stop, review, togglePreview, clock } = preview;
  return (
    <Agent
      seekSpeech={preview.seek}
      transcriptAccess={speech.status}
      connectMcp={mcp.connect}
      layoutMenu={layoutMenu}
      sidebarTrigger={trigger}
      openSettings={() => command("agentSettings")}
      openRenderLimits={() => command("renderLimits")}
      modelPreference={modelPreference}
      composer={composer}
      review={review}
      updatingHistory={updatingHistory}
      dismissed={(request) => record(request, "dismissed")}
      reviewTimelineCuts={
        exporting
          ? { reason: "Wait for the export to finish before reviewing cuts." }
          : busy
            ? { reason: "Wait for the file operation to finish before reviewing cuts." }
            : preview.agentRequest || preview.reviewing
              ? { reason: "Finish the current Agent request before reviewing timeline cuts." }
              : cuts.length
                ? { open: () => command("timelineCuts") }
                : undefined
      }
      reviewCuts={() => command("reviewCuts", undefined, { kind: "agent" })}
      reviewTranscript={(request) => reviewTranscript("agent", request)}
      correctTranscript={(request) => correctTranscript("agent", request)}
      togglePreview={togglePreview}
      pausePlayback={stop}
      key={id}
      project={p}
      projectPlan={preview.projectPlan}
      revision={revision}
      run={(action, request) => {
        if (busy || modal || exporting || projectStore.getState().revision !== revision) {
          return false;
        }
        runCommand(action);
        record(request, "applied");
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
        recordEdit(request);
        return true;
      }}
      save={() => command(desktop ? "folder" : "desktop")}
    />
  );
}

function WorkspaceLibrary({
  maxWidth,
  transcript,
  agentLeft,
  full,
  trigger,
  library,
  p,
  assets,
  activeNote,
  openNote,
  setActiveNote,
  sendNotice,
  command,
  id,
  preview,
  edit,
  generation,
}: Workspace & {
  agentLeft: boolean;
  full: boolean;
  trigger: ReactNode;
  transcript: ReactNode;
  maxWidth: number;
}) {
  const { playing, hearScrub, stop, seek } = preview;
  return (
    <>
      <Sidebar sidebar={library}>
        <Library
          transcript={transcript}
          maxWidth={maxWidth}
          side={agentLeft ? "right" : "left"}
          sidebarTrigger={library.open && trigger}
          p={p}
          {...assets.library}
          activeNote={activeNote}
          openNote={openNote}
          finishNote={(id) => setActiveNote({ id, editing: false })}
          noteModified={() => sendNotice({ type: "MODIFIED" })}
          command={command}
          audioPreview={
            id && library.open && !full
              ? { session: id, playing: playing || hearScrub, pauseTimeline: stop }
              : undefined
          }
          edit={edit}
          seek={seek}
          left={library.width}
          resize={library.resize}
          key={generation}
        />
      </Sidebar>
    </>
  );
}
