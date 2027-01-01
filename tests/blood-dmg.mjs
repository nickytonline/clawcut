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
  const display = execFileSync(
    "plutil",
    ["-extract", "CFBundleDisplayName", "raw", path.join(app, "Contents/Info.plist")],
    clean,
  );
  assert.equal(display.trim(), "Clawcut");
  assert.deepEqual(
    fs.readFileSync(path.join(resources, "Claw.icns")),
    fs.readFileSync("desktop/icons/icon.icns"),
  );
  assert.deepEqual(
    fs.readFileSync(path.join(resources, "app/out/icon.png")),
    fs.readFileSync("desktop/icons/icon.png"),
  );
  const icons = path.join(tmp, "Claw.iconset");
  execFileSync(
    "iconutil",
    ["-c", "iconset", path.join(resources, "Claw.icns"), "-o", icons],
    clean,
  );
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const name = `icon_${size}x${size}${scale === 2 ? "@2x" : ""}.png`;
      const image = fs.readFileSync(path.join(icons, name));
      assert.equal(image.readUInt32BE(16), size * scale);
      assert.equal(image.readUInt32BE(20), size * scale);
    }
  }
  assert.equal(fs.existsSync(path.join(resources, "app/out/clawcut-artwork")), false);
  assert.ok(fs.existsSync(path.join(resources, "Licenses/character-entities.txt")));
  const binaries = audit(app);
  assert.ok(binaries.includes(path.join(resources, "app/out/Clawcut")));
  for (const file of binaries) {
    execFileSync("codesign", ["--verify", "--strict", file]);
  }
  let bytes = 0;
  assert.deepEqual(fs.readdirSync(bin).sort(), ["ffmpeg", "ffplay", "ffprobe"]);
  for (const name of fs.readdirSync(resources, { recursive: true })) {
    assert.doesNotMatch(
      name,
      /(^|\/)(?:\.venv|\.env.*|\.clawcut|__pycache__|node_modules|node|electron|python[\d.]*|libpython.*|libtcl.*|libtk.*|PIL|.*\.pyc?|clawcut-mcp|mcp-adapter\.mjs|project\.json|.*\.sqlite|.*\.pt)$/i,
    );
    const file = path.join(resources, name);
    if (!fs.statSync(file).isFile()) continue;
    const data = fs.readFileSync(file);
    bytes += data.length;
    assert.ok(
      !data.includes(process.cwd()) && !data.includes(os.homedir()),
      `Build path in ${name}`,
    );
  }
  console.log(`Resources: ${bytes} bytes. DMG: ${fs.statSync(dmg).size} bytes.`);
}

function checkRuntime() {
  const launcher = path.join(app, "Contents/MacOS/Clawcut Blood");
  assert.match(execFileSync(launcher, ["--help"], clean), /--connect/);
  const out = path.join(resources, "app/out");
  const icons = JSON.parse(fs.readFileSync(path.join(out, "icons.json")));
  assert.ok(icons.length > 0);
  assert.equal(fs.statSync(path.join(out, "icons.rgba")).size, icons.length * 64 * 64 * 4);
  const entities = new Map(JSON.parse(fs.readFileSync(path.join(out, "entities.json"))));
  assert.equal(entities.size, 2231);
  assert.equal(entities.get("nbsp"), "\u00a0");
  assert.equal(entities.get("NotEqualTilde;"), "\u2242\u0338");
  assert.equal(entities.has("NotEqualTilde"), false);
  const panel = path.join(tmp, "panel.json");
  const card = path.join(tmp, "title.png");
  fs.writeFileSync(
    panel,
    JSON.stringify({
      op: "card",
      width: 1280,
      height: 720,
      clip: { card: "Flight analytics" },
      path: card,
    }),
  );
  execFileSync(path.join(out, "clawcut-panels"), [panel], clean);
  const png = fs.readFileSync(card);
  assert.equal(png.readUInt32BE(16), 1280);
  assert.equal(png.readUInt32BE(20), 720);
  assert.equal(fs.existsSync(path.join(resources, "app/desktop/studio-services.mjs")), false);
  assert.match(
    JSON.parse(fs.readFileSync(path.join(out, "render.json"))).policy,
    /network_policies: \{\}/,
  );
  assert.equal(fs.existsSync(path.join(resources, "app/desktop")), false);
  assert.equal(spawnSync(path.join(out, "Clawcut"), ["--agent-host"], clean).status, 2);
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
