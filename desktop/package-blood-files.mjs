// The allowlist is shared by the macOS app and the portable packages.
// Keep the editor and helpers together. The worker uses their parent as cwd.
import fs from "node:fs";
import path from "node:path";

export function bloodFiles(platform) {
  if (!["darwin", "win32", "linux"].includes(platform)) {
    throw Error("Unknown Blood target");
  }
  const suffix = platform === "win32" ? ".exe" : "";
  const editor = platform === "darwin" ? "Clawcut" : "clawcut-native" + suffix;
  return [
    "LICENSE",
    ...(platform === "darwin" ? ["out/icon.png"] : []),
    ...(platform === "linux" ? ["out/libblood-atspi.so"] : []),
    "blood/studio/LUCIDE-LICENSE",
    "out/icons.json",
    "out/icons.rgba",
    "out/skills.json",
    "out/entities.json",
    "out/suffixes.txt",
    "out/web.json",
    "out/render.json",
    "out/" + editor,
    ...["panels", "preview", "transcripts"].map((name) => "out/clawcut-" + name + suffix),
  ];
}

export function stageBlood(resources, platform = process.platform) {
  function copy(source, relative) {
    if (!fs.lstatSync(source).isFile()) {
      throw Error("Expected a regular file at " + source);
    }
    const dest = path.join(resources, relative);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(source, dest, fs.constants.COPYFILE_EXCL);
  }
  for (const source of bloodFiles(platform)) {
    copy(source, "app/" + source);
  }
  copy("desktop/blood-macos/licenses/Blood.txt", "Licenses/Blood.txt");
  copy("node_modules/tldts/LICENSE", "Licenses/tldts.txt");
  copy("node_modules/character-entities/license", "Licenses/character-entities.txt");
}
