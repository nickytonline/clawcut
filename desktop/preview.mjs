import { openAsBlob } from "node:fs";
import { stat, unlink } from "node:fs/promises";
import { proxyCache, proxySource } from "./proxy-cache.mjs";

// Chromium needs a partial response even for its initial "bytes=0-" request
// to treat a cut:// preview as seekable. Keep the response backed by the file.
export async function previewResponse(file, request, type = "video/mp4") {
  const video = typeof file === "string" ? await openAsBlob(file, { type }) : file;
  const { size } = video;
  const headers = {
    "Content-Type": video.type,
    "X-Content-Type-Options": "nosniff",
    "Accept-Ranges": "bytes",
    "Content-Length": String(size),
  };
  const range = request.headers.get("range");
  if (request.method === "HEAD" || range === null) {
    return new Response(request.method === "HEAD" ? null : video, { headers });
  }

  const match = /^bytes=(\d*)-(\d*)$/i.exec(range);
  if (match && (match[1] || match[2])) {
    const [, first, last] = match;
    const start = first ? Number(first) : Math.max(0, size - Number(last));
    const end = first && last ? Math.min(Number(last), size - 1) : size - 1;
    if (start <= end) {
      return new Response(video.slice(start, end + 1), {
        status: 206,
        headers: {
          ...headers,
          "Content-Range": `bytes ${start}-${end}/${size}`,
          "Content-Length": String(end - start + 1),
        },
      });
    }
  }
  return new Response(null, {
    status: 416,
    headers: { "Content-Range": `bytes */${size}` },
  });
}

const types = {
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  mkv: "video/x-matroska",
  avi: "video/x-msvideo",
  wav: "audio/wav",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  aac: "audio/aac",
  flac: "audio/flac",
  ogg: "audio/ogg",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  webp: "image/webp",
  png: "image/png",
};

// Concurrent range requests and split clips share a conversion. No clip order,
// cut points or layout enter the cache key.
export function playbackMedia(root, inside, convert, limit) {
  const proxies = new Map();
  const cache = proxyCache(root, inside, limit);
  const controller = new AbortController();
  async function copy(relative, source) {
    const { signal } = controller;
    const checksum = await source.checksum(signal);
    const cached = await cache.find(source.key, checksum, signal).catch(() => {});
    if (cached) {
      return cached;
    }
    signal.throwIfAborted();
    await inside(root, ".clawcut/tmp");
    const result = await convert(relative, signal);
    if (typeof result !== "string" || !/^[a-f0-9]{32}\.mp4$/.test(result)) {
      throw Error("Invalid proxy");
    }
    const temporary = ".clawcut/tmp/" + result;
    try {
      return await cache.publish(source.key, checksum, await inside(root, temporary), signal);
    } catch {
      // Without a usable cache folder, keep the copy until the project closes.
      return temporary;
    }
  }
  async function discardTemporary(file) {
    if (file?.startsWith(".clawcut/tmp/")) {
      await unlink(await inside(root, file));
    }
  }
  async function prepare(relative, source) {
    const file = await copy(relative, source);
    // A conversion can take minutes. Recheck even if the cache cannot
    // publish or evict this copy, so stale scratch files cannot play.
    const current = await inside(root, relative)
      .then(proxySource)
      .catch(() => {});
    if (current?.key === source.key) {
      return file;
    }
    await discardTemporary(file);
  }
  async function respondProxy(relative, request, retry = true) {
    const source = await proxySource(await inside(root, relative));
    const { key } = source;
    if (!proxies.has(key)) {
      const job = prepare(relative, source);
      proxies.set(key, job);
      void job.catch(() => proxies.delete(key));
    }
    const job = proxies.get(key);
    const proxy = await job;
    controller.signal.throwIfAborted();
    if (proxy) {
      try {
        return await previewResponse(await inside(root, proxy), request);
      } catch (error) {
        if (error.code !== "ENOENT") {
          throw error;
        }
      }
    }
    // The copy was removed, or its source changed during the conversion.
    if (proxies.get(key) === job) {
      proxies.delete(key);
    }
    return retry ? respondProxy(relative, request, false) : new Response(null, { status: 404 });
  }
  return {
    root,
    async respond(name, request) {
      const match = /^(media|proxy)\/([\w-]{1,64}\.([a-z0-9]{1,8}))$/.exec(name);
      if (!match || !Object.hasOwn(types, match[3]) || controller.signal.aborted) {
        return new Response(null, { status: 403 });
      }
      const [, mode, filename, extension] = match;
      try {
        const relative = "media/" + filename;
        const source = await inside(root, relative);
        if (!(await stat(source)).isFile()) {
          return new Response(null, { status: 403 });
        }
        if (mode === "media") {
          return await previewResponse(source, request, types[extension]);
        }
        return await respondProxy(relative, request);
      } catch {
        return new Response(null, { status: 404 });
      }
    },
    close() {
      controller.abort();
      for (const job of proxies.values()) {
        void job.then(discardTemporary).catch(() => {});
      }
    },
  };
}
