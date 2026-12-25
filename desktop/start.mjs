import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { executable } from "./product.mjs";
import { python } from "./python.mjs";

if (!existsSync(executable)) {
  throw Error("Run npm run build before npm start.");
}
const child = spawn(executable, [], {
  env: { ...process.env, CLAWCUT_PYTHON: python },
  stdio: "inherit",
});
child.once("exit", (code) => {
  process.exitCode = code ?? 1;
});
