import bytes from "../out/blood-bytes.js";

type Runtime = {
  memory: WebAssembly.Memory;
  __wasm_call_ctors(): void;
  blood_alloc(size: number, alignment: number): number;
  blood_free(ptr: number, size: number): void;
  cc_run(input: number, length: number, output: number, capacity: number): number;
  cc_opacity(
    frames: number,
    elapsed: number,
    mode: number,
    fade: number,
    lead: number,
    tail: number,
  ): number;
  cc_width(height: number): number;
  cc_shift_hold(hold: number, delta: number): number;
};

const wasm = new WebAssembly.Module(Uint8Array.from(atob(bytes), (ch) => ch.charCodeAt(0)));
function runtime(exports: WebAssembly.Exports): exports is Runtime {
  return (
    typeof exports.memory === "object" &&
    "buffer" in exports.memory &&
    [
      "__wasm_call_ctors",
      "blood_alloc",
      "blood_free",
      "cc_run",
      "cc_opacity",
      "cc_width",
      "cc_shift_hold",
    ].every((name) => typeof exports[name] === "function")
  );
}
const instance = new WebAssembly.Instance(wasm);
if (!runtime(instance.exports)) {
  throw Error("The Blood editing engine is missing required exports.");
}
export const core = instance.exports;
core.__wasm_call_ctors();
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

function allocate(length: number) {
  const ptr = core.blood_alloc(length, 16) >>> 0;
  if (!ptr) {
    throw Error("Insufficient memory for the editing operation.");
  }
  return ptr;
}

// Use fresh views after each call that could grow WebAssembly memory.
export function blood(request: object): object {
  const data = encoder.encode(JSON.stringify(request));
  const input = allocate(data.length);
  try {
    new Uint8Array(core.memory.buffer, input, data.length).set(data);
    let capacity = Math.max(1024, data.length);
    for (;;) {
      const size = capacity;
      const output = allocate(size);
      try {
        const length = core.cc_run(input, data.length, output, size);
        if (length <= 0) {
          throw Error("Invalid request to the Blood editing engine.");
        }
        if (length > size) {
          capacity = length;
          continue;
        }
        const result: unknown = JSON.parse(
          decoder.decode(new Uint8Array(core.memory.buffer, output, length)),
        );
        if (
          result &&
          typeof result === "object" &&
          "error" in result &&
          typeof result.error === "string"
        ) {
          throw Error(result.error);
        }
        if (!result || typeof result !== "object") {
          throw Error("Unexpected response from the Blood editing engine.");
        }
        return result;
      } finally {
        core.blood_free(output, size);
      }
    }
  } finally {
    core.blood_free(input, data.length);
  }
}
