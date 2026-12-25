import { adapterTarget } from "../desktop/mcp-adapter.mjs";
import path from "node:path";

export const nativeAdapter = adapterTarget({ development: true }).adapter;
export const nodeClient = {
  command: process.execPath,
  args: [path.resolve(import.meta.dirname, "../desktop/mcp-stdio.mjs")],
};
export const testClient = { command: nativeAdapter, args: [] };
