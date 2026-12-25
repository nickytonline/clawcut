import { adapterTarget } from "../desktop/mcp-adapter.mjs";
import { spawn } from "node:child_process";
import { Duplex } from "node:stream";
import path from "node:path";

export const nativeAdapter = adapterTarget({ development: true }).adapter;
export const nodeClient = {
  command: process.execPath,
  args: [path.resolve(import.meta.dirname, "../desktop/mcp-stdio.mjs")],
};
export const testClient = { command: nativeAdapter, args: [] };

// Use the compiled transport for per-request protocol tests as well.
export function rawClient(home) {
  const child = spawn(nativeAdapter, [], {
    env: { HOME: home },
    stdio: ["pipe", "pipe", "inherit"],
  });
  return Duplex.from({ readable: child.stdout, writable: child.stdin });
}
