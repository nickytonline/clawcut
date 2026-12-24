import { afterEach, expect, it, vi } from "vite-plus/test";
import { mkdtemp, mkdir, rm, symlink, writeFile, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { localModels, modelRequest, parseLocalDecision, resolveOpenShell } from "./openclaw.mjs";
import { imageToolName } from "./media-mcp.mjs";
afterEach(() => vi.unstubAllGlobals());

it.each(["{", "null", "[]", '{"webChoice":"false"}', '{"question":42}'])(
  "rejects malformed agent routing input %s",
  (prompt) => {
    expect(() => modelRequest(prompt, "test")).toThrow("Invalid agent prompt.");
  },
);

it("drops an exact image link echo before authorization and rejects replacement arguments", () => {
  const url = "https://example.com/Photo.png?size=256";
  const question = "Add this image " + url + " to our assets";
  const request = { tool: imageToolName, arguments: { url } };
  const expected = { tool: imageToolName, arguments: {} };
  expect(parseLocalDecision(request, question)).toEqual(expected);
  expect(parseLocalDecision(expected, question)).toEqual(expected);
  for (const other of [
    "Use the last link",
    question + " or https://example.org/image.png",
    question.replace("example.com", "example.org"),
    question.replace("Photo", "photo"),
    question.replace("256", "512"),
  ]) {
    expect(() => parseLocalDecision(request, other)).toThrow();
  }
  expect(() =>
    parseLocalDecision({ ...request, arguments: { url, path: "x" } }, question),
  ).toThrow();
  expect(() => parseLocalDecision({ ...request, edits: [] }, question)).toThrow();
});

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

it("disables extra Qwen3 reasoning on local tool selection only", () => {
  const prompt = JSON.stringify({ question: "Locate the last mention of daisies" });
  expect(modelRequest(prompt, "qwen3:14b", false, true).reasoning_effort).toBe("none");
  expect(modelRequest(prompt, "other", false, true)).not.toHaveProperty("reasoning_effort");
  expect(modelRequest(prompt, "gpt-5.5", "chatgpt", true)).not.toHaveProperty("reasoning_effort");
  expect(modelRequest(prompt, "gpt-4.1-mini", true, true)).not.toHaveProperty("reasoning_effort");
});
