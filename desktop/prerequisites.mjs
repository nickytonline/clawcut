import { spawnSync } from "node:child_process";
import { python } from "./python.mjs";

const install = {
  darwin: "brew install mise ffmpeg",
  linux: "install mise and FFmpeg (on Ubuntu, sudo apt install ffmpeg)",
  win32: "install mise and FFmpeg with winget (jdx.mise and Gyan.FFmpeg), then reopen PowerShell",
}[process.platform];
function check(command, args, repair, cwd) {
  const result = spawnSync(command, args, { cwd, encoding: "utf8", windowsHide: true });
  if (result.status !== 0) {
    throw Error(command + " failed. " + repair + "\n" + (result.error?.message ?? result.stderr));
  }
  return result.stdout;
}
const media = "Make sure ffmpeg and ffprobe are on PATH. To install, " + install + ".";
const encoders = check("ffmpeg", ["-hide_banner", "-encoders"], media);
check("ffprobe", ["-version"], media);
for (const codec of ["libx264", "libmp3lame", "aac"]) {
  if (!encoders.split("\n").some((line) => line.trim().split(/\s+/)[1] === codec)) {
    throw Error("Use an FFmpeg build with the " + codec + " encoder and put it first on PATH.");
  }
}
const setup =
  process.platform === "win32" ? String.raw`.\setup.ps1 -InstallOnly` : "./setup --install-only";
check(
  python,
  ["-c", "import sys; from PIL import Image; assert sys.version_info[:2] == (3, 15)"],
  "Install Python 3.15 and Pillow with " + setup + ".",
);
if (!process.argv.includes("--runtime")) {
  check(
    "blood",
    ["--version"],
    "Install Blood 0.0.30 and run blood pkg fetch in blood/.",
    new URL("../blood/", import.meta.url),
  );
  if (process.platform === "win32") {
    check("go", ["version"], "Run mise install and retry with mise exec -- npm run build.");
  }
  await import("electron");
}
