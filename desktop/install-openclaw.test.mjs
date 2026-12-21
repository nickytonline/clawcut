import { spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vite-plus/test";
import { agentImage, mediaImage } from "./openshell-config.mjs";

async function fixture(test) {
  const root = await mkdtemp(path.join(tmpdir(), "clawcut-setup-"));
  test.onTestFinished(() => rm(root, { recursive: true, force: true }));
  const desktop = path.join(root, "desktop");
  await mkdir(desktop);
  for (const file of ["install-openclaw.mjs", "openshell-config.mjs"]) {
    await copyFile(path.join(import.meta.dirname, file), path.join(desktop, file));
  }
  await writeFile(path.join(root, "calls"), "");
  for (const [name, script] of [
    ["docker", 'case "$1" in info) exit "$INFO";; image) exit "$IMAGES";; build) exit 0;; esac'],
    ["openshell", 'case "$4" in list) exit 0;; create) [ ! -f fail-probe ];; esac'],
    ["curl", "echo wrong-checksum"],
  ]) {
    await writeFile(
      path.join(root, name),
      '#!/bin/sh\necho "' + name + ' $*" >> calls\n' + script,
      {
        mode: 0o755,
      },
    );
  }
  return {
    root,
    calls: () => readFile(path.join(root, "calls"), "utf8"),
    run: (mode, env = {}) => {
      return spawnSync(
        process.execPath,
        ["desktop/install-openclaw.mjs", ...(mode ? [mode] : [])],
        {
          cwd: root,
          encoding: "utf8",
          env: { PATH: root, INFO: "0", IMAGES: "0", ...env },
        },
      );
    },
  };
}

it("checks development once and requires a live sandbox on every build without rebuilding images", async (test) => {
  const { run, calls, root } = await fixture(test);
  expect(run("--dev").status).toBe(0);
  const initial = await calls();
  expect(initial).toContain("docker image inspect " + mediaImage + " " + agentImage);
  expect(initial).toContain("sandbox create --no-tty --no-keep --no-auto-providers");
  expect(initial).not.toContain("docker build");
  expect(run("--dev").status).toBe(0);
  expect(await calls()).toBe(initial);
  expect(run("--build", { CI: "true" }).status).toBe(0);
  await writeFile(path.join(root, "fail-probe"), "");
  const failure = run("--build");
  expect(failure.status).toBe(1);
  expect(failure.stderr).toContain("test sandbox");
});

it("lets development continue without Docker but fails a build with a repair command", async (test) => {
  const { run, calls } = await fixture(test);
  expect(run("--dev", { INFO: "1" }).status).toBe(0);
  const failure = run("--build", { INFO: "1" });
  expect(failure.status).toBe(1);
  expect(failure.stderr).toContain("Start Docker");
  expect(failure.stderr).toContain("npm run setup:openclaw");
  expect(await calls()).not.toContain("openshell ");
});

it("does not install unattended or let a development skip bypass missing build images", async (test) => {
  const { run, calls } = await fixture(test);
  expect(run("--dev", { IMAGES: "1" }).status).toBe(0);
  expect(run("--build", { IMAGES: "1" }).status).toBe(1);
  expect(await calls()).not.toContain("docker build");
  expect(run().status).toBe(0);
  expect(await calls()).toContain("docker build --tag " + mediaImage);
  expect(await calls()).toContain("docker build --tag " + agentImage);
});

it("respects a broken explicit CLI path and rejects a remote gateway before installation", async (test) => {
  const { root, run, calls } = await fixture(test);
  await writeFile(path.join(root, ".env.local"), "CLAWCUT_OPENSHELL=./missing");
  expect(run("--build").stderr).toContain("CLAWCUT_OPENSHELL");
  expect(run("--build", { CLAWCUT_OPENSHELL_GATEWAY: "https://example.com:1234" }).status).toBe(1);
  expect(await calls()).not.toMatch(/curl|docker build|openshell /);
});

it.runIf(process.platform === "darwin" && process.arch === "arm64")(
  "refuses a changed OpenShell installer before executing it",
  async (test) => {
    const { root, run } = await fixture(test);
    await rm(path.join(root, "openshell"));
    const result = run();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("checksum mismatch");
  },
);
