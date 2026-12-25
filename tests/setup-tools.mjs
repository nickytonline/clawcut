// Loaded only into the disposable setup test subprocess. A real executable
// path is resolved by findOpenShell, but no system Docker or installer runs.
import childProcess from "node:child_process";
import { appendFileSync, existsSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";

childProcess.execFileSync = (file, args) => {
  const name = path.basename(file, ".exe");
  appendFileSync("calls", [name, ...args].join(" ") + "\n");
  if (name === "curl") return Buffer.from("wrong-checksum");
  if (name === "docker") {
    if (args[0] === "info" && process.env.INFO === "0") return "Docker Engine";
    if (args[0] === "image" && process.env.IMAGES === "0") return "";
    if (args[0] === "build") return "";
  }
  if (name === "openshell") {
    if (args[3] === "list") return "";
    if (args[3] === "create" && !existsSync("fail-probe")) return "";
  }
  throw Error("Test command failed: " + name);
};
syncBuiltinESMExports();
