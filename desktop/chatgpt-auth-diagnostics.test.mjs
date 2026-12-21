import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vite-plus/test";

// Exercise the same preload as the login CLI, without a browser or network.
const simulate = `
  const { channel } = require("node:diagnostics_channel");
  const request = {
    origin: "https://auth.openai.com",
    path: "/api/accounts/oauth/token?code=PRIVATE",
    headers: "Bearer PRIVATE",
    body: "PRIVATE",
  };
  channel("undici:request:create").publish({ request });
  channel("undici:request:error").publish({
    request,
    error: new Error("PRIVATE", { cause: { code: "UNABLE_TO_GET_ISSUER_CERT_LOCALLY" } }),
  });
`;

it("reports a safe sign-in failure at every level and saves details only in debug mode", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "clawcut-auth-"));
  try {
    const preload = new URL("./chatgpt-auth-diagnostics.mjs", import.meta.url).href;
    const logfile = path.join(directory, "chatgpt-signin.log");
    const status = path.join(directory, "clawcut-signin-error");
    for (const level of ["info", "debug", "warn", "trace"]) {
      await rm(status, { force: true });
      const before = await readFile(logfile, "utf8").catch(() => null);
      const result = spawnSync(process.execPath, ["--import", preload, "-e", simulate], {
        cwd: directory,
        env: { CLAWCUT_LOG_LEVEL: level },
        encoding: "utf8",
      });
      expect(result.status).toBe(0);
      expect(await readFile(status, "utf8")).toBe("certificate");
      const after = await readFile(logfile, "utf8").catch(() => null);
      if (level === "debug" || level === "trace") {
        for (const output of [result.stderr, after]) {
          expect(output).toContain('"level":20');
          expect(output).toContain("token exchange");
          expect(output).toContain("UNABLE_TO_GET_ISSUER_CERT_LOCALLY");
          expect(output).not.toContain("PRIVATE");
        }
      } else {
        expect(result.stderr).toBe("");
        expect(after).toBe(before);
      }
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
