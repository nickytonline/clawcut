import path from "node:path";
import { adapterTarget } from "./mcp-adapter.mjs";

export const product = path.resolve(
  import.meta.dirname,
  "..",
  "release",
  "Clawcut-" + process.platform + "-" + process.arch,
);
export const executable = path.join(
  product,
  {
    darwin: "Clawcut.app/Contents/MacOS/Clawcut",
    linux: "Clawcut",
    win32: "Clawcut.exe",
  }[process.platform],
);
export const helper = adapterTarget({ packaged: true, executable }).adapter;
