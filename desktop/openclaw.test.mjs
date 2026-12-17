import { afterEach, expect, it, vi } from "vite-plus/test";
import { mkdtemp, mkdir, rm, symlink, writeFile, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { localModels, resolveOpenShell } from "./openclaw.mjs";
afterEach(() => vi.unstubAllGlobals());

it("filters remote model entries and refuses redirects from Ollama", async () => {
  const fetch = vi.fn(async () =>
    Response.json({
      models: [
        { name: "qwen2.5:7b" },
        { name: "other:cloud" },
        { name: "redirected", remote_host: "https://example.org" },
      ],
    }),
  );
  vi.stubGlobal("fetch", fetch);
  expect(await localModels()).toEqual(["qwen2.5:7b"]);
  expect(fetch).toHaveBeenCalledWith(
    "http://127.0.0.1:11434/api/tags",
    expect.objectContaining({ redirect: "error" }),
  );
});

it("resolves a configured sandbox but never launches one from the active project", async () => {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), "clawcut-openshell-")));
  try {
    const project = path.join(dir, "project");
    await mkdir(project);
    const local = path.join(dir, "openshell");
    await writeFile(local, "", { mode: 0o755 });
    await writeFile(path.join(dir, ".env.local"), "CLAWCUT_OPENSHELL=./openshell");
    expect(await resolveOpenShell(project, dir, {})).toBe(local);
    const untrusted = path.join(project, "openshell");
    await writeFile(untrusted, "", { mode: 0o755 });
    const link = path.join(dir, "link");
    await symlink(untrusted, link);
    await expect(resolveOpenShell(project, dir, { CLAWCUT_OPENSHELL: link })).rejects.toThrow(
      "outside the project",
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
