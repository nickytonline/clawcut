import { expect, it } from "vite-plus/test";
import { denial, projectLog } from "./project-log.mjs";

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
  const detail = { prompt: "Private question", response: "Private response" };
  log.record("Clawcut", "request.completed", "Answer returned", {}, "warn", detail);
  const id = log.entries[0].detailId;
  expect(log.detail(id)).toEqual(detail);
  expect(log.snapshot(false, false)[0]).not.toHaveProperty("detail");
  expect(log.snapshot(false, true)[0].detail).toEqual(detail);
  expect(JSON.stringify(log.entries)).not.toContain("Private");
  log.entries.unshift(...Array.from({ length: 99 }, () => ({ event: "test" })));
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
  expect(stream.lines.filter((row) => row.denied)).toEqual([{ line, denied: true }]);
  expect(log.snapshot(false, true)).toEqual([]);
  active.close();
  expect(stream.live).toBe(false);
});
