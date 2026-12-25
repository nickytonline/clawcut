import fs from "node:fs/promises";
import { once } from "node:events";
import { tmpdir } from "node:os";
import path from "node:path";
import { ReadBuffer } from "@modelcontextprotocol/sdk/shared/stdio.js";
import { expect, it, vi } from "vite-plus/test";
import { listenEditor } from "./editor-mcp.mjs";
import { LineBuffer } from "./line-buffer.mjs";
import { connectSocket, socketPath } from "./mcp-socket.mjs";

const line = (id, text = "") =>
  JSON.stringify({ jsonrpc: "2.0", id, method: "ping", params: { text } });

// Drain after each chunk the way the SDK transport does.
function receive(buffer, chunks) {
  const seen = [];
  for (const chunk of chunks) {
    try {
      buffer.append(chunk);
    } catch (error) {
      seen.push(["rejected", error.message]);
      continue;
    }
    for (;;) {
      try {
        const message = buffer.readMessage();
        if (message === null) {
          break;
        }
        seen.push(["message", message]);
      } catch (error) {
        seen.push(["invalid", error.name, error.message]);
      }
    }
    seen.push(["drained"]);
  }
  return seen;
}

function compare(chunks, maxBufferSize = 65_536) {
  const seen = receive(new LineBuffer({ maxBufferSize }), chunks);
  expect(seen).toEqual(receive(new ReadBuffer({ maxBufferSize }), chunks));
  return seen;
}

// A fixed seed keeps a failure repeatable.
function random(seed) {
  return (below) => {
    seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0;
    return (seed >>> 8) % below;
  };
}

const samples = [
  line(1),
  line(2, "é 漢字 🎬 e\u0301"),
  line(3, "a\r\nb"),
  line(4, "x".repeat(700)),
  "",
  "\r",
  "{not json",
  '{"jsonrpc":"2.0"}',
  "\ufeff" + line(5),
  line(6) + "\r",
];

it("matches the SDK buffer at every split of UTF-8, CRLF, empty and invalid lines", () => {
  const stream = Buffer.from(
    [line(1, "é漢🎬"), "", "{bad", line(2)].join("\r\n") + "\n\n" + line(3),
  );
  for (let at = 0; at <= stream.length; at++) {
    const seen = compare([stream.subarray(0, at), stream.subarray(at)]);
    expect(seen.filter(([kind]) => kind === "message")).toHaveLength(2);
    expect(seen.filter(([kind]) => kind === "invalid")).toHaveLength(3);
  }
  compare(Array.from(stream, (byte) => Buffer.of(byte)));
});

it("matches the SDK buffer for random messages, chunk sizes and limits", () => {
  const kinds = new Set();
  for (let seed = 1; seed <= 400; seed++) {
    const next = random(seed);
    const parts = Array.from({ length: 1 + next(30) }, () =>
      // Include bytes that are not valid UTF-8.
      next(12)
        ? Buffer.from(samples[next(samples.length)] + (next(3) ? "\n" : "\r\n"))
        : Buffer.from([0xf0, 0x9f, next(256), 0x0a]),
    );
    const stream = Buffer.concat(parts);
    const widest = [1, 7, 64, 900, stream.length][next(5)];
    const chunks = [];
    for (let at = 0; at < stream.length;) {
      const size = next(widest + 1);
      chunks.push(stream.subarray(at, at + size));
      at += size;
    }
    // Small limits reject some streams. Both buffers must then recover alike.
    for (const [kind] of compare(chunks, [65_536, 1000, 300][next(3)])) {
      kinds.add(kind);
    }
  }
  expect(kinds).toEqual(new Set(["drained", "invalid", "message", "rejected"]));
});

it("accepts a message at the limit and rejects one byte more", () => {
  const message = Buffer.from(line(1, "x".repeat(5000)) + "\n");
  const chunks = Array.from({ length: Math.ceil(message.length / 64) }, (_, index) =>
    message.subarray(index * 64, index * 64 + 64),
  );
  expect(compare(chunks, message.length).at(-2)[0]).toBe("message");
  expect(compare(chunks, message.length - 1).at(-1)[0]).toBe("rejected");
});

it("copies a large message a bounded number of times and keeps storage within the limit", () => {
  const maxBufferSize = 1024 * 1024;
  const chunk = Buffer.alloc(64, "x");
  const allocate = vi.spyOn(Buffer, "allocUnsafe");
  const concat = vi.spyOn(Buffer, "concat");
  try {
    const buffer = new LineBuffer({ maxBufferSize });
    for (let size = 0; size < maxBufferSize; size += chunk.length) {
      buffer.append(chunk);
      expect(buffer.readMessage()).toBeNull();
    }
    const sizes = allocate.mock.calls.map(([size]) => size);
    expect(sizes.length).toBeLessThan(20);
    expect(Math.max(...sizes)).toBe(maxBufferSize);
    expect(concat).not.toHaveBeenCalled();
    expect(() => buffer.append(chunk)).toThrow("exceeded maximum size of 1048576 bytes");
    expect(buffer.readMessage()).toBeNull();
  } finally {
    allocate.mockRestore();
    concat.mockRestore();
  }
});

async function connected(run) {
  const home = await fs.mkdtemp(path.join(tmpdir(), "mcp-line-"));
  const stop = await listenEditor(() => ({}), home);
  try {
    const socket = await connectSocket(await socketPath(home));
    socket.on("error", () => {});
    await run(socket);
  } finally {
    await stop();
    await fs.rm(home, { recursive: true, force: true });
  }
}

// Fails if an SDK update stops using the buffer EditorTransport installs.
it.skipIf(process.platform === "win32")(
  "receives editor messages through the line buffer and releases it when the client leaves",
  async () => {
    const append = vi.spyOn(LineBuffer.prototype, "append");
    const clear = vi.spyOn(LineBuffer.prototype, "clear");
    const original = vi.spyOn(ReadBuffer.prototype, "append");
    try {
      await connected(async (socket) => {
        socket.write(line(1) + "\n");
        const [reply] = await once(socket, "data");
        expect(JSON.parse(reply)).toEqual({ jsonrpc: "2.0", id: 1, result: {} });
        expect(append).toHaveBeenCalled();
        expect(original).not.toHaveBeenCalled();
        const received = append.mock.calls.length;
        socket.write('{"jsonrpc":');
        await vi.waitFor(() => expect(append.mock.calls.length).toBeGreaterThan(received));
        clear.mockClear();
        socket.destroy();
        await vi.waitFor(() => expect(clear).toHaveBeenCalled());
      });
    } finally {
      vi.restoreAllMocks();
    }
  },
);

it.skipIf(process.platform === "win32")(
  "disconnects a client whose message exceeds the import limit",
  async () => {
    await connected(async (socket) => {
      const closed = Promise.withResolvers();
      socket.once("close", closed.resolve);
      socket.write(Buffer.alloc(12 * 1024 * 1024, "x"));
      await closed.promise;
    });
  },
);
