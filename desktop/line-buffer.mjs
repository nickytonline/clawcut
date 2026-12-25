import { deserializeMessage, ReadBuffer } from "@modelcontextprotocol/sdk/shared/stdio.js";

// The SDK buffer copies and rescans everything received on each append, so a
// large import costs the square of its size. This one doubles its storage and
// searches each byte once. Results and errors match the SDK's.
export class LineBuffer extends ReadBuffer {
  #max;
  #data;
  #start = 0;
  #end = 0;
  #searched = 0;
  constructor({ maxBufferSize }) {
    super({ maxBufferSize });
    this.#max = maxBufferSize;
  }
  append(chunk) {
    const size = this.#end - this.#start + chunk.length;
    if (size > this.#max) {
      this.clear();
      throw new Error(`ReadBuffer exceeded maximum size of ${this.#max} bytes`);
    }
    if (!this.#data) {
      this.#data = chunk;
      this.#end = size;
      return;
    }
    if (this.#end + chunk.length > this.#data.length) {
      const grown = Buffer.allocUnsafe(Math.min(size * 2, this.#max));
      this.#data.copy(grown, 0, this.#start, this.#end);
      this.#data = grown;
      this.#searched -= this.#start;
      this.#end -= this.#start;
      this.#start = 0;
    }
    chunk.copy(this.#data, this.#end);
    this.#end += chunk.length;
  }
  readMessage() {
    const found = this.#data?.subarray(this.#searched, this.#end).indexOf("\n") ?? -1;
    if (found === -1) {
      this.#searched = this.#end;
      return null;
    }
    const newline = this.#searched + found;
    const line = this.#data.toString("utf8", this.#start, newline).replace(/\r$/, "");
    // Advance first so an invalid line is skipped rather than read again.
    this.#start = this.#searched = newline + 1;
    if (this.#start === this.#end) {
      this.clear();
    }
    return deserializeMessage(line);
  }
  clear() {
    this.#data = undefined;
    this.#start = this.#end = this.#searched = 0;
  }
}
