import { Readable } from "node:stream";

// Preserve display order and cap concurrent file opens even for large libraries.
// Only use this for independent reads. A rejected read cannot cancel a sibling.
export function readMetadata(items, read) {
  return Readable.from(items).map(read, { concurrency: 4 }).toArray();
}
