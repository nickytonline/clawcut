import { expect, it, onTestFinished } from "vite-plus/test";

import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chooseFilms, saveServer, projectServers, renderBloodshot } from "./project-mcp.mjs";

async function fixture() {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), "cc-films-")));
  onTestFinished(() => fs.rm(dir, { recursive: true, force: true }));
  const root = path.join(dir, "project");
  await fs.mkdir(path.join(root, ".clawcut"), { recursive: true });
  const film = path.join(dir, process.platform === "win32" ? "demo.exe" : "demo");
  await fs.writeFile(film, "synthetic", { mode: 0o700 });
  const server = path.join(
    dir,
    process.platform === "win32" ? "bloodshot-mcp.exe" : "bloodshot-mcp",
  );
  await fs.copyFile(film, server);
  return { dir, root, film, server };
}

it("keeps approval on this device, outside the project and bound to unchanged programs", async () => {
  const { dir, root, film, server } = await fixture();
  const other = path.join(dir, "other");
  const local = path.join(root, path.basename(film));
  await fs.copyFile(film, local);
  await expect(chooseFilms(root, server, [local])).rejects.toThrow("outside");
  await expect(chooseFilms(root, server, [film, film])).rejects.toThrow("Duplicate");
  await saveServer(root, dir, await chooseFilms(root, server, [film]));
  expect(await projectServers(root, dir)).toEqual([
    { id: "bloodshot", allowed: true, films: ["demo"] },
  ]);
  expect(await fs.readdir(path.join(root, ".clawcut"))).toEqual([]);
  await fs.cp(root, other, { recursive: true });
  expect((await projectServers(other, dir))[0].allowed).toBe(false);
  expect((await projectServers(root, other))[0].allowed).toBe(false);
  await fs.writeFile(film, "changed");
  expect((await projectServers(root, dir))[0]).toMatchObject({ allowed: false, changed: true });
  const run = () =>
    renderBloodshot(root, dir, { film: "demo" }, false, new AbortController().signal);
  await expect(run()).rejects.toThrow("Film changed");
  await saveServer(root, dir, null);
  await expect(run()).rejects.toThrow();
});

it("does not accept an arbitrary command or a replaced server", async () => {
  const { dir, root, film, server } = await fixture();
  await expect(chooseFilms(root, film, [film])).rejects.toThrow("bloodshot-mcp");
  await saveServer(root, dir, await chooseFilms(root, server, [film]));
  const run = (args) => renderBloodshot(root, dir, args, false, new AbortController().signal);
  await expect(run({ film: "different" })).rejects.toThrow("Unapproved");
  await expect(run({ film: "demo", path: film })).rejects.toThrow();
  await fs.writeFile(server, "changed");
  await expect(run({ film: "demo" })).rejects.toThrow("Server changed");
  expect((await projectServers(root, dir))[0].allowed).toBe(false);
});
