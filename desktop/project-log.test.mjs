import { expect, it } from "vite-plus/test";
import { denial } from "./project-log.mjs";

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

it("keeps private exchanges out of default snapshots and evicts them with their event", async () => {
  const { projectLog } = await import("./project-log.mjs");
  const log = projectLog("session");
  const detail = { prompt: "Private question", response: "Private response" };
  log.record("OpenShell", "filesystem.denied", "Test removal blocked", {}, "warn", detail);
  const id = log.entries[0].detailId;
  expect(log.detail(id)).toEqual(detail);
  expect(log.snapshot(true, false)[0]).not.toHaveProperty("detail");
  expect(log.snapshot(true, true)[0].detail).toEqual(detail);
  expect(JSON.stringify(log.entries)).not.toContain("Private");
  log.entries.unshift(...Array.from({ length: 99 }, () => ({ event: "test" })));
  log.record("Clawcut", "project.saved", "Project saved");
  expect(log.detail(id)).toBeUndefined();
});
