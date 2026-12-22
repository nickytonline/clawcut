import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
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
  type DesktopResult = object | string | number | boolean | null | undefined;
  interface Window {
    desktop: {
      invoke: (action: string, data?: object) => Promise<DesktopResult>;
      onEditorCall?: (fn: (value: unknown) => void) => () => void;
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
    <QueryClientProvider client={new QueryClient()}>
      {logSession ? <LogWindow id={logSession} /> : <RouterProvider router={router} />}
    </QueryClientProvider>,
  );
}
