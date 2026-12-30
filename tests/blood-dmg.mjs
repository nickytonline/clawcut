// Verify a relocated copy with the disk ejected. Only the test harness has
// access to the checkout's Python packages and reference MCP catalog.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { audit } from "../desktop/blood-macos/macho.mjs";
import { python } from "../desktop/python.mjs";

const dmg = path.resolve("release/Clawcut-Blood-arm64.dmg");
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "Blood install ")));
const volume = path.join(tmp, "Mount");
const app = path.join(tmp, "Installed Apps/Clawcut Blood.app");
const resources = path.join(app, "Contents/Resources");
const bin = path.join(resources, "bin");
const env = { HOME: tmp, PATH: "/usr/bin:/bin:/usr/sbin:/sbin", SDL_AUDIODRIVER: "dummy" };
const clean = { cwd: tmp, env, timeout: 15000, encoding: "utf8" };

function install() {
  execFileSync("hdiutil", ["verify", dmg]);
  execFileSync("hdiutil", ["attach", "-readonly", "-nobrowse", "-mountpoint", volume, dmg]);
  try {
    assert.equal(fs.readlinkSync(path.join(volume, "Applications")), "/Applications");
    execFileSync("ditto", [path.join(volume, path.basename(app)), app]);
  } finally {
    execFileSync("hdiutil", ["detach", volume]);
  }
}

function verifySignature() {
  execFileSync("codesign", ["--verify", "--deep", "--strict", app]);
}

function checkContents() {
  const id = execFileSync(
    "plutil",
    ["-extract", "CFBundleIdentifier", "raw", path.join(app, "Contents/Info.plist")],
    clean,
  );
  assert.equal(id.trim(), "com.clawcut.blood");
  for (const file of audit(app)) {
    execFileSync("codesign", ["--verify", "--strict", file]);
  }
  for (const name of fs.readdirSync(resources, { recursive: true })) {
    assert.doesNotMatch(
      name,
      /(^|\/)(?:\.venv|\.env.*|\.clawcut|__pycache__|node_modules|electron|clawcut-mcp|mcp-adapter\.mjs|project\.json|.*\.sqlite|.*\.pt)$/i,
    );
    const file = path.join(resources, name);
    if (!fs.statSync(file).isFile()) continue;
    const data = fs.readFileSync(file);
    assert.ok(
      !data.includes(process.cwd()) && !data.includes(os.homedir()),
      `Build path in ${name}`,
    );
  }
}

function checkRuntime() {
  const launcher = path.join(app, "Contents/MacOS/Clawcut Blood");
  assert.match(execFileSync(launcher, ["--help"], clean), /--connect/);
  const interpreter = path.join(bin, "python3");
  execFileSync(
    interpreter,
    [
      "-B",
      "-c",
      `
import sys, tkinter
from pathlib import Path
from backend import studio, blood_engine
from PIL import ImageFont, _webp
base = Path(sys.executable).parent.parent
assert sys.flags.isolated and all(Path(p).is_relative_to(base) for p in sys.path)
assert Path(tkinter.Tcl().eval("info library")).resolve().is_relative_to(base)
blood_engine.runtime()
studio.icons(Path.cwd())
`,
    ],
    clean,
  );
  for (const host of ["studio-agent", "studio-services"]) {
    execFileSync(path.join(bin, "node"), [path.join(resources, `app/desktop/${host}.mjs`)], {
      ...clean,
      input: "",
      env: {
        ...env,
        CLAWCUT_PYTHON: interpreter,
        CLAWCUT_PROJECT: tmp,
        CLAWCUT_STUDIO_HOME: tmp,
        CLAWCUT_SESSION: tmp,
        CLAWCUT_AGENT_MODEL: "offline",
      },
    });
  }
  for (const tool of ["ffmpeg", "ffprobe"]) {
    execFileSync(path.join(bin, tool), ["-version"], clean);
  }
  const play = spawnSync(
    path.join(bin, "ffplay"),
    ["-v", "error", "-autoexit", "-nodisp", "-f", "lavfi", "-i", "anullsrc=d=0.2"],
    { ...clean, env: { ...env, DYLD_PRINT_LIBRARIES: "1" } },
  );
  assert.equal(play.status, 0, play.error?.message ?? play.stderr);
  assert.doesNotMatch(play.stderr, /\/(?:Cellar|opt\/homebrew)\//);
  const sdl = path.join(resources, "lib/media/libSDL3.dylib");
  if (fs.existsSync(sdl)) assert.ok(play.stderr.includes(sdl), "ffplay must load bundled SDL3");
}

try {
  install();
  verifySignature();
  checkContents();
  checkRuntime();
  const harness = { ...env, CLAWCUT_BLOOD_APP: app };
  execFileSync(process.execPath, ["--test", path.resolve("tests/studio-contract.mjs")], {
    cwd: tmp,
    env: harness,
    stdio: "inherit",
  });
  if (process.argv.includes("--window")) {
    execFileSync(python, ["-m", "tests.studio_smoke"], {
      cwd: tmp,
      stdio: "inherit",
      timeout: 300000,
      env: { ...harness, PYTHONPATH: process.cwd(), PATH: `${bin}:${env.PATH}` },
    });
  }
  verifySignature();
  const hash = createHash("sha256").update(fs.readFileSync(dmg)).digest("hex");
  fs.writeFileSync(`${dmg}.sha256`, `${hash}  ${path.basename(dmg)}\n`);
  console.log(`Verified ${path.basename(dmg)}: ${hash}`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
