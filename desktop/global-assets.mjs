import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { assetSchema, renameAsset } from "../out/model.js";

// Each library entry owns its media, thumbnail and small JSON manifest. Publish
// the manifest last so an interrupted copy never appears as an available asset.
export function globalAssets(getUserData, inside, prepareCopy) {
  async function library() {
    const userData = getUserData();
    await fs.mkdir(userData, { recursive: true });
    const parent = await fs.realpath(userData);
    await fs.mkdir(path.join(parent, "global-assets"), { recursive: true, mode: 0o700 });
    const root = await inside(parent, "global-assets");
    for (const dir of ["media", ".clawcut"]) {
      await fs.mkdir(path.join(root, dir), { recursive: true });
      await inside(root, dir);
    }
    return root;
  }

  async function read(root, id) {
    const manifest = await inside(root, z.uuid().parse(id) + ".json");
    const asset = assetSchema.parse(JSON.parse(await fs.readFile(manifest, "utf8")));
    if (asset.id !== id) {
      throw Error("Global asset ID does not match its manifest.");
    }
    return asset;
  }

  async function copy(from, to, asset) {
    const file = await inside(from, asset.path);
    if (!(await fs.stat(file)).isFile()) {
      throw Error("Missing media file.");
    }
    return prepareCopy(to, file, asset.name, asset.originalName);
  }

  return {
    async list() {
      const root = await library();
      const assets = [];
      for (const file of await fs.readdir(root)) {
        if (file.endsWith(".json") && z.uuid().safeParse(file.slice(0, -5)).success) {
          assets.push(await read(root, file.slice(0, -5)));
        }
      }
      return assets.toSorted((a, b) => a.name.localeCompare(b.name));
    },
    async promote(projectRoot, input) {
      const root = await library();
      const asset = await copy(projectRoot, root, assetSchema.parse(input));
      try {
        await write(root, asset);
      } catch (error) {
        await removeCopy(root, asset);
        throw error;
      }
      return asset;
    },
    async import(projectRoot, id) {
      const root = await library();
      return copy(root, projectRoot, await read(root, id));
    },
    async rename(id, name) {
      const root = await library();
      const asset = renameAsset(await read(root, id), name);
      await write(root, asset);
      return asset;
    },
    async delete(id) {
      const root = await library();
      const asset = await read(root, id);
      await removeCopy(root, asset);
      await fs.unlink(path.join(root, id + ".json"));
    },
    async thumbnail(id) {
      return inside(await library(), ".clawcut/" + z.uuid().parse(id) + ".jpg");
    },
  };
}

async function write(root, asset) {
  const temp = path.join(root, randomUUID() + ".tmp");
  await fs.writeFile(temp, JSON.stringify(asset, null, 2) + "\n", { flag: "wx" });
  await fs.rename(temp, path.join(root, asset.id + ".json"));
}

export async function removeCopy(root, { path: relative, id }) {
  await fs.rm(path.join(root, relative), { force: true });
  await fs.rm(path.join(root, ".clawcut", id + ".jpg"), { force: true });
}
