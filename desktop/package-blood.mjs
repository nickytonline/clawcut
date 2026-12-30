// Development image only. The Electron package and archive have separate inputs and outputs.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { build } from "vite-plus";
import { python } from "./python.mjs";
import { audit, bundleMedia, relocatePillow } from "./blood-macos/macho.mjs";

if (process.platform !== "darwin" || process.arch !== "arm64") {
  throw Error("Build the Blood development DMG on an Apple Silicon Mac.");
}
const name = "Clawcut Blood";
const output = path.resolve("release/Clawcut-Blood-arm64.dmg");
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "blood-build-"));
const image = path.join(scratch, "image");
const app = path.join(image, `${name}.app`);
const contents = path.join(app, "Contents");
const resources = path.join(contents, "Resources");
const root = path.join(resources, "app");
const launcher = path.join(contents, "MacOS", name);

function copy(source, relative) {
  const dest = path.join(resources, relative);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(source, dest);
}

function bundlePython() {
  const info = execFileSync(python, [
    "-c",
    `import sys, json, PIL, tkinter, importlib.metadata
from pathlib import Path
assert sys.version_info[:2] == (3, 15) and tkinter.TkVersion == tkinter.TclVersion == 9.0
license = next(f for f in importlib.metadata.files("Pillow") if str(f).endswith("/licenses/LICENSE"))
print(json.dumps([sys.executable, sys.base_prefix, str(Path(PIL.__file__).parent), str(license.locate())]))`,
  ]);
  const [interpreter, prefix, pillow, license] = JSON.parse(info);
  copy(interpreter, "bin/python3");
  copy(license, "Licenses/Pillow.txt");
  copy(path.join(prefix, "lib/python3.15/LICENSE.txt"), "Licenses/Python.txt");
  const stdlib = "lib/python3.15";
  const exclude =
    /^(?:__pycache__|site-packages|test|tests|idlelib|ensurepip|venv|turtledemo|config-.+|_xxtest.*|_sysconfigdata_.*)$/;
  for (const [source, dest] of [
    [path.join(prefix, stdlib), stdlib],
    [pillow, `${stdlib}/site-packages/PIL`],
  ]) {
    fs.cpSync(source, path.join(resources, dest), {
      recursive: true,
      filter: (file) =>
        !exclude.test(path.basename(file)) &&
        (fs.lstatSync(file).isDirectory() || /\.(?:py|so|dylib)$/.test(file)),
    });
  }
  relocatePillow(path.join(resources, stdlib, "site-packages/PIL"));
  for (const lib of ["libtcl9.0.dylib", "libtcl9tk9.0.dylib"]) {
    copy(path.join(prefix, "lib", lib), `lib/${lib}`);
  }
  for (const lib of ["tcl9.0", "tk9.0"]) {
    fs.cpSync(path.join(prefix, "lib", lib), path.join(resources, "lib", lib), { recursive: true });
  }
  // Python also starts as a picker subprocess and as a script host for Node.
  // Never search the caller's cwd, user site, checkout or a project for modules.
  fs.writeFileSync(
    path.join(resources, "bin/python3._pth"),
    [
      `../${stdlib}`,
      `../${stdlib}/lib-dynload`,
      `../${stdlib}/site-packages`,
      "../app",
      "../app/backend",
      "",
    ].join("\n"),
  );
}

async function bundleEditor() {
  // Bundle just the two hosts' import graphs. Keep import.meta.dirname relative
  // to desktop/, and python.mjs's import.meta.main guard in its own module.
  await build({
    configFile: false,
    envDir: false,
    logLevel: "warn",
    publicDir: false,
    ssr: { noExternal: true },
    build: {
      ssr: true,
      target: "node26",
      outDir: root,
      emptyOutDir: false,
      license: { fileName: "Licenses/npm.md" },
      rolldownOptions: {
        input: [
          "desktop/studio-agent.mjs",
          "desktop/studio-services.mjs",
          "out/model.js",
          "out/blood-bytes.js",
        ],
        external: ["./python.mjs"],
        preserveEntrySignatures: "strict",
        output: {
          entryFileNames: (entry) => path.relative(process.cwd(), entry.facadeModuleId),
          chunkFileNames: "desktop/[hash].mjs",
        },
      },
    },
  });
  fs.writeFileSync(path.join(root, "package.json"), '{"type":"module"}\n');
  copy(process.execPath, "bin/node");
  copy(path.resolve(process.execPath, "../../LICENSE"), "Licenses/Node.txt");
  for (const file of [
    "LICENSE",
    "blood/studio/icons.json",
    "blood/studio/icons.png",
    "blood/studio/LUCIDE-LICENSE",
    "out/clawcut-native",
    "out/clawcut-preview",
    "out/clawcut-transcripts",
    "out/clawcut.dylib",
    "desktop/python.mjs",
    "desktop/sandbox/web-request.cjs",
    "desktop/sandbox/policy.yaml",
    "desktop/media-sandbox/policy.yaml",
    ...["assemble-video", "clean-opening", "extract-audio"].map(
      (skill) => `desktop/sandbox/skills/${skill}/SKILL.md`,
    ),
    ...[
      "animation",
      "blood_engine",
      "captions",
      "download_skill",
      "encoding",
      "media",
      "studio",
      "studio_audio",
      "studio_files",
      "transcription_control",
      "vision",
      "web_document",
    ].map((module) => `backend/${module}.py`),
  ]) {
    copy(file, `app/${file}`);
  }
  for (const license of ["Blood", "Tcl", "Tk"]) {
    copy(`desktop/blood-macos/licenses/${license}.txt`, `Licenses/${license}.txt`);
  }
}

function sign(file) {
  execFileSync("codesign", ["--force", "--sign", "-", file], { stdio: "pipe" });
}

function signBundle() {
  fs.mkdirSync(path.dirname(launcher), { recursive: true });
  execFileSync("clang", [
    "-arch",
    "arm64",
    "-mmacosx-version-min=15.0",
    "-framework",
    "Foundation",
    "desktop/blood-macos/launcher.m",
    "-o",
    launcher,
  ]);
  const png = path.join(scratch, "claw.png");
  execFileSync("sips", ["-s", "format", "png", "-Z", "880", "public/claw.svg", "--out", png]);
  execFileSync(python, [
    "-c",
    `from PIL import Image
import sys
icon = Image.new("RGBA", (1024, 1024))
claw = Image.open(sys.argv[1])
icon.paste(claw, ((1024-claw.width)//2, (1024-claw.height)//2))
icon.save(sys.argv[2])`,
    png,
    path.join(resources, "Claw.icns"),
  ]);
  const code = audit(app);
  // Target the machine that actually runs the installed smoke checks. Some
  // Homebrew codecs specify a later minor release than the host running them.
  const minimum = execFileSync("sw_vers", ["-productVersion"], { encoding: "utf8" }).trim();
  const { version } = JSON.parse(fs.readFileSync("package.json"));
  const plist = path.join(contents, "Info.plist");
  fs.writeFileSync(
    plist,
    JSON.stringify({
      CFBundleExecutable: name,
      CFBundleIdentifier: "com.clawcut.blood",
      CFBundleName: name,
      CFBundleIconFile: "Claw.icns",
      CFBundlePackageType: "APPL",
      CFBundleShortVersionString: version,
      CFBundleVersion: version,
      LSMinimumSystemVersion: minimum,
      NSHighResolutionCapable: true,
    }),
  );
  execFileSync("plutil", ["-convert", "xml1", plist]);
  for (const file of code) {
    if (file !== launcher) {
      sign(file);
    }
  }
  sign(app);
  execFileSync("codesign", ["--verify", "--deep", "--strict", app]);
  process.stdout.write(`Signed ${code.length} Mach-O files on macOS ${minimum}.\n`);
}

try {
  if (!process.argv.includes("--reuse-window")) {
    execFileSync("blood", ["--frozen", "build", "studio.main", "-o", "../out/clawcut-native"], {
      cwd: "blood",
      stdio: "inherit",
    });
  }
  await bundleEditor();
  bundlePython();
  bundleMedia(resources);
  signBundle();
  fs.symlinkSync("/Applications", path.join(image, "Applications"));
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.rmSync(output + ".sha256", { force: true });
  execFileSync(
    "hdiutil",
    ["create", "-ov", "-format", "UDZO", "-volname", name, "-srcfolder", image, output],
    { stdio: "inherit" },
  );
} finally {
  fs.rmSync(scratch, { recursive: true, force: true });
}
