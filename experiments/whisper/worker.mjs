import create from "./recognize.mjs";

async function run({ names, gpu }) {
  const start = performance.now();
  if (gpu) {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter || adapter.info?.isFallbackAdapter || adapter.isFallbackAdapter) {
      throw Error("Hardware WebGPU unavailable");
    }
    if (!adapter.features.has("shader-f16")) {
      throw Error("This WebGPU backend requires shader-f16");
    }
  }
  const wasm = await create();
  async function withBytes(url, fn) {
    const response = await fetch(url);
    if (!response.ok) {
      throw Error(url);
    }
    const data = new Uint8Array(await response.arrayBuffer());
    const ptr = wasm._malloc(data.length);
    if (!ptr) {
      throw Error("Allocation failed");
    }
    try {
      wasm.HEAPU8.set(data, ptr);
      return await fn(ptr, data.length);
    } finally {
      wasm._free(ptr);
    }
  }
  if (!(await withBytes("ggml-model.bin", wasm._load))) {
    throw Error("Model load failed");
  }
  const result = {};
  for (const name of names) {
    const before = name === "cold" ? start : performance.now();
    const raw = await withBytes(name + ".pcm", async (ptr, len) => {
      const output = await wasm._recognize(ptr, len / 4);
      if (!output) {
        throw Error("Recognition failed");
      }
      return JSON.parse(wasm.UTF8ToString(output));
    });
    result[name] = { ms: Math.round(performance.now() - before), raw };
  }
  return result;
}
self.onmessage = ({ data }) => {
  void respond(data);
};
async function respond(data) {
  try {
    self.postMessage(await run(data));
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
}
