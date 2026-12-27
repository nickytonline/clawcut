import { expect, it } from "vite-plus/test";
import { sessionJobs } from "./session-jobs.mjs";

it("keeps a single set of limits for the entire Agent request or MCP preview", () => {
  const jobs = sessionJobs({});
  for (const [start, end] of [
    ["ASK", "ANSWERED"],
    ["PREVIEW", "RENDERED"],
  ]) {
    expect(jobs.begin(start, { controller: new AbortController() })).toBe(true);
    expect(jobs.begin("SAVE_LIMITS")).toBe(false);
    jobs.send({ type: end });
    expect(jobs.begin("SAVE_LIMITS")).toBe(true);
    expect(jobs.blocksSwitch).toBe(true);
    expect(jobs.begin(start)).toBe(false);
    expect(jobs.begin("SAVE_LIMITS")).toBe(false);
    jobs.send({ type: "LIMITS_SETTLED" });
    expect(jobs.blocksSwitch).toBe(false);
  }
  jobs.close();
});

it("keeps the last Agent and MCP offers separate and ignores out-of-phase replies", () => {
  const jobs = sessionJobs({});
  const offer = { fromMiB: 64, toMiB: 256 };
  jobs.send({ type: "ANSWERED", offer });
  expect(jobs.agentOffer).toBeUndefined();
  expect(jobs.begin("ASK", { controller: new AbortController() })).toBe(true);
  jobs.send({ type: "RENDERED", offer });
  jobs.send({ type: "ANSWERED", offer });
  expect(jobs.agentOffer).toEqual(offer);
  expect(jobs.previewOffer).toBeUndefined();
  const preview = { ...offer, request: "proposal", toMiB: 128 };
  expect(
    jobs.begin("PREVIEW", { controller: new AbortController(), request: preview.request }),
  ).toBe(true);
  jobs.send({ type: "RENDERED", offer: preview });
  expect(jobs.agentOffer).toEqual(offer);
  expect(jobs.previewOffer).toEqual(preview);
  expect(jobs.begin("ASK", { controller: new AbortController() })).toBe(true);
  jobs.send({ type: "ANSWERED" });
  expect(jobs.agentOffer).toBeUndefined();
  expect(jobs.previewOffer).toEqual(preview);
  expect(jobs.begin("PREVIEW", { controller: new AbortController() })).toBe(true);
  jobs.send({ type: "RENDERED" });
  expect(jobs.previewOffer).toBeUndefined();
  jobs.close();
});

it("keeps cancellation scoped to the correct project, job and request until cleanup", () => {
  const session = {};
  const jobs = sessionJobs(session);
  const controller = new AbortController();
  expect(jobs.begin("ASK", { controller, request: "first" })).toBe(true);
  expect(sessionJobs(session).begin("PREVIEW")).toBe(false);
  expect(jobs.begin("UPDATE_SKILLS")).toBe(false);
  jobs.send({ type: "CANCEL_PREVIEW", request: "first" });
  jobs.send({ type: "CANCEL_ASK", request: "second" });
  expect(controller.signal.aborted).toBe(false);
  jobs.send({ type: "CANCEL_ASK", request: "first" });
  expect(controller.signal.aborted).toBe(true);
  expect(jobs.blocksSwitch).toBe(true);
  jobs.send({ type: "ANSWERED" });
  expect(jobs.blocksSwitch).toBe(false);
  const render = new AbortController();
  expect(jobs.begin("PREVIEW", { controller: render, request: "next" })).toBe(true);
  jobs.close();
  expect(render.signal.aborted).toBe(true);
  expect(jobs.begin("SAVE")).toBe(false);
});

it("keeps saves and exports independent and blocks permission changes during web work", () => {
  const jobs = sessionJobs({});
  expect(jobs.begin("EXPORT")).toBe(true);
  expect(jobs.begin("SAVE")).toBe(true);
  expect(jobs.begin("SAVE")).toBe(false);
  jobs.send({ type: "SAVED" });
  expect(jobs.blocksSwitch).toBe(true);
  jobs.send({ type: "EXPORTED" });
  expect(jobs.blocksSwitch).toBe(false);
  expect(jobs.begin("WEB")).toBe(true);
  expect(jobs.begin("RESTART")).toBe(false);
  jobs.send({ type: "WEB_DONE" });
  expect(jobs.begin("RESTART")).toBe(true);
  expect(jobs.begin("ASK")).toBe(false);
  expect(jobs.begin("WEB")).toBe(false);
  jobs.close();
});

it("cancels an export only once it renders and reports when its cleanup ends", async () => {
  const jobs = sessionJobs({});
  const active = { controller: new AbortController(), done: Promise.resolve("cleaned") };
  expect(jobs.begin("EXPORT_RENDER", active)).toBe(false);
  expect(jobs.begin("EXPORT")).toBe(true);
  expect(jobs.exporting).toBe(false);
  expect(jobs.begin("EXPORT_RENDER", active)).toBe(true);
  expect(jobs.exporting).toBe(true);
  expect(jobs.blocksSwitch).toBe(true);
  expect(jobs.begin("EXPORT")).toBe(false);
  expect(await jobs.close()).toBe("cleaned");
  expect(active.controller.signal.aborted).toBe(true);

  const copying = sessionJobs({});
  const copies = { controller: new AbortController(), done: Promise.resolve("copied") };
  copying.begin("EXPORT");
  copying.begin("EXPORT_RENDER", copies);
  copying.send({ type: "EXPORT_DELIVER" });
  expect(copying.exporting).toBe(false);
  expect(copying.blocksSwitch).toBe(true);
  expect(await copying.close()).toBe("copied");
  expect(copies.controller.signal.aborted).toBe(false);

  const later = sessionJobs({});
  const finished = { controller: new AbortController(), done: Promise.resolve() };
  later.begin("EXPORT");
  later.begin("EXPORT_RENDER", finished);
  later.send({ type: "EXPORTED" });
  expect(later.exporting).toBe(false);
  expect(later.close()).toBeUndefined();
  expect(finished.controller.signal.aborted).toBe(false);
});

it("cancels only a turn that has read speech for a revoked recipient", () => {
  const jobs = sessionJobs({});
  const controller = new AbortController();
  const access = (local, chatgpt) =>
    jobs.send({ type: "TRANSCRIPT_ACCESS_CHANGED", access: { local, chatgpt } });
  jobs.begin("ASK", { request: "current", controller });
  jobs.send({ type: "TRANSCRIPT_READ", request: "old", recipient: "local" });
  access(false, false);
  expect(controller.signal.aborted).toBe(false);
  jobs.send({ type: "TRANSCRIPT_READ", request: "current", recipient: "chatgpt" });
  jobs.send({ type: "LABEL", label: "Planning" });
  access(false, true);
  expect(controller.signal.aborted).toBe(false);
  access(true, false);
  expect(controller.signal.aborted).toBe(true);
  jobs.send({ type: "ANSWERED" });
  const next = new AbortController();
  jobs.begin("ASK", { request: "next", controller: next });
  access(false, false);
  expect(next.signal.aborted).toBe(false);
  jobs.close();
});

it("cancels a pending speech seek only when its timeline revision changes", () => {
  const jobs = sessionJobs({});
  const controller = new AbortController();
  const request = "current";
  jobs.begin("ASK", { request, controller });
  jobs.send({ type: "TRANSCRIPT_READ", request, recipient: "local" });
  jobs.send({ type: "TIMELINE_SYNCED", revision: "a" });
  jobs.send({ type: "TRANSCRIPT_READ", request, recipient: "local", seekRevision: "a" });
  jobs.send({ type: "TIMELINE_SYNCED", revision: "a" });
  expect(controller.signal.aborted).toBe(false);
  jobs.send({ type: "TIMELINE_SYNCED", revision: "b" });
  expect(controller.signal.aborted).toBe(true);
  jobs.close();
});
