// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vite-plus/test";
import { createDesktopQueryClient } from "./desktop-query";
import { useLocalCommand } from "./useLocalCommand";

it("does not replay a failed command or retain its inputs after unmount", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const client = createDesktopQueryClient();
  client.setMutationDefaults([], { retry: 1, retryDelay: 0, gcTime: Infinity });
  const command = vi
    .fn<(snapshot: string) => Promise<void>>()
    .mockRejectedValue(Error("Write failed"));
  const failed = vi.fn();
  function Host() {
    const save = useLocalCommand({
      mutationFn: (snapshot: string) => command(snapshot),
      onError: failed,
    });
    return (
      <button type="button" onClick={() => save.mutate("project")}>
        Save
      </button>
    );
  }
  const el = document.createElement("div");
  const root = createRoot(el);
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <Host />
        </QueryClientProvider>,
      ),
    );
    await act(async () => el.querySelector("button")!.click());
    expect(failed).toHaveBeenCalledOnce();
    expect(command).toHaveBeenCalledExactlyOnceWith("project");
    expect(client.getMutationCache().getAll()).toHaveLength(1);
    await act(async () => root.render(null));
    await vi.waitFor(() => expect(client.getMutationCache().getAll()).toHaveLength(0));
  } finally {
    await act(async () => root.unmount());
    client.clear();
    vi.unstubAllGlobals();
  }
});
