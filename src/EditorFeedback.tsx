import { useLayoutEffect, lazy, Suspense, useRef } from "react";
import type { ReactNode } from "react";
import { GlobalSettings } from "./GlobalSettings";
import {
  FolderOpen,
  Upload,
  Save,
  ArrowLeft,
  FilePlus,
  FileText,
  Logs,
  ShieldCheck,
  Settings,
} from "lucide-react";
import { captionSources, fps, time, uid } from "./model";
import { Transcript } from "./Transcript";
import { TranscriptReview } from "./TranscriptReview";
import { TranscriptCorrection } from "./TranscriptCorrection";
import { ExportForm } from "./ExportForm";
import { Modal } from "./ui";
import { HistoryView } from "./HistoryView";
import { AudioStreamForm } from "./AudioStreamForm";
import { AssetDialogs } from "./AssetDialogs";
import { shortcuts } from "./useEditorShortcuts";
import { displayError } from "./useEditorWorkspace";
import type { Workspace } from "./useEditorWorkspace";
import { TimelineCutReview } from "./TimelineCutReview";
import { ReviewCuts } from "./ReviewCuts";
import { ClipDialog } from "./ClipDialog";

const ProjectSettings = lazy(() => import("./ProjectSettings"));

export type DialogProps = Workspace & {
  dialog: (title: string, content: ReactNode) => ReactNode;
  settingsSetup: boolean;
};

function PlaybackNotices({
  audio,
  preview,
  problem,
}: Pick<Workspace, "audio" | "preview"> & { problem?: string }) {
  const { scrubNotice } = preview;
  return (
    <>
      {scrubNotice && !problem && !audio.notice && (
        <div role="status" className="notice pointer-events-none bg-(--panel)">
          {scrubNotice}
        </div>
      )}
      {audio.notice && (
        <button className="notice" type="button" onClick={audio.dismiss}>
          <span role="status">{audio.notice}</span> · Dismiss
        </button>
      )}
    </>
  );
}

export function EditorFeedback(workspace: Workspace) {
  const {
    preview,
    files,
    audio,
    notice,
    sendNotice,
    show,
    command,
    mcp,
    modal,
    error,
    fail,
    video,
  } = workspace;
  const { external, streams } = files;
  const { reports } = video;
  const problem = error || external.error?.message || reports.error?.message;
  const errorBox = problem && (
    <div role="alert" className="error">
      {problem}
      <button type="button" onClick={() => fail("")}>
        Dismiss
      </button>
    </div>
  );
  const settingsSetup = modal === "agentSettings" && !!mcp.panel;
  const dialog = (title: string, content: ReactNode) => (
    <Modal
      title={title}
      guardEscape={
        modal === "reviewCuts" || modal === "projectSettings" || modal === "renderLimits"
      }
      dismissible={!settingsSetup || mcp.dismissible}
      close={() => {
        if (modal === "reviewCuts" && workspace.cutControls.current) {
          workspace.cutControls.current.requestClose();
          return;
        }
        streams?.cancel();
        if (settingsSetup) {
          mcp.close();
        }
        show("");
        fail("");
      }}
    >
      {errorBox}
      {content}
    </Modal>
  );

  const props = { ...workspace, dialog, settingsSetup };
  return (
    <>
      {!modal && errorBox}
      {!modal && <PlaybackNotices audio={audio} preview={preview} problem={problem} />}
      {streams && dialog("Extract audio", <AudioStreamForm {...streams} />)}
      {notice.hasTag("open") && (
        <Modal
          title="Note reopened"
          close={() => {
            sendNotice({ type: "CLOSE" });
            show("");
          }}
        >
          <p>This note was modified, so its status has been set back to Open.</p>
          <label className="notice-choice">
            <input
              type="checkbox"
              checked={notice.matches("checked")}
              onChange={() => sendNotice({ type: "TOGGLE" })}
            />
            Don’t show this again
          </label>
          <button type="button" className="primary" onClick={() => sendNotice({ type: "CLOSE" })}>
            Continue editing
          </button>
        </Modal>
      )}
      {external.data && (
        <button type="button" className="notice" onClick={() => command("reload")}>
          Project changed on disk · Reload
        </button>
      )}

      <ProjectDialogs {...props} />
      <SettingsDialogs {...props} />
      {modal === "correctTranscript" && workspace.correction && (
        <TranscriptCorrection workspace={workspace} {...workspace.correction} />
      )}
      {modal === "reviewTranscript" && workspace.speechReview && (
        <TranscriptReview
          workspace={workspace}
          review={workspace.speechReview}
          errorBox={errorBox}
        />
      )}
      {modal === "reviewCuts" &&
        workspace.id &&
        dialog(
          "Review suggested pauses",
          <ReviewCuts workspace={workspace} session={workspace.id} />,
        )}
      {modal === "timelineCuts" &&
        workspace.id &&
        dialog(
          "Review timeline cuts",
          <TimelineCutReview key={workspace.id} workspace={workspace} session={workspace.id} />,
        )}
      <ClipDialog {...props} />
      <AnnotationDialog {...props} />
    </>
  );
}

function SettingsDialogs({
  p,
  id,
  mcp,
  modal,
  modelPreference,
  limitGuard,
  composer,
  preview,
  files,
  video,
  folders,
  dialog,
  show,
  settingsSetup,
}: DialogProps) {
  const settingsTrigger = useRef<HTMLButtonElement>(null);

  const { agentRequest, proposal, scrubAudio, transport } = preview;
  const { saveResolution } = video;
  const { autosave, busy } = files;
  const { chooseFolder, choosingFolder } = folders;
  const returnFocus = useRef(false);
  // The trigger is hidden while MCP is open. Restore focus after React reveals it.
  useLayoutEffect(() => {
    if (!settingsSetup && returnFocus.current) {
      settingsTrigger.current?.focus();
      returnFocus.current = false;
    }
  }, [settingsSetup]);

  return (
    <>
      {mcp.panel && !settingsSetup && (
        <Modal title="Model Context Protocol" close={mcp.close} dismissible={mcp.dismissible}>
          {mcp.panel}
        </Modal>
      )}
      {(modal === "projectSettings" || modal === "agentSettings" || modal === "renderLimits") &&
        id &&
        dialog(
          settingsSetup
            ? "Model Context Protocol"
            : modal === "agentSettings"
              ? "Agent Settings"
              : "Project Settings",
          <>
            <div hidden={settingsSetup}>
              <Suspense fallback={<p role="status">Loading settings…</p>}>
                <ProjectSettings
                  key={id}
                  id={id}
                  view={modal}
                  connectMcp={mcp.connect}
                  settingsTrigger={settingsTrigger}
                  limitGuard={limitGuard}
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
              </Suspense>
            </div>
            {settingsSetup && (
              <div className="mcp-settings">
                <button
                  autoFocus
                  disabled={!mcp.dismissible}
                  type="button"
                  className="soft mb-3"
                  onClick={() => {
                    returnFocus.current = true;
                    mcp.close();
                  }}
                >
                  <ArrowLeft /> Back to Agent Settings
                </button>
                {mcp.panel}
              </div>
            )}
          </>,
        )}
      {modal === "settings" &&
        dialog(
          "Global settings",
          <GlobalSettings
            autosave={autosave}
            scrubAudio={scrubAudio}
            onScrubAudioChange={(enabled) => transport({ type: "SET_AUDIO", enabled })}
            chooseFolder={chooseFolder}
            choosingFolder={choosingFolder}
            globalFolderLocked={!!agentRequest || !!proposal || !!busy}
            saveResolution={saveResolution}
          />,
        )}
    </>
  );
}

function ProjectDialogs({
  speech,
  revision,
  id,
  p,
  modal,
  assets,
  command,
  preview,
  video,
  show,
  compare,
  setCompare,
  dialog,
}: DialogProps) {
  const fileButtons = (
    <div className="stack">
      {[
        [FilePlus, "New project", "new"],
        [FolderOpen, "Open project", "open"],
        [Save, "Save project", "save"],
        [Upload, "Add media", "import"],
        [FileText, "Edit by transcript", "editTranscript"],
        [FileText, speech.available ? "Background transcript" : "Import transcript", "transcript"],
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

  const { plan } = preview;
  const { preferredResolution, resolution, saveResolution, startExport, reports, revealExport } =
    video;

  return (
    <>
      {modal === "file" && dialog(p.name, fileButtons)}
      {modal === "transcript" &&
        id &&
        dialog(
          "Background transcript",
          <div className="transcript-view grid min-w-0 gap-3">
            <button
              type="button"
              className="soft justify-self-start"
              onClick={() => command("editTranscript")}
            >
              Edit by transcript
            </button>
            <Transcript
              key={id}
              id={id}
              revision={revision}
              speech={speech}
              project={p}
              jump={(frame) => {
                show("");
                preview.seek(frame);
              }}
            />
            <button
              type="button"
              className="soft justify-self-start"
              onClick={() => show("importTranscript")}
            >
              <FileText /> Import transcript
            </button>
          </div>,
        )}
      <AssetDialogs modal={modal} dialog={dialog} {...assets.dialogs} />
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
            ...shortcuts,
            "Shift + S": "toggle audio while scrubbing",
            "Shift + F10": "asset or timeline menu",
            F2: "rename focused asset",
            "↑ / ↓": "agent prompt history (start empty)",
            "⌘ / Ctrl Z": "undo",
            "⇧ ⌘ / Ctrl Z": "redo",
          }).map(([k, v]) => (
            <div className="row py-1 capitalize" key={k}>
              {v}
              <kbd>{k}</kbd>
            </div>
          )),
        )}
      {modal === "export" &&
        dialog(
          "Export video",
          <ExportForm
            coverage={speech.status}
            corrected={!!p.corrections?.length}
            portrait={p.portrait}
            preferredResolution={preferredResolution}
            format={video.format}
            selectFormat={video.selectFormat}
            loading={resolution.isLoading || saveResolution.isPending}
            {...captionSources(p, plan)}
            cancel={() => show("")}
            submit={(options, remember) => {
              void startExport({ options, remember }).catch(() => {});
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
            reveal={revealExport}
          />,
        )}
    </>
  );
}

function AnnotationDialog({
  p,
  modal,
  picked,
  selected,
  edit,
  setActiveNote,
  assets,
  fail,
  dialog,
  preview,
}: DialogProps) {
  const { at } = preview;
  return (
    <>
      {["beat", "note", "importTranscript"].includes(modal) &&
        dialog(
          (
            {
              beat: "Story beat",
              note: "Add note",
              importTranscript: "Import transcript",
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
                  assets.showNotes();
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
                assets.showNotes();
              }
            }}
          >
            <label>
              {modal === "importTranscript"
                ? "One phrase per line, starting with seconds"
                : time(at) + " · frame " + at}
              {modal === "importTranscript" && (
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
                  modal === "importTranscript" ? "0 Welcome\n4.5 Open the dashboard" : "Enter text…"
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
    </>
  );
}
