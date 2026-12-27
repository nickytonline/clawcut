// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { it, expect, vi } from "vite-plus/test";
import { QueryClientProvider } from "@tanstack/react-query";
import { createActor } from "xstate";
import { createStore } from "zustand/vanilla";
import { createDesktopQueryClient } from "./desktop-query";
import { sample } from "./sample";
import { useMcpRequests } from "./useMcpRequests";
import { mcpReview } from "./mcp-review";
import { placeAudio, planAudio } from "./audio";
import type { Project } from "./model";

it("rejects a completed MCP extraction if the editor revision changed while it ran", async () => {
  const pending = Promise.withResolvers<Project>();
  const project = sample();
  project.assets[1].audio = true;
  const input = { clipIds: ["c1"] };
  const extracted = placeAudio(project, planAudio(project, input), [
    {
      ...project.assets[4],
      id: "wav",
      path: "media/wav.wav",
      name: "Projects audio.wav",
      extractedFrom: { asset: "a1", stream: 0 },
    },
  ]);
  const session = crypto.randomUUID();
  const actor = createActor(mcpReview, {
    input: { session, readAlways: async () => false, setAlways: async () => {} },
  }).start();
  const invoke = vi.fn(() => pending.promise);
  const edit = vi.fn(() => true);
  vi.stubGlobal("desktop", { invoke });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const client = createDesktopQueryClient();
  const root = createRoot(document.createElement("div"));
  const clock = createStore(() => 0);
  let apply!: ReturnType<typeof useMcpRequests>["apply"];
  function Host({ revision }: { revision: string }) {
    const requests = useMcpRequests(
      {
        session,
        revision,
        project,
        busy: false,
        edit,
        clock,
        unsaved: false,
        preferredResolution: "4K",
        openRenderLimits: vi.fn(),
        run: vi.fn(),
        exportVideo: vi.fn(),
        switchByPath: vi.fn(),
      },
      actor,
    );
    apply = requests.apply;
    return null;
  }
  const render = (revision: string) =>
    act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <Host revision={revision} />
        </QueryClientProvider>,
      ),
    );
  try {
    const revision = crypto.randomUUID();
    await render(revision);
    const result = apply({
      revision,
      request: crypto.randomUUID(),
      call: { name: "extract_audio", arguments: input },
    }).catch((error: unknown) => error);
    expect(invoke).toHaveBeenCalledExactlyOnceWith("extractAudio", { id: session, project, input });
    await render(crypto.randomUUID());
    await act(async () => pending.resolve(extracted));
    expect(edit).not.toHaveBeenCalled();
    expect(await result).toEqual(Error("Editor changed"));
  } finally {
    await act(async () => root.unmount());
    actor.stop();
    client.clear();
    vi.unstubAllGlobals();
  }
});
