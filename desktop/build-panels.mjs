// Only building the graphical editor requires the platform SDK. Headless
// engine builds and the Electron reference can run without the GTK headers.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";

const out = path.resolve(import.meta.dirname, "../out");
mkdirSync(out, { recursive: true });
const binary = path.join(out, "clawcut-panels");
const build = (command, args) =>
  execFileSync(command, args, { cwd: import.meta.dirname, stdio: "inherit" });
if (process.platform === "darwin") {
  build("clang", [
    "-Os",
    "-fobjc-arc",
    "-framework",
    "AppKit",
    "-framework",
    "UniformTypeIdentifiers",
    "blood-macos/panels.m",
    "-o",
    binary,
  ]);
} else if (process.platform === "linux") {
  const flags = spawnSync("pkg-config", ["--cflags", "--libs", "gtk+-3.0", "json-c"], {
    encoding: "utf8",
  });
  if (flags.status === 0) {
    build("cc", [
      "-Os",
      "blood-linux/panels.c",
      "-o",
      binary,
      ...flags.stdout.trim().split(/\s+/),
      "-lm",
    ]);
    build("sh", ["../blood/pkg/atspi/build.sh", out]);
  } else {
    const message =
      "Install pkg-config, libgtk-3-dev and libjson-c-dev for Blood dialogs and title cards.";
    if (import.meta.main) {
      throw Error(message);
    }
    process.stderr.write(message + "\n");
  }
} else if (process.platform === "win32") {
  const compiler = path.join(
    process.env.SystemRoot,
    "Microsoft.NET/Framework64/v4.0.30319/csc.exe",
  );
  build(compiler, [
    "/nologo",
    "/optimize+",
    "/target:winexe",
    `/out:${binary}.exe`,
    "/reference:System.Drawing.dll",
    "/reference:System.Windows.Forms.dll",
    "/reference:Microsoft.VisualBasic.dll",
    "/reference:System.Runtime.Serialization.dll",
    path.join("blood-windows", "Panels.cs"),
  ]);
}
