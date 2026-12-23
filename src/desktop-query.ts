import { QueryClient } from "@tanstack/react-query";

// The renderer talks to local Electron IPC even when the browser reports
// it is offline. The desktop handles connectivity for remote services.
export function createDesktopQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { networkMode: "always" },
      mutations: { networkMode: "always" },
    },
  });
}
