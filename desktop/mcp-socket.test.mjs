import fs from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { editorBridge, listenEditor } from "./editor-mcp.mjs";
import { connectSocket, socketPath } from "./mcp-socket.mjs";
import { editorCall } from "../out/editor-tools.js";

const dispatch = () => ({});

it("restricts socket access and refuses to replace an active endpoint or unrelated file", async () => {
  const home = await fs.mkdtemp(path.join(tmpdir(), "mcp-"));
  let stop;
  try {
    stop = await listenEditor(dispatch, home);
    const file = await socketPath(home);
    const directory = path.dirname(file);
    for (const [entry, mode] of [
      [file, 0o600],
      [directory, 0o700],
    ]) {
      const stat = await fs.lstat(entry);
      expect(stat.mode & 0o777).toBe(mode);
      expect(stat.uid).toBe(process.getuid());
    }
    await expect(listenEditor(dispatch, home)).rejects.toThrow("Another Clawcut");
    (await connectSocket(file)).destroy();
    if (process.getuid() !== 0) {
      // Exercise the kernel denial when directory traversal isn't granted.
      await fs.chmod(directory, 0o600);
      try {
        await expect(connectSocket(file)).rejects.toMatchObject({ code: "EACCES" });
      } finally {
        await fs.chmod(directory, 0o700);
      }
    }
    stop();
    await expect(connectSocket(file)).rejects.toMatchObject({ code: "ENOENT" });
    const closed = spawnSync(process.execPath, [path.join(import.meta.dirname, "mcp-stdio.mjs")], {
      env: { HOME: home },
      encoding: "utf8",
    });
    expect(closed.status).toBe(1);
    expect(closed.stdout).toBe("");
    expect(closed.stderr).toContain("Open Clawcut");
    await fs.writeFile(file, "keep");
    await expect(listenEditor(dispatch, home)).rejects.toThrow("Unsafe");
    expect(await fs.readFile(file, "utf8")).toBe("keep");
    await fs.chmod(directory, 0o755);
    await expect(socketPath(home)).rejects.toThrow("owner-only");
    await fs.rename(directory, directory + "-moved");
    await fs.symlink(directory + "-moved", directory);
    await expect(socketPath(home)).rejects.toThrow("owner-only");
  } finally {
    stop?.();
    await fs.rm(home, { recursive: true, force: true });
  }
});

it.each([
  ["get_editor_state", { project: "/tmp/example" }],
  ["open_project", {}],
  ["create_project", { path: "/tmp/example" }],
  ["request_action", { action: "open" }],
  ["request_action", { action: "approve" }],
  ["request_action", { action: "import", path: "file.mov" }],
  ["request_action", { action: "export", frame: 42 }],
  ["request_action", { action: "seek" }],
  ["request_action", { action: "select", clipId: "../file" }],
  ["propose_edits", { edits: [] }],
  ["propose_edits", { edits: [{ op: "card", position: "start", text: "Demo", frames: 0 }] }],
  [
    "propose_edits",
    { edits: [{ op: "insert", id: "chosen", asset: "a0", frames: 90, position: "start" }] },
  ],
])("rejects unsupported %s arguments %j", (name, args) => {
  expect(editorCall.safeParse({ name, arguments: args }).success).toBe(false);
});

it("binds image approval to one request, revision, session and review deadline", async () => {
  const session = { id: crypto.randomUUID() };
  let active = session;
  let packet;
  const bridge = editorBridge(
    () => active,
    (message) => {
      packet = message;
      bridge.reply(session, message.request, { status: "pending_review" });
    },
    () => ({ width: 1, height: 1, thumbnail: "YQ==", extension: "png" }),
  );
  const version = crypto.randomUUID();
  const call = { name: "import_image", arguments: { name: "still", data: "YQ==" } };
  const take = () => bridge.takeUpload(session, packet.request, version);
  vi.useFakeTimers();
  try {
    await bridge.call(call, version);
    expect(packet.call.arguments).not.toHaveProperty("data");
    expect(() => bridge.takeUpload(session, packet.request, crypto.randomUUID())).toThrow(
      "expired",
    );
    expect(() => bridge.takeUpload(session, crypto.randomUUID(), version)).toThrow("expired");
    active = { id: crypto.randomUUID() };
    expect(take).toThrow("expired");
    active = session;
    vi.advanceTimersByTime(120_001);
    expect(take).toThrow("expired");
    await bridge.call(call, version);
    bridge.clearUpload(session);
    expect(take).toThrow("expired");
    await bridge.call(call, version);
    expect(take().name).toBe("still.png");
    expect(take).toThrow("expired");
  } finally {
    vi.useRealTimers();
  }
});

it("drops an in-flight decode when the project changes", async () => {
  let active = { id: crypto.randomUUID() };
  const decode = Promise.withResolvers();
  const send = vi.fn();
  const bridge = editorBridge(
    () => active,
    send,
    () => decode.promise,
  );
  const result = bridge.call(
    { name: "import_image", arguments: { name: "still", data: "YQ==" } },
    crypto.randomUUID(),
  );
  active = { id: crypto.randomUUID() };
  decode.resolve({ width: 1, height: 1, thumbnail: "YQ==", extension: "png" });
  await expect(result).rejects.toThrow("project changed");
  expect(send).not.toHaveBeenCalled();
});
