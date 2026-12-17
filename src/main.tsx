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
  interface Window {
    desktop: {
      invoke: (action: string, data?: unknown) => Promise<unknown>;
      listen: (fn: (event: string) => void) => () => void;
    };
  }
}
const router = createRouter({
  routeTree: createRootRoute({ component: Editor }),
  history: createHashHistory(),
});
const container = document.getElementById("root");
if (container)
  createRoot(container).render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
