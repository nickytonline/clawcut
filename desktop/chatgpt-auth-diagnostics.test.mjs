import { spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vite-plus/test";
import { profileLauncher } from "./subscriptions.mjs";

it.runIf(process.platform === "darwin").each(["chatgpt", "copilot"])(
  "pins %s sign-in and its children to the mise Node even when another node is first",
  async (key) => {
    const directory = await mkdtemp(path.join(tmpdir(), "clawcut-launch-"));
    try {
      const desktop = path.join(directory, "desktop");
      await mkdir(desktop);
      const script = "connect-" + key + ".command";
      const launcher = path.join(desktop, script);
      await copyFile(new URL("./" + script, import.meta.url), launcher);
      await copyFile(
        new URL("./connect-subscription.command", import.meta.url),
        path.join(desktop, "connect-subscription.command"),
      );
      await writeFile(
        path.join(directory, "mise"),
        '#!/bin/sh\n[ "$*" = "which node" ] && echo "$PINNED_NODE"\n',
        { mode: 0o755 },
      );
      await writeFile(path.join(directory, "node"), "#!/bin/sh\nexit 42\n", { mode: 0o755 });
      await writeFile(
        path.join(desktop, "install-openclaw.mjs"),
        `
      import { execFileSync } from "node:child_process";
      console.log(process.execPath, process.env.CLAWCUT_LOG_LEVEL, process.argv[2]);
      execFileSync("node", ["-p", "process.execPath"], { stdio: "inherit" });
    `,
      );
      const result = spawnSync("/bin/zsh", ["-f", launcher, "--debug"], {
        env: { PATH: directory + ":/usr/bin:/bin", PINNED_NODE: process.execPath },
        encoding: "utf8",
      });
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout.trim()).toBe(
        `${process.execPath} ${key === "chatgpt" ? "debug" : "info"} --${key}-only\n${process.execPath}`,
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);

it.runIf(process.platform === "darwin")(
  "keeps Copilot device setup in the editor home when Terminal opens a fresh login shell",
  async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "cc login ' & "));
    const home = path.join(directory, "isolated $HOME");
    const desktop = path.join(directory, "desktop");
    try {
      await mkdir(home);
      await mkdir(desktop);
      for (const file of ["connect-copilot.command", "connect-subscription.command"]) {
        await copyFile(new URL("./" + file, import.meta.url), path.join(desktop, file));
      }
      await writeFile(
        path.join(desktop, "install-openclaw.mjs"),
        'import { homedir } from "node:os"; console.log(homedir(), process.argv[2]);',
      );
      await writeFile(path.join(directory, ".zlogin"), 'export PATH="$HOME:/usr/bin:/bin"\n');
      await writeFile(path.join(directory, "mise"), '#!/bin/sh\necho "$PINNED_NODE"\n', {
        mode: 0o755,
      });
      const launcher = await profileLauncher(path.join(desktop, "connect-copilot.command"), home);
      const result = spawnSync(launcher, [], {
        env: { HOME: directory, ZDOTDIR: directory, PINNED_NODE: process.execPath },
        encoding: "utf8",
      });
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout.trim()).toBe((await realpath(home)) + " --copilot-only");
      await expect(readFile(launcher)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);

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
    const status = path.join(directory, "clawcut-signin-result");
    for (const level of [undefined, "info", "debug", "warn", "trace"]) {
      await rm(status, { force: true });
      const before = await readFile(logfile, "utf8").catch(() => null);
      const result = spawnSync(process.execPath, ["--import", preload, "-e", simulate], {
        cwd: directory,
        env: level ? { CLAWCUT_LOG_LEVEL: level } : {},
        encoding: "utf8",
      });
      expect(result.status).toBe(0);
      expect(await readFile(status, "utf8")).toBe("certificate");
      const after = await readFile(logfile, "utf8").catch(() => null);
      if (level === "debug" || level === "trace") {
        for (const output of [result.stderr, after]) {
          expect(output).toContain('"level":20');
          expect(output).toContain(process.versions.openssl);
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
