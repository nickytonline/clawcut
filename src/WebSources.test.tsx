// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { WebSources } from "./WebSources";

it("only drafts approved links and never loads page markup or remote media in the renderer", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const el = document.createElement("div");
  const root = createRoot(el);
  const draft = vi.fn();
  try {
    const data = {
      untrusted: true as const,
      url: "https://example.com/",
      title: "Talks",
      text: '<img src="https://example.com/track.png">',
      links: [{ label: "Read more", url: "https://other.org/", allowed: false }],
      assets: [
        {
          label: "Photo",
          kind: "image" as const,
          url: "https://example.com/photo.png",
          allowed: true,
        },
      ],
    };
    await act(async () => root.render(<WebSources data={data} draft={draft} disabled={false} />));
    expect(el.querySelector("img,video,a,script")).toBeNull();
    expect(el.textContent).toContain("Allow other.org");
    expect(el.querySelectorAll("button")).toHaveLength(1);
    expect(draft).not.toHaveBeenCalled();
    el.querySelector("button")!.click();
    expect(draft).toHaveBeenCalledExactlyOnceWith("Import web asset https://example.com/photo.png");
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
