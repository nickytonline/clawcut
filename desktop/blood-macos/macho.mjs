import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

function inspect(file) {
  // Read load commands, not the dylib's own LC_ID_DYLIB or build-time strings.
  const text = execFileSync("otool", ["-arch", "arm64", "-l", file], { encoding: "utf8" });
  const libraries = [];
  const rpaths = [];
  for (const command of text.split("Load command ")) {
    const name = command.match(/^\s+(?:name|path) (.+) \(offset /m)?.[1];
    if (/cmd LC_(?:LOAD(?:_WEAK)?|REEXPORT|LOAD_UPWARD)_DYLIB/.test(command)) {
      libraries.push(name);
    } else if (command.includes("cmd LC_RPATH")) {
      rpaths.push(name);
    }
  }
  if (!/cmd LC_(?:BUILD_VERSION|VERSION_MIN_MACOSX)/.test(text)) {
    throw Error(`Missing arm64 deployment target: ${file}`);
  }
  return { libraries, rpaths };
}

const system = (name) => name.startsWith("/usr/lib/") || name.startsWith("/System/Library/");

export function relocatePillow(pillow) {
  // Wheel libraries link to each other through @loader_path, but some carry
  // the wheel builder's absolute search path and /DLC install names.
  const dir = path.join(pillow, ".dylibs");
  const files = [...fs.globSync("*.so", { cwd: pillow })].map((f) => path.join(pillow, f));
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith(".dylib")) {
      continue;
    }
    const file = path.join(dir, name);
    files.push(file);
    const remove = inspect(file).rpaths.flatMap((p) => ["-delete_rpath", p]);
    execFileSync("install_name_tool", ["-id", `@loader_path/${name}`, ...remove, file], {
      stdio: "pipe",
    });
  }
  // Wheel debug symbols can embed the CI checkout and builder's home directory.
  execFileSync("strip", ["-S", "-x", ...files], { stdio: "pipe" });
}

function notices(keg, destination) {
  const name = path.basename(path.dirname(keg));
  const dir = path.join(destination, `${name}-${path.basename(keg)}`);
  const files = fs
    .readdirSync(keg)
    .filter((file) => /^(?:LICENSE|COPYING|NOTICE|AUTHORS)/i.test(file));
  if (!files.length) {
    throw Error(`Missing Homebrew license: ${name}`);
  }
  fs.mkdirSync(dir, { recursive: true });
  for (const file of files) {
    fs.copyFileSync(path.join(keg, file), path.join(dir, file));
  }
  // Keep the exact upstream source location, revision, patches and build flags.
  fs.copyFileSync(path.join(keg, ".brew", `${name}.rb`), path.join(dir, "source-formula.txt"));
}

export function bundleMedia(resources) {
  const brew = execFileSync("brew", ["--prefix"], { encoding: "utf8" }).trim();
  const cellar = fs.realpathSync(path.join(brew, "Cellar"));
  const bin = path.join(brew, "opt/ffmpeg/bin");
  const version = execFileSync(path.join(bin, "ffmpeg"), ["-version"], { encoding: "utf8" });
  if (version.includes("--enable-nonfree") || !version.includes("--enable-libx264")) {
    throw Error("Use the redistributable Homebrew ffmpeg formula with libx264.");
  }
  const media = path.join(resources, "lib/media");
  fs.mkdirSync(media, { recursive: true });
  const copied = new Map();
  const kegs = new Set();
  function install(source, dest) {
    const file = fs.realpathSync(source);
    if (copied.has(dest)) {
      if (copied.get(dest) !== file) {
        throw Error(`Conflicting libraries: ${dest}`);
      }
      return;
    }
    if (!file.startsWith(cellar + "/")) {
      throw Error(`Unexpected media dependency: ${file}`);
    }
    copied.set(dest, file);
    const [formula, version] = path.relative(cellar, file).split("/");
    kegs.add(path.join(cellar, formula, version));
    fs.copyFileSync(file, dest);
    fs.chmodSync(dest, 0o755);
    // Every linked library below gets a direct loader-relative path. Leaving
    // Homebrew's search paths in place can also redirect a later dlopen.
    const { libraries, rpaths } = inspect(file);
    const changes = rpaths.flatMap((dir) => ["-delete_rpath", dir]);
    if (dest.endsWith(".dylib")) {
      changes.push("-id", `@loader_path/${path.basename(dest)}`);
    }
    for (const dependency of libraries) {
      if (system(dependency)) {
        continue;
      }
      if (!path.isAbsolute(dependency)) {
        throw Error(`Unsupported Homebrew link: ${dependency}`);
      }
      const target = path.join(media, path.basename(dependency));
      install(dependency, target);
      changes.push(
        "-change",
        dependency,
        `@loader_path/${path.relative(path.dirname(dest), target)}`,
      );
    }
    if (changes.length) {
      execFileSync("install_name_tool", [...changes, dest], { stdio: "pipe" });
    }
  }
  for (const tool of ["ffmpeg", "ffprobe", "ffplay"]) {
    install(path.join(bin, tool), path.join(resources, "bin", tool));
  }
  // sdl2-compat uses dlopen("@loader_path/libSDL3.dylib"), invisible to otool.
  if ([...kegs].some((keg) => keg.includes("/sdl2-compat/"))) {
    install(path.join(brew, "opt/sdl3/lib/libSDL3.dylib"), path.join(media, "libSDL3.dylib"));
  }
  for (const keg of kegs) {
    notices(keg, path.join(resources, "Licenses/media"));
  }
}

export function audit(app) {
  const contents = path.join(app, "Contents");
  const code = [];
  for (const item of fs.readdirSync(contents, { recursive: true, withFileTypes: true })) {
    const file = path.join(item.parentPath, item.name);
    if (item.isSymbolicLink()) {
      throw Error(`Unexpected bundle link: ${file}`);
    }
    if (!item.isFile()) {
      continue;
    }
    if (!/\.(?:so|dylib)$/.test(file) && !/\/MacOS\/|\/bin\/[^/.]+$|\/out\/clawcut-/.test(file)) {
      continue;
    }
    const { libraries, rpaths } = inspect(file);
    code.push(file);
    const local = (name) => {
      if (!/^@(loader|executable)_path\//.test(name)) {
        throw Error(`External path in ${file}: ${name}`);
      }
      const target = path.resolve(path.dirname(file), name.slice(name.indexOf("/") + 1));
      if (!target.startsWith(contents + "/")) {
        throw Error(`Link outside app: ${target}`);
      }
      return target;
    };
    const search = rpaths.map(local);
    for (const name of libraries) {
      if (system(name)) {
        continue;
      }
      const paths = name.startsWith("@rpath/")
        ? search.map((dir) => path.join(dir, name.slice(7)))
        : [local(name)];
      if (
        !paths.some(
          (p) =>
            p.startsWith(contents + "/") && fs.statSync(p, { throwIfNoEntry: false })?.isFile(),
        )
      ) {
        throw Error(`Unresolved library in ${file}: ${name}`);
      }
    }
  }
  return code;
}
