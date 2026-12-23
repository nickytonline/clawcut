import { expect, it } from "vite-plus/test";
import { readMetadata } from "./read-metadata.mjs";

it("bounds simultaneous reads and preserves order when the first file is slow", async () => {
  const gate = Promise.withResolvers();
  const items = Array.from({ length: 12 }, (_, i) => i);
  let active = 0;
  let peak = 0;
  const results = await readMetadata(items, async (i) => {
    peak = Math.max(peak, ++active);
    if (i === 3) {
      gate.resolve();
    }
    await gate.promise;
    active--;
    return i;
  });
  expect(results).toEqual(items);
  expect(peak).toBe(4);
});

it("rejects failed reads without publishing a partial list", async () => {
  await expect(
    readMetadata([1, 2], async (i) => {
      if (i === 2) {
        throw Error("Missing file");
      }
      return i;
    }),
  ).rejects.toThrow("Missing file");
});
