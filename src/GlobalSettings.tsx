import { TranscriptAccess } from "./TranscriptAccess";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { FolderOpen } from "lucide-react";
import type { z } from "zod";
import { AppearanceSetting } from "./AppearanceSetting";
import { loggingSettings } from "./device-settings";
import { exportResolution, logLevel } from "./model";
import { useDeviceSettings, updateSettingsCache } from "./settings-query";
import type { FolderAction } from "./settings-query";
import type { useProjectSave } from "./useProjectSave";
import type { useVideoExport } from "./video-export";

function LogLevelSetting({ current }: { current: z.infer<typeof loggingSettings> }) {
  const client = useQueryClient();
  const save = useMutation({
    mutationFn: async (level: z.infer<typeof logLevel>) =>
      loggingSettings.parse(await window.desktop.invoke("setLogLevel", { level })),
    onSuccess: (logging) => updateSettingsCache(client, { logging }),
  });
  return (
    <section className="mt-5 border-t border-(--line) pt-4">
      <label className="row font-semibold">
        Log level
        <select
          aria-describedby="log-level-description"
          value={current.level}
          disabled={current.overridden || save.isPending}
          onChange={(event) => save.mutate(logLevel.parse(event.target.value))}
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

type Props = {
  autosave: ReturnType<typeof useProjectSave>["autosave"];
  scrubAudio: boolean;
  onScrubAudioChange: (enabled: boolean) => void;
  chooseFolder: (action: FolderAction) => void;
  choosingFolder: boolean;
  globalFolderLocked: boolean;
  saveResolution: ReturnType<typeof useVideoExport>["saveResolution"];
};

export function GlobalSettings({
  autosave,
  scrubAudio,
  onScrubAudioChange,
  chooseFolder,
  choosingFolder,
  globalFolderLocked,
  saveResolution,
}: Props) {
  const { data: settings, isError } = useDeviceSettings((value) => value);
  if (!settings) {
    return isError ? (
      <p role="alert">Couldn’t load settings.</p>
    ) : (
      <p role="status">Loading settings…</p>
    );
  }
  return (
    <>
      <p className="mb-4 text-(--secondary)">
        These settings apply to every project on this device.
      </p>
      <AppearanceSetting />
      {(
        [
          {
            label: "Projects folder",
            path: settings.projectsDirectory,
            action: "chooseProjectsDirectory",
          },
          {
            label: "Global assets folder",
            path: settings.globalAssetsDirectory,
            action: "chooseGlobalAssetsDirectory",
          },
        ] as const
      ).map(({ label, path, action }) => (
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
                choosingFolder || (action === "chooseGlobalAssetsDirectory" && globalFolderLocked)
              }
              onClick={() => chooseFolder(action)}
            >
              <FolderOpen /> Choose folder…
            </button>
          </div>
          <textarea id={action} aria-label={label} readOnly rows={1} value={path} />
          {action === "chooseGlobalAssetsDirectory" && (
            <p className="mt-2 text-(--secondary)">
              All projects and their agents use this library. Switching folders leaves existing
              files in place.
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
            onChange={(event) => onScrubAudioChange(event.target.checked)}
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
            value={settings.exportResolution}
            disabled={saveResolution.isPending}
            onChange={(event) => saveResolution.mutate(exportResolution.parse(event.target.value))}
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
      {window.desktop?.onTranscript && <TranscriptAccess />}
      <LogLevelSetting current={settings.logging} />
    </>
  );
}
