// Exercise the native adapter on macOS. Other hosts can still run the editor
// protocol tests using the pre-existing Node adapter.
import path from "node:path";

export const nativeAdapter = path.resolve(import.meta.dirname, "../out/clawcut-mcp");
export const nodeClient = {
  command: process.execPath,
  args: [path.resolve(import.meta.dirname, "../desktop/mcp-stdio.mjs")],
};
export const testClient =
  process.platform === "darwin" ? { command: nativeAdapter, args: [] } : nodeClient;
