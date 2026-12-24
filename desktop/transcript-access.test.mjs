import { expect, it } from "vite-plus/test";
import { transcriptChange, transcriptRecipients } from "../out/device-settings.js";
import { accessFor, changeAccess, permissions } from "./transcript-access.mjs";

it("round-trips every transcript recipient through the global and project schemas", () => {
  const key = "a".repeat(64);
  const recipients = Object.keys(transcriptRecipients);
  expect(Object.keys(accessFor({}, key).defaults).sort()).toEqual(recipients.sort());
  for (const recipient of recipients) {
    const global = transcriptChange.parse({ scope: "global", recipient, allow: true });
    const project = transcriptChange.parse({ scope: "project", id: "p", recipient, allow: false });
    const transcriptPermissions = permissions.parse(changeAccess({}, global));
    const saved = permissions.parse(changeAccess({ transcriptPermissions }, project, key));
    expect(saved.defaults[recipient]).toBe(true);
    expect(saved.projects[key][recipient]).toBe(false);
  }
});

it("rejects undeclared settings at each level of transcript permissions", () => {
  const key = "a".repeat(64);
  const defaults = accessFor({}, key).defaults;
  const valid = { defaults, projects: { [key]: { local: false } } };
  expect(() => permissions.parse({ ...valid, extra: true })).toThrow();
  expect(() => permissions.parse({ ...valid, defaults: { ...defaults, extra: true } })).toThrow();
  expect(() =>
    permissions.parse({ defaults, projects: { [key]: { local: false, extra: true } } }),
  ).toThrow();
});

it("rejects extra fields on global and project permission changes", () => {
  const change = { recipient: "local", allow: true, extra: true };
  expect(() => transcriptChange.parse({ scope: "global", ...change })).toThrow();
  expect(() => transcriptChange.parse({ scope: "project", id: "p", ...change })).toThrow();
});
