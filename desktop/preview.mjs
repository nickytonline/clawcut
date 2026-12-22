import { openAsBlob } from "node:fs";
import { stat, unlink } from "node:fs/promises";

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

// One cache per open project. Concurrent range requests and split clips share
// a conversion. No clip order, cut points or layout enter the cache key.
export function playbackMedia(root, inside, convert) {
  const proxies = new Map();
  const controller = new AbortController();
  async function prepare(relative) {
    await inside(root, ".clawcut/tmp");
    controller.signal.throwIfAborted();
    const result = await convert(relative, controller.signal);
    if (typeof result !== "string" || !/^[a-f0-9]{32}\.mp4$/.test(result)) {
      throw Error("Invalid proxy");
    }
    return ".clawcut/tmp/" + result;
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
        if (!proxies.has(filename)) {
          const job = prepare(relative);
          proxies.set(filename, job);
          void job.catch(() => proxies.delete(filename));
        }
        const proxy = await proxies.get(filename);
        controller.signal.throwIfAborted();
        return await previewResponse(await inside(root, proxy), request);
      } catch {
        return new Response(null, { status: 404 });
      }
    },
    close() {
      controller.abort();
      for (const job of proxies.values()) {
        void job.then(async (file) => unlink(await inside(root, file))).catch(() => {});
      }
    },
  };
}
