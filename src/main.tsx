import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createRootRoute,
  createRouter,
  RouterProvider,
  createHashHistory,
} from "@tanstack/react-router";
import { ProjectLogs } from "./ProjectLogs";
import { Editor } from "./Editor";
import "./style.css";

declare global {
  type DesktopResult = object | string | number | boolean | null | undefined;
  interface Window {
    desktop: {
      invoke: (action: string, data?: object) => Promise<DesktopResult>;
      onMediaJob?: (fn: (job: unknown) => void) => () => void;
      listen: (fn: (event: string) => void) => () => void;
    };
  }
}
const logSession = new URLSearchParams(window.location.search).get("logs");
if (logSession) {
  document.title = "Project Logs · Clawcut";
}
const router = createRouter({
  routeTree: createRootRoute({ component: Editor }),
  history: createHashHistory(),
});
const container = document.getElementById("root");
if (container) {
  createRoot(container).render(
    <QueryClientProvider client={new QueryClient()}>
      {logSession ? <ProjectLogs id={logSession} /> : <RouterProvider router={router} />}
    </QueryClientProvider>,
  );
}
