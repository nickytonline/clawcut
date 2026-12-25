import { execFileSync } from "node:child_process";
import path from "node:path";
import { binary } from "./native.mjs";

const args = process.argv.slice(2);
const trial = args.includes("--trial");
const source = path.resolve(".clawcut/tmp", trial ? "trial-src" : "whisper.cpp-1.9.2");
const backends = new Set(["cpu", ...args.filter((arg) => arg !== "--trial")]);
for (const backend of backends) {
  const dir = path.dirname(binary(backend, trial));
  execFileSync(
    "cmake",
    [
      "-S",
      import.meta.dirname,
      "-B",
      dir,
      "-DWHISPER_SOURCE=" + source,
      "-DCLAWCUT_BACKEND=" + backend,
      "-DCMAKE_BUILD_TYPE=Release",
    ],
    { stdio: "inherit" },
  );
  execFileSync("cmake", ["--build", dir, "--config", "Release", "--parallel", "4"], {
    stdio: "inherit",
  });
}
