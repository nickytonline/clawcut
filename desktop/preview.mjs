import { openAsBlob } from "node:fs";

// Chromium needs a partial response even for its initial "bytes=0-" request
// to treat a cut:// preview as seekable. Keep the MP4 backed by the file.
export async function previewResponse(file, request) {
  const video = typeof file === "string" ? await openAsBlob(file, { type: "video/mp4" }) : file;
  const { size } = video;
  const headers = {
    "Content-Type": video.type,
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
