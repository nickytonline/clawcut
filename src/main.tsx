import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createRootRoute,
  createRouter,
  RouterProvider,
  createHashHistory,
} from "@tanstack/react-router";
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
const router = createRouter({
  routeTree: createRootRoute({ component: Editor }),
  history: createHashHistory(),
});
const container = document.getElementById("root");
if (container) {
  createRoot(container).render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}
