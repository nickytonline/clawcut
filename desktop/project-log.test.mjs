import { expect, it } from "vite-plus/test";
import { denial, matchesDomainCheck, projectLog } from "./project-log.mjs";

const header = "[1797738771.637] [sandbox] [OCSF ] [ocsf] ";
it("matches only sandbox OCSF denials and keeps the test address", () => {
  expect(
    denial(
      header +
        "NET:OPEN [MED] DENIED /usr/local/bin/node(73) -> clawcut-check-123456abcdef.invalid:443 [policy:- engine:opa] [reason:transparent_tcp_policy_denied]",
    ),
  ).toMatchObject({
    target: "clawcut-check-123456abcdef.invalid",
    operation: "NET:OPEN",
    reason: "transparent_tcp_policy_denied",
  });
  expect(denial(header + "NET:OPEN [INFO] ALLOWED")).toBeUndefined();
  expect(denial("model output " + header + "NET:OPEN [MED] DENIED secret")).toBeUndefined();
  expect(denial("[sandbox] EACCES")).toBeUndefined();
});
it("omits arbitrary hosts, file paths, URL queries and unrecognized reasons", () => {
  const event = denial(
    header + "HTTP:POST [MED] DENIED POST https://secret.local/person?token=secret [reason:secret]",
  );
  expect(event?.operation).toBe("HTTP:POST");
  expect(JSON.stringify(event)).not.toContain("secret");
});

it("keeps private exchanges out of default snapshots and evicts them with their event", () => {
  const log = projectLog("session");
  const detail = { response: "Private response" };
  log.record("Clawcut", "request.completed", "Answer returned", {}, "warn", detail);
  const id = log.entries[0].detailId;
  expect(log.detail(id)).toEqual(detail);
  expect(log.snapshot(false, false)[0]).not.toHaveProperty("detail");
  expect(log.snapshot(false, true)[0].detail).toEqual(detail);
  expect(JSON.stringify(log.entries)).not.toContain("Private");
  log.entries.unshift(...Array.from({ length: 199 }, () => ({ event: "test" })));
  log.record("Clawcut", "project.saved", "Project saved");
  expect(log.detail(id)).toBeUndefined();
});

it("keeps only the current sandbox's raw output, separate from all structured exports", () => {
  const log = projectLog("session");
  const old = log.startStream("old");
  const active = log.startStream("active");
  for (let i = 0; i < 201; i++) {
    active.append("private path " + i);
  }
  const line = header + "NET:REFUSE [MED] DENIED example.invalid [reason:policy_dns_ineligible]";
  active.append(line);
  old.append("late event");
  old.close();
  const stream = log.openShell();
  expect(stream.live).toBe(true);
  expect(stream.sandbox).toBe("active");
  expect(stream.lines).toHaveLength(200);
  expect(stream.lines.at(-1).line).toBe("private path 2");
  expect(stream.lines.filter((row) => row.denied)).toMatchObject([{ line, denied: true }]);
  const original = stream.lines[0].id;
  active.append(line);
  expect(stream.lines[1].id).toBe(original);
  expect(stream.lines[0].id).not.toBe(original);
  expect(log.snapshot(false, true)).toEqual([]);
  active.close();
  expect(stream.live).toBe(false);
});

it("matches delayed network denials to the original prompt across turns without exposing it", () => {
  const log = projectLog("session");
  const first = log.request();
  const detail = { prompt: "Load https://private.example/photo.jpg" };
  first.record("Clawcut", "request.started", "Started", {}, "info", detail);
  const id = log.entries[0].requestId;
  const check = { sandbox: "alpha", target: "clawcut-check-123456abcdef.invalid" };
  first.record("Clawcut", "check.started", "Check", check);
  log.record("OpenShell", "policy.denied", "Denied", { ...check, operation: "NET:REFUSE" });
  first.record("Clawcut", "request.completed", "Done", {}, "info", { response: "Done" });
  const next = log.request();
  next.record("Clawcut", "request.started", "Started", {}, "info", { prompt: "Another question" });
  log.record("OpenShell", "policy.denied", "Denied", { ...check, operation: "NET:OPEN" });
  const denials = log.snapshot(true, true);
  expect(denials).toHaveLength(2);
  for (const row of denials) {
    expect(row.requestId).toBe(id);
    expect(row.detail).toEqual(detail);
    expect(log.detail(row.detailId)).toEqual(detail);
  }
  expect(JSON.stringify(log.snapshot(true, false))).not.toContain("photo.jpg");
  expect(JSON.stringify(log.entries)).not.toContain("private.example");
  next.record("Broker", "tool.denied", "Rejected");
  expect(log.detail(log.entries[0].detailId)).toEqual({ prompt: "Another question" });
  const manual = { sandbox: "alpha", target: "clawcut-check-aaaaaaaaaaaa.invalid" };
  log.record("Clawcut", "check.started", "Manual", manual);
  for (const fields of [manual, { ...check, sandbox: "beta" }, { sandbox: "alpha" }]) {
    log.record("OpenShell", "policy.denied", "Denied", fields);
    expect(log.entries[0].detailId).toBeUndefined();
    expect(log.entries[0].requestId).toBeUndefined();
  }
});

it("clears project events and private details while preserving newer events and the live sandbox stream", () => {
  let updates = 0;
  const log = projectLog("session", () => {
    updates++;
  });
  const stream = log.startStream("sandbox");
  stream.append("original line");
  log.record("Clawcut", "request.started", "Started", {}, "info", { prompt: "old" });
  const latest = log.entries[0];
  log.record("Clawcut", "request.completed", "Done", {}, "info", { response: "new" });
  log.clearThrough(latest);
  expect(updates).toBe(3);
  expect(log.detail(latest.detailId)).toBeUndefined();
  expect(log.snapshot(false, true)).toMatchObject([{ detail: { response: "new" } }]);
  log.clearThrough(log.entries[0]);
  expect(log.snapshot(false, true)).toEqual([]);
  stream.append("next line");
  expect(log.openShell().lines.map((row) => row.line)).toEqual(["next line", "original line"]);
  log.record("Clawcut", "project.saved", "Saved");
  expect(log.entries.map((row) => row.event)).toEqual(["project.saved"]);
});

it("links only matching recent network decisions and keeps the named domain out of metadata", () => {
  const check = { domain: "example.org", started: 1_797_738_771_500 };
  for (const text of [
    "NET:REFUSE [MED] DENIED example.org [reason:policy_dns_ineligible]",
    "NET:REFUSE [MED] DENIED example.org [reason:policy_dns_no_valid_address]",
    "NET:OPEN [MED] DENIED /usr/local/bin/node(73) -> example.org:443 [policy:- engine:opa] [reason:transparent_tcp_policy_denied]",
  ]) {
    const line = header + text;
    const decision = denial(line);
    expect(JSON.stringify(decision)).not.toContain(check.domain);
    expect(matchesDomainCheck(line, decision, check)).toBe(true);
    expect(matchesDomainCheck(line, decision, { ...check, domain: "other.example.org" })).toBe(
      false,
    );
    expect(matchesDomainCheck(line, decision, { ...check, started: check.started + 1000 })).toBe(
      false,
    );
    expect(matchesDomainCheck(line, decision, { ...check, started: check.started - 11_000 })).toBe(
      false,
    );
    expect(
      matchesDomainCheck(line, { ...decision, reason: "policy_dns_upstream_nxdomain" }, check),
    ).toBe(false);
  }
});
