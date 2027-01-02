// Package only explicit native runtime inputs, then verify the relocated archive.
// FFmpeg tools and the platform UI libraries come from the operating system.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { bloodFiles, stageBlood } from "../desktop/package-blood-files.mjs";

const win = process.platform === "win32";
const name = "Clawcut-Blood-" + process.platform + "-" + process.arch;
const sha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const parent = path.resolve("release");
fs.mkdirSync(parent, { recursive: true });
const stage = fs.mkdtempSync(path.join(parent, "blood-stage-"));
const output = path.resolve("artifacts", name);
fs.mkdirSync(output, { recursive: true });
const archive = name + "-" + sha + ".tar.gz";
const file = path.join(output, archive);
const installed = fs.mkdtempSync(path.join(parent, "Blood install "));
const root = path.join(installed, name);
try {
  stageBlood(path.join(stage, name));
  execFileSync("tar", ["-czf", file, "-C", stage, name]);
} finally {
  fs.rmSync(stage, { recursive: true, force: true });
}
execFileSync("tar", ["-xzf", file, "-C", installed]);
const app = path.join(root, "app");
const expected = bloodFiles(process.platform);
assert.equal(expected.includes("out/libblood-atspi.so"), process.platform === "linux");
const actual = fs
  .readdirSync(app, { recursive: true })
  .filter((key) => fs.lstatSync(path.join(app, key)).isFile());
assert.deepEqual(actual.map((key) => key.split(path.sep).join("/")).sort(), expected.sort());
for (const relative of expected) {
  assert.ok(fs.readFileSync(path.join(app, relative)).equals(fs.readFileSync(relative)), relative);
  if (!win && /^out\/(Clawcut|clawcut-[a-z]+)$/.test(relative))
    fs.accessSync(path.join(app, relative), fs.constants.X_OK);
}
const executable =
  process.platform === "darwin" ? "Clawcut" : win ? "clawcut-native.exe" : "clawcut-native";
const help = execFileSync(path.join(app, "out", executable), ["--help"], {
  cwd: installed,
  env: { ...process.env, PATH: "" },
  encoding: "utf8",
  timeout: 15000,
});
assert.match(help, /--connect/);
const hash = createHash("sha256");
for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
fs.writeFileSync(file + ".sha256", hash.digest("hex") + "  " + archive + "\n");
if (process.env.GITHUB_OUTPUT) {
  fs.appendFileSync(process.env.GITHUB_OUTPUT, "name=" + name + "\nroot=" + app + "\n");
}
console.log("Verified " + file + " in " + app);
