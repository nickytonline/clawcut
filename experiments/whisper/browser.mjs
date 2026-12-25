// Run the module in an isolated Chromium Web Worker with no editor session.
import { app, BrowserWindow } from "electron";
import { createServer } from "node:http";
import { createReadStream, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
app.setPath("userData", mkdtempSync(path.join(tmpdir(), "clawcut-wasm-")));
const [build, ...names] = process.argv.slice(2);
if (!["web", "trial-web", "webgpu"].includes(build)) {
  throw Error("Bad build");
}
if (!names.every((n) => /^[a-z]+$/.test(n))) {
  throw Error("Bad case name");
}
const dir = ".clawcut/tmp/";
const files = new Map([
  ["/take.mp4", dir + "take.mp4"],
  ["/worker.mjs", path.join(import.meta.dirname, "worker.mjs")],
  ["/recognize.mjs", dir + build + "/recognize.mjs"],
  ["/recognize.wasm", dir + build + "/recognize.wasm"],
  ["/ggml-model.bin", dir + "ggml-model.bin"],
  ...names.map((n) => ["/" + n + ".pcm", dir + n + ".pcm"]),
]);
const server = createServer((req, res) => {
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
  if (req.url === "/") {
    res.setHeader("Content-Type", "text/html");
    return res.end("<!doctype html><title>Clawcut speech test</title>");
  }
  const file = files.get(req.url);
  if (!file) {
    res.writeHead(404);
    return res.end();
  }
  res.setHeader(
    "Content-Type",
    file.endsWith(".mp4")
      ? "video/mp4"
      : file.endsWith(".mjs")
        ? "text/javascript"
        : file.endsWith(".wasm")
          ? "application/wasm"
          : "application/octet-stream",
  );
  createReadStream(file)
    .on("error", () => res.destroy())
    .pipe(res);
});
async function test() {
  await app.whenReady();
  const win = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, backgroundThrottling: false },
  });
  const messages = [];
  win.webContents.on("console-message", (details) => {
    messages.push(details.message);
    process.stderr.write(details.message + "\n");
  });
  await win.loadURL("http://127.0.0.1:" + server.address().port);
  setTimeout(() => app.exit(2), 300_000);
  const result = await win.webContents.executeJavaScript(`new Promise((resolve,reject)=>{
    if(!crossOriginIsolated) return reject(Error("Missing isolation headers"));
    const video=document.createElement("video");
    video.muted=true;
    video.loop=true;
    video.src="take.mp4";
    document.body.append(video);
    video.play().catch(reject);
    const worker=new Worker("worker.mjs",{type:"module"});
    worker.onmessage=({data})=>{
      worker.terminate();
      const quality=video.getVideoPlaybackQuality();
      resolve({data,playback:{total:quality.totalVideoFrames,dropped:quality.droppedVideoFrames}});
    };
    worker.onerror=e=>reject(Error(e.message));
    worker.postMessage(${JSON.stringify({ names, gpu: build === "webgpu" })});
  })`);
  if (result.data.error) {
    throw Error(result.data.error);
  }
  if (build === "webgpu" && !messages.some((message) => message.includes("using WebGPU backend"))) {
    throw Error("The engine did not confirm WebGPU dispatch");
  }
  process.stderr.write("Playback " + JSON.stringify(result.playback) + "\n");
  if (!result.playback.total) {
    throw Error("Video never played");
  }
  process.stdout.write(JSON.stringify(result.data) + "\n");
}
server.listen(0, "127.0.0.1", () => {
  void main();
});
async function main() {
  try {
    await test();
    app.exit(0);
  } catch (error) {
    process.stderr.write(String(error) + "\n");
    app.exit(1);
  }
}
