import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { z } from "zod";
import { filmId, renderInput, renderResult } from "./bloodshot-protocol.mjs";
import { projectIdentity, replace } from "./project-files.mjs";
import { imageLimit } from "./image-import.mjs";

const executable = z.strictObject({ file: z.string().max(4096), digest: z.hash("sha256") });
const grant = z.strictObject({
  server: z.literal("bloodshot"),
  program: executable,
  films: z
    .array(executable.extend({ id: filmId }))
    .min(1)
    .max(16),
});

async function location(root, userData) {
  const { key } = await projectIdentity(root);
  return path.join(userData, "project-mcp", key + ".json");
}

// The picker supplies trusted self-contained programs, never an agent or a project file.
// Pin the exact bytes and run a private copy to avoid executing a replaced path.
async function program(root, file, copy = false) {
  const relative = path.relative(root, file);
  if (
    !path.isAbsolute(file) ||
    (process.platform === "win32" && !/^[a-z]:[\\/].+\.exe$/i.test(file)) ||
    (!path.isAbsolute(relative) && !relative.startsWith(".." + path.sep)) ||
    (await fs.realpath(file)) !== file
  ) {
    throw Error("Choose a local program outside the project.");
  }
  await fs.access(file, fs.constants.X_OK);
  const stat = await fs.lstat(file);
  if (!stat.isFile() || !stat.size || stat.size > 64 * 1024 ** 2) {
    throw Error("Invalid executable.");
  }
  if (!copy) {
    // Approvals only need hashes. Avoid loading the entire catalog into memory.
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(file, { end: stat.size - 1 })) {
      hash.update(chunk);
    }
    return { digest: hash.digest("hex") };
  }
  const bytes = await fs.readFile(file);
  return { bytes, digest: createHash("sha256").update(bytes).digest("hex") };
}

export async function chooseFilms(root, server, paths) {
  if (
    path.basename(server) !== (process.platform === "win32" ? "bloodshot-mcp.exe" : "bloodshot-mcp")
  ) {
    throw Error("Choose the bloodshot-mcp executable.");
  }
  const { digest: serverDigest } = await program(root, server);
  const selected = z.array(z.string()).min(1).max(16).parse(paths);
  const ids = new Set();
  const films = await Promise.all(
    selected.map(async (file) => {
      const id = filmId.parse(path.basename(file).replace(/\.exe$/i, ""));
      if (ids.has(id)) {
        throw Error("Duplicate film name.");
      }
      ids.add(id);
      const { digest } = await program(root, file);
      return { id, file, digest };
    }),
  );
  return grant.parse({
    server: "bloodshot",
    program: { file: server, digest: serverDigest },
    films,
  });
}

export async function saveServer(root, userData, approval) {
  const file = await location(root, userData);
  if (!approval) {
    await fs.rm(file, { force: true });
    return;
  }
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await replace(file, JSON.stringify(grant.parse(approval)));
}

export async function projectServers(root, userData) {
  try {
    const file = await location(root, userData);
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.size > 131_072) {
      throw Error("Invalid approval.");
    }
    const saved = grant.parse(JSON.parse(await fs.readFile(file, "utf8")));
    const current = await chooseFilms(
      root,
      saved.program.file,
      saved.films.map((item) => item.file),
    );
    if (JSON.stringify(saved) !== JSON.stringify(current)) {
      throw Error("Film changed.");
    }
    return [{ id: saved.server, allowed: true, films: saved.films.map((item) => item.id) }];
  } catch (error) {
    return [{ id: "bloodshot", allowed: false, films: [], changed: error.code !== "ENOENT" }];
  }
}

export async function renderBloodshot(root, userData, input, portrait, signal) {
  const args = renderInput.parse(input);
  const file = await location(root, userData);
  const saved = grant.parse(JSON.parse(await fs.readFile(file, "utf8")));
  const film = saved.films.find((item) => item.id === args.film);
  if (!film) {
    throw Error("Unapproved film.");
  }
  const server = await program(root, saved.program.file, true);
  if (server.digest !== saved.program.digest) {
    throw Error("Server changed.");
  }
  const { bytes, digest } = await program(root, film.file, true);
  if (digest !== film.digest) {
    throw Error("Film changed.");
  }
  signal.throwIfAborted();
  const cwd = await fs.mkdtemp(path.join(tmpdir(), "clawcut-bloodshot-"));
  const client = new Client({ name: "clawcut", version: "1" });
  try {
    const command = path.join(cwd, path.basename(saved.program.file));
    await fs.writeFile(command, server.bytes, { mode: 0o700, flag: "wx" });
    const binary = path.join(cwd, process.platform === "win32" ? "film.exe" : "film");
    await fs.writeFile(binary, bytes, { mode: 0o700, flag: "wx" });
    const transport = new StdioClientTransport({
      command,
      args: [],
      cwd,
      stderr: "ignore",
      env: {
        HOME: cwd,
        BLOODSHOT_FILMS: JSON.stringify({ [film.id]: binary }),
        BLOODSHOT_OUTPUT_DIR: cwd,
      },
    });
    await client.connect(transport, { signal, timeout: 10_000 });
    const size = portrait ? "1080x1920" : "1920x1080";
    const result = await client.callTool(
      { name: "render", arguments: { ...args, size, fps: 30 } },
      undefined,
      { signal, timeout: 130_000 },
    );
    signal.throwIfAborted();
    const media = renderResult.parse(result.structuredContent);
    const extension = args.frames ? "mp4" : "png";
    const output = path.join(cwd, media.file);
    const info = await fs.lstat(output);
    if (
      result.isError ||
      !media.file.endsWith("." + extension) ||
      !info.isFile() ||
      info.size > imageLimit ||
      media.width + "x" + media.height !== size ||
      media.fps !== 30 ||
      media.frames !== (args.frames ?? 1)
    ) {
      throw Error("Invalid Bloodshot output.");
    }
    return {
      name: film.id + "." + extension,
      extension: args.frames ? extension : undefined,
      data: await fs.readFile(output, "base64"),
    };
  } finally {
    await client.close();
    await fs.rm(cwd, { recursive: true, force: true });
  }
}
