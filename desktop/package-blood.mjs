// Development image only. The Electron package and archive have separate inputs and outputs.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { build } from "vite-plus";
import manifest from "../package.json" with { type: "json" };
import { python } from "./python.mjs";
import { audit, bundleMedia } from "./blood-macos/macho.mjs";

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

async function bundleEditor() {
  // The remaining optional OpenShell hosts run only on demand, with Node
  // supplied by the developer. Keep import.meta.dirname relative to desktop/.
  await build({
    configFile: false,
    envDir: false,
    logLevel: "warn",
    publicDir: false,
    ssr: { noExternal: true },
    build: {
      ssr: true,
      target: "node26",
      minify: true,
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
  for (const file of [
    "LICENSE",
    "blood/studio/LUCIDE-LICENSE",
    "out/icons.json",
    "out/icons.rgba",
    "out/skills.json",
    "out/entities.json",
    "out/clawcut-native",
    "out/clawcut-panels",
    "out/clawcut-preview",
    "out/clawcut-transcripts",
    "desktop/python.mjs",
    "desktop/sandbox/web-request.cjs",
    "desktop/sandbox/policy.yaml",
    "desktop/media-sandbox/policy.yaml",
    ...["assemble-video", "clean-opening", "extract-audio"].map(
      (skill) => `desktop/sandbox/skills/${skill}/SKILL.md`,
    ),
  ]) {
    copy(file, `app/${file}`);
  }
  copy("desktop/blood-macos/licenses/Blood.txt", "Licenses/Blood.txt");
  // The generated HTML entity table comes from the Python standard library.
  const license = execFileSync(python, [
    "-c",
    "import sysconfig; from pathlib import Path; print(Path(sysconfig.get_path('stdlib')) / 'LICENSE.txt')",
  ]);
  copy(license.toString().trim(), "Licenses/Python.txt");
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
  const { version } = manifest;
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
    execFileSync(
      "blood",
      [
        "--frozen",
        "build",
        "studio.main",
        "--release",
        "--opt",
        "s",
        "-o",
        "../out/clawcut-native",
      ],
      {
        cwd: "blood",
        stdio: "inherit",
      },
    );
  }
  await bundleEditor();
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
