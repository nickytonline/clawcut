import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const out = path.join(root, "out");
mkdirSync(out, { recursive: true });

function wasmLinker() {
  if (process.env.BLOOD_WASM_LD) {
    return process.env.BLOOD_WASM_LD;
  }
  if (spawnSync("wasm-ld", ["--version"]).status === 0) {
    return "wasm-ld";
  }
  // Rust also distributes LLVM's WebAssembly linker under its target sysroot.
  const result = spawnSync("rustc", ["--print", "target-libdir"], { encoding: "utf8" });
  if (result.status === 0) {
    const linker = path.resolve(
      result.stdout.trim(),
      "../bin/gcc-ld",
      process.platform === "win32" ? "wasm-ld.exe" : "wasm-ld",
    );
    if (existsSync(linker)) {
      return linker;
    }
  }
  throw Error("Install LLVM lld or set BLOOD_WASM_LD to the absolute path of wasm-ld.");
}

const env = { ...process.env, BLOOD_WASM_LD: wasmLinker() };
const options = { cwd: path.join(root, "blood"), stdio: "inherit", env };
const wasm = path.join(out, "clawcut.wasm");
execFileSync(
  "blood",
  ["build", "clawcut", "--emit", "cdylib", "--target", "wasm32-unknown-unknown", "-o", wasm],
  options,
);
// Both the sandboxed renderer and the desktop model need a synchronous module
// at startup, including file:// builds running without a server.
const bytes = readFileSync(wasm);
if (!WebAssembly.validate(bytes)) {
  throw Error("Invalid Blood module");
}
writeFileSync(
  path.join(out, "blood-bytes.js"),
  'export default "' + bytes.toString("base64") + '";\n',
);
writeFileSync(
  path.join(out, "blood-bytes.d.ts"),
  "declare const bytes: string; export default bytes;\n",
);

const suffix = { darwin: "dylib", win32: "dll", linux: "so" }[process.platform];
execFileSync(
  "blood",
  ["build", "clawcut", "--emit", "cdylib", "-o", path.join(out, "clawcut." + suffix)],
  options,
);

for (const worker of ["preview", "transcripts"]) {
  const binary = `clawcut-${worker}${process.platform === "win32" ? ".exe" : ""}`;
  execFileSync("blood", ["build", `${worker}.main`, "-o", path.join(out, binary)], options);
}
