import { expect, it } from "vite-plus/test";
import { sessionJobs } from "./session-jobs.mjs";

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
