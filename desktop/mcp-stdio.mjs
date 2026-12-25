#!/usr/bin/env node
// A client launches one adapter. Only MCP messages may go to stdout.
import { connectSocket, socketPath } from "./mcp-socket.mjs";

try {
  const socket = await connectSocket(await socketPath());
  socket.on("error", () => {
    process.exitCode = 1;
  });
  socket.on("close", () => {
    process.stdin.unpipe(socket);
    process.stdin.destroy();
  });
  process.stdout.on("error", () => socket.destroy());
  process.stdin.on("error", () => socket.destroy());
  process.stdin.pipe(socket).pipe(process.stdout);
} catch {
  process.stderr.write("Open Clawcut on this device under the same account before connecting.\n");
  process.exitCode = 1;
}
