import type { DesktopInvoke } from "./desktop-ipc";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { createDesktopQueryClient } from "./desktop-query";
import {
  createRootRoute,
  createRouter,
  RouterProvider,
  createHashHistory,
} from "@tanstack/react-router";
import { OpenShellLogs, ProjectLogs } from "./ProjectLogs";
import { Editor } from "./Editor";
import { initializeAppearance } from "./appearance";
import "./style.css";

initializeAppearance();

declare global {
  interface Window {
    desktop: {
      invoke: DesktopInvoke;
      onEditorCall?: (fn: (value: unknown) => void) => () => void;
      onTranscript?: (fn: (value: unknown) => void) => () => void;
      onMediaJob?: (fn: (job: unknown) => void) => () => void;
      listen: (fn: (event: string) => void) => () => void;
    };
  }
}
const params = new URLSearchParams(window.location.search);
const logSession = params.get("logs");
const nativeLogs = params.get("source") === "openshell";
const LogWindow = nativeLogs ? OpenShellLogs : ProjectLogs;
if (logSession) {
  document.title = nativeLogs ? "OpenShell Logs · Clawcut" : "Project Logs · Clawcut";
}
const router = createRouter({
  routeTree: createRootRoute({ component: Editor }),
  history: createHashHistory(),
});
const container = document.getElementById("root");
if (container) {
  createRoot(container).render(
    <QueryClientProvider client={createDesktopQueryClient()}>
      {logSession ? <LogWindow id={logSession} /> : <RouterProvider router={router} />}
    </QueryClientProvider>,
  );
}
