import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vite-plus/test";
import { logFiles } from "./log-files.mjs";
import { projectLog } from "./project-log.mjs";

async function directory(test) {
  const root = await fs.mkdtemp(path.join(tmpdir(), "clawcut-archive-"));
  try {
    await test(root);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

it("keeps full, separate archives when views roll over or clear and omits private details", async () => {
  await directory(async (root) => {
    const files = logFiles(root);
    const log = projectLog("session", undefined, files);
    const stream = log.startStream("clawcut-abcdef12345");
    for (let i = 0; i < 201; i++) {
      log.record("Clawcut", "request.started", "Prompt received", {}, "info", {
        prompt: "private prompt " + i,
      });
      stream.append("sandbox output " + i);
    }
    expect(log.entries).toHaveLength(200);
    expect(log.openShell().lines).toHaveLength(200);
    log.clearThrough(log.entries[0]);
    stream.append("x".repeat(8500));
    await files.flush();
    expect(files.failed).toBe(false);
    const names = await fs.readdir(root);
    expect(names).toHaveLength(2);
    const structured = path.join(
      root,
      names.find((name) => name.endsWith(".jsonl")),
    );
    const data = await fs.readFile(structured, "utf8");
    expect(data).not.toContain("private prompt");
    expect(data).not.toContain("sandbox output");
    expect(
      data
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
    ).toHaveLength(201);
    if (process.platform === "win32") {
      // NTFS inherits the profile directory's ACL. POSIX mode bits on Windows
      // only reflect the read-only attribute and cannot prove private access.
      const grants = execFileSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `$acl = [System.IO.File]::GetAccessControl($env:LOG_FILE)
           $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
           $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]) |
             Where-Object { $_.AccessControlType -eq 'Allow' } |
             ForEach-Object { $_.IdentityReference.Value -replace [regex]::Escape($sid), 'current' }`,
        ],
        { env: { ...process.env, LOG_FILE: structured }, encoding: "utf8" },
      )
        .trim()
        .split(/\r?\n/);
      expect(grants).toContain("current");
      // Everyone, Authenticated Users and BUILTIN\Users.
      for (const group of ["S-1-1-0", "S-1-5-11", "S-1-5-32-545"]) {
        expect(grants).not.toContain(group);
      }
    } else {
      expect((await fs.stat(structured)).mode & 0o077).toBe(0);
    }
    const raw = await fs.readFile(
      path.join(
        root,
        names.find((name) => name.endsWith(".log")),
      ),
      "utf8",
    );
    expect(raw).toContain("sandbox output 0\n");
    expect(raw).toContain("x".repeat(8500));
    expect(raw).not.toContain("private prompt");
  });
});

it("applies Pino level changes to the open project and its archive", async () => {
  await directory(async (root) => {
    const files = logFiles(root);
    const log = projectLog("session", undefined, files);
    log.record("Clawcut", "hidden", "Default threshold", {}, "debug");
    files.logger.level = "debug";
    log.record("Clawcut", "visible", "Debug enabled", {}, "debug");
    files.logger.level = "silent";
    log.record("Clawcut", "muted", "Muted", {}, "error");
    await files.flush();
    expect(log.entries.map((row) => row.event)).toEqual(["visible"]);
    const [name] = await fs.readdir(root);
    expect(JSON.parse(await fs.readFile(path.join(root, name), "utf8"))).toMatchObject({
      level: 20,
      event: "visible",
    });
  });
});

it("appends across launches, rolls on size and local midnight, and keeps old files by default", async () => {
  await directory(async (root) => {
    let date = new Date(2026, 11, 19, 23, 59);
    const settings = { maxBytes: 10, now: () => date, retentionDays: "" };
    const sandbox = "clawcut-abcdef12345";
    const first = logFiles(root, settings);
    first.sandboxLine(sandbox, "one");
    await first.flush();
    const next = logFiles(root, settings);
    next.sandboxLine(sandbox, "two");
    next.sandboxLine(sandbox, "three");
    date = new Date(2026, 11, 20);
    next.sandboxLine(sandbox, "four");
    await next.flush();
    const files = (await fs.readdir(root)).sort();
    expect(files).toEqual(
      ["2026-12-19-000001", "2026-12-19-000002", "2026-12-20-000001"].map(
        (name) => "openshell-" + sandbox + "-" + name + ".log",
      ),
    );
    expect(await fs.readFile(path.join(root, files[0]), "utf8")).toBe("one\ntwo\n");
  });
});

it("only expires old managed files after retention is enabled", async () => {
  await directory(async (root) => {
    const old = "clawcut-2020-01-01-000001.jsonl";
    const other = "user-export.json";
    for (const name of [old, other]) {
      const file = path.join(root, name);
      await fs.writeFile(file, "previous");
      await fs.utimes(file, new Date(2020, 0, 1), new Date(2020, 0, 1));
    }
    for (const retentionDays of ["", "-1", "0", "30"]) {
      const files = logFiles(root, { retentionDays });
      files.logger.info({ event: "test" });
      await files.flush();
      expect((await fs.readdir(root)).includes(old)).toBe(retentionDays !== "30");
      expect(await fs.readFile(path.join(root, other), "utf8")).toBe("previous");
    }
  });
});

it("keeps the live view usable when the archive cannot be written", async () => {
  await directory(async (root) => {
    const file = path.join(root, "blocked");
    await fs.writeFile(file, "existing");
    const files = logFiles(file);
    const log = projectLog("session", undefined, files);
    log.record("Clawcut", "project.saved", "Saved");
    await files.flush();
    expect(files.failed).toBe(true);
    expect(log.entries[0].event).toBe("project.saved");
    expect(await fs.readFile(file, "utf8")).toBe("existing");
  });
});
