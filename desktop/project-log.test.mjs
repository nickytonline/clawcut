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
