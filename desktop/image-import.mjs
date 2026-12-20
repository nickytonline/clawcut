import { domainName } from "../out/domains.js";
import { z } from "zod";

// Parse only literal links in this turn. Keep path and query case intact.
export function imageURL(question) {
  const links = question.match(/(?<![\w@/:=])https?:\/\/[^\s<>"']+/gi) ?? [];
  if (links.length !== 1) {
    return;
  }
  const text = links[0].replace(/[.,)]+$/, "");
  if (!URL.canParse(text)) {
    return;
  }
  if (!/^https:\/\/[a-z0-9.-]+(?::443)?(?:[/?#]|$)/i.test(text) || text.includes("\\")) {
    return;
  }
  const url = new URL(text);
  if (!domainName.safeParse(url.hostname).success) {
    return;
  }
  url.hash = "";
  return url;
}

// Executed only by sandbox Node. The URL travels over stdin, never in
// executable code, process arguments, or a host HTTP client.
async function guestDownload(limit) {
  let href = "";
  for await (const chunk of process.stdin) {
    href += chunk;
  }
  const signal = AbortSignal.timeout(12_000);
  const origin = new URL(href).origin;
  let response;
  for (let redirects = 0; ; redirects++) {
    response = await fetch(href, {
      headers: { Accept: "image/png,image/jpeg,image/webp" },
      redirect: "manual",
      signal,
    });
    const location = response.headers.get("location");
    if (!location || ![301, 302, 303, 307, 308].includes(response.status) || redirects === 3) {
      break;
    }
    await response.body?.cancel();
    const next = new URL(location, href);
    if (next.origin !== origin || next.username || next.password) {
      return { error: "redirect" };
    }
    href = next.href;
  }
  if (response.status !== 200) {
    return { status: response.status };
  }
  // The local decoder identifies the bounded bytes. CDN headers and
  // filenames can disagree with the image format, or be absent.
  if (Number(response.headers.get("content-length")) > limit) {
    return { error: "size" };
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body ?? []) {
    bytes += chunk.length;
    if (bytes > limit) {
      return { error: "size" };
    }
    chunks.push(chunk);
  }
  return bytes ? { data: Buffer.concat(chunks).toString("base64") } : { error: "empty" };
}

export const imageLimit = 8 * 1024 * 1024;
export const downloadScript =
  "(" +
  guestDownload.toString() +
  ")(" +
  imageLimit +
  ").then(r=>console.log(JSON.stringify(r))).catch(()=>{})";
export const downloadResult = z.union([
  z.strictObject({
    data: z
      .string()
      .min(4)
      .max(4 * Math.ceil(imageLimit / 3))
      .refine(
        (text) =>
          Buffer.byteLength(text, "base64") <= imageLimit &&
          Buffer.from(text, "base64").toString("base64") === text,
      ),
  }),
  z.strictObject({ error: z.enum(["empty", "size", "redirect"]) }),
  z.strictObject({ status: z.int().min(100).max(599) }),
]);
