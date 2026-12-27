import { useLocalCommand } from "./useLocalCommand";
import { useQueryClient } from "@tanstack/react-query";
import type { ActorRefFrom } from "xstate";
import type { Clip } from "./model";
import { isFileAction } from "./project-files";
import type { FileAction } from "./project-files";
import type { projectOperation } from "./project-operation";
import { settingsQuery, useFolderSettings } from "./settings-query";
import type { FolderAction } from "./settings-query";

type Commands = {
  id?: string;
  operations: ActorRefFrom<typeof projectOperation>;
  runFileCommand: (action: FileAction, target?: Clip) => void;
  stop: () => void;
  show: (dialog: string) => void;
  fail: (error: unknown) => void;
};

export function useProjectCommands({ id, operations, runFileCommand, stop, show, fail }: Commands) {
  const desktop = window.desktop;
  const client = useQueryClient();
  const folders = useFolderSettings();
  const logs = useLocalCommand({
    mutationKey: ["showLogs", id],
    mutationFn: ({ action, id }: { action: "logs" | "openShellLogs"; id: string }) =>
      desktop.invoke(action === "logs" ? "showLogs" : "showOpenShellLogs", { id }),
  });

  function chooseFolder(action: FolderAction) {
    if (operations.getSnapshot().matches("idle")) {
      fail("");
      folders.mutate(action, { onError: fail });
    }
  }

  // These windows remain available while previewing a proposed edit.
  function openProjectWindow(action: string) {
    if (action === "projectSettings" || action === "agentSettings" || action === "renderLimits") {
      stop();
      show(!desktop ? "desktop" : id ? action : "folder");
      return true;
    }
    if (action !== "logs" && action !== "openShellLogs") {
      return false;
    }
    if (desktop && id) {
      show("");
      logs.mutate({ action, id }, { onError: fail });
    } else {
      stop();
      show(desktop ? "folder" : "desktop");
    }
    return true;
  }

  function handleFileCommand(action: string, target?: Clip) {
    if (action !== "settings" && action !== "chooseProjectsDirectory" && !isFileAction(action)) {
      return false;
    }
    if (!desktop) {
      show("desktop");
    } else if (action === "settings") {
      void client.fetchQuery(settingsQuery).then(() => show("settings"), fail);
    } else if (action === "chooseProjectsDirectory") {
      chooseFolder(action);
    } else if (!id && action !== "open" && action !== "new") {
      show("folder");
    } else {
      runFileCommand(action, target);
    }
    return true;
  }

  return { openProjectWindow, handleFileCommand, chooseFolder, choosingFolder: folders.isPending };
}
