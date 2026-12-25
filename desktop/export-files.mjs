import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { localDestination } from "./project-files.mjs";

// A folder uses the same suggested name as the native Save dialog.
export function exportPath(destination, home, name) {
  const expanded = localDestination(destination, home);
  return /\.mp4$/i.test(destination) ? expanded : path.join(expanded, name);
}

export async function exportDestinations(root, picked, formats, pickerConfirmed = true) {
  const video = /\.mp4$/i.test(picked) ? picked : picked + ".mp4";
  const directory = await fs.realpath(path.dirname(video));
  const [folder, version] = path.relative(root, directory).split(path.sep);
  if (
    !pickerConfirmed &&
    (folder === "media" ||
      folder === ".clawcut" ||
      (folder === "exports" && /^v\d+$/i.test(version)))
  ) {
    throw Error("Choose a destination outside managed project files.");
  }
  return Promise.all(
    ["mp4", ...formats].map(async (format) => {
      const filename = format === "mp4" ? video : video.slice(0, -4) + "." + format;
      const target = path.join(directory, path.basename(filename));
      let previous;
      try {
        previous = await fs.lstat(target, { bigint: true });
      } catch (error) {
        if (error.code !== "ENOENT") {
          throw error;
        }
      }
      if (previous) {
        if (!previous.isFile()) {
          throw Error("Choose a regular file to replace. Folders and links cannot be replaced.");
        }
        if (folder === "media" || (folder === "exports" && /^v\d+$/.test(version))) {
          throw Error("Choose another name to preserve project media and export history.");
        }
      }
      // The native Save dialog only confirms the exact path it returns.
      return {
        format,
        target,
        previous,
        confirm: !!previous && (!pickerConfirmed || filename !== picked),
      };
    }),
  );
}

function checkDestination(current, previous) {
  if (
    !current.isFile() ||
    current.dev !== previous.dev ||
    current.ino !== previous.ino ||
    current.ctimeNs !== previous.ctimeNs ||
    current.mtimeNs !== previous.mtimeNs ||
    current.size !== previous.size
  ) {
    throw Error("The destination changed during export.");
  }
}

// A same-size edit can share the original timestamps on Windows. Only read
// approved replacements, streaming even large videos in bounded chunks.
async function fingerprint(target, previous) {
  checkDestination(await fs.lstat(target, { bigint: true }), previous);
  const file = await fs.open(target, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    checkDestination(await file.stat({ bigint: true }), previous);
    const hash = createHash("sha256");
    for await (const chunk of file.createReadStream({ autoClose: false })) {
      hash.update(chunk);
    }
    checkDestination(await fs.lstat(target, { bigint: true }), previous);
    return hash.digest("hex");
  } finally {
    await file.close();
  }
}

export async function snapshotExport(output) {
  const { target, previous } = output;
  return previous ? { ...output, digest: await fingerprint(target, previous) } : output;
}

export async function saveExportFile(source, { target, previous, digest }) {
  const flags = fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE;
  if (!previous) {
    // A file created during rendering was never approved for replacement.
    await fs.copyFile(source, target, flags);
    return;
  }
  // Finish copying on the destination volume before replacing the existing file.
  const temp = path.join(path.dirname(target), ".clawcut-" + randomUUID() + ".tmp");
  await fs.copyFile(source, temp, flags);
  try {
    if (!digest || (await fingerprint(target, previous)) !== digest) {
      throw Error("The destination changed during export.");
    }
    await fs.rename(temp, target);
  } catch (error) {
    await fs.unlink(temp).catch(() => {});
    throw error;
  }
}
