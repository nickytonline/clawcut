import { expect, it } from "vite-plus/test";
import { runInNewContext } from "node:vm";
import { downloadResult, downloadScript, imageURL } from "./image-import.mjs";
import { imageToolName, toolDecision } from "./media-mcp.mjs";

const href =
  "https://www.example.com/.netlify/images?url=%2Fmedia%2FLogo.png&w=384&h=384&dpl=ABC123";

it("takes the exact image URL from the current message, never from model arguments", () => {
  expect(imageURL("Add this image " + href + " to our assets")?.href).toBe(href);
  expect(imageURL("Import [photo](" + href + ")")?.href).toBe(href);
  expect(toolDecision.safeParse({ tool: imageToolName, arguments: { url: href } }).success).toBe(
    false,
  );
  for (const text of [
    "Use the image in my note",
    "http://www.example.com",
    "https://user:pw@www.example.com",
    "https://example.com:8080/a",
    "https://localhost/foo",
    "https://127.0.0.1",
    "https://foo.local/a",
    "https://example.com/ " + href,
  ]) {
    expect(imageURL(text)).toBeUndefined();
  }
});

async function simulate(...responses) {
  const requests = [];
  let result;
  await runInNewContext(downloadScript, {
    process: { stdin: [href] },
    Buffer,
    URL,
    AbortSignal,
    fetch: (url, options) => {
      requests.push({ url, redirect: options.redirect });
      return responses.shift();
    },
    console: {
      log: (text) => {
        result = downloadResult.parse(JSON.parse(text));
      },
    },
  });
  return { requests, result };
}

it("fetches only same-origin redirects, keeping the original case and parameters", async () => {
  const redirect = new Response(null, {
    status: 301,
    headers: { location: "/media/Logo.png?A=B" },
  });
  const file = new Response("xyz", { headers: { "Content-Type": "image/png" } });
  const { requests, result } = await simulate(redirect, file);
  expect(requests).toEqual([
    { url: href, redirect: "manual" },
    { url: "https://www.example.com/media/Logo.png?A=B", redirect: "manual" },
  ]);
  expect(result).toEqual({ data: "eHl6" });
});

it.each([
  "https://example.com/a",
  "//elsewhere.example.com/a",
  "http://www.example.com/a",
  "https://www.example.com:8443/a",
  "https://user@www.example.com/a",
])("stops before a redirect to %s", async (location) => {
  const { requests, result } = await simulate(
    new Response(null, { status: 302, headers: { location } }),
  );
  expect(requests).toHaveLength(1);
  expect(result).toEqual({ error: "redirect" });
});

it.each([undefined, "application/octet-stream", "text/plain", "image/jpeg"])(
  "passes the original bytes to the decoder with Content-Type %s",
  async (mime) => {
    const bytes = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    );
    const headers = mime ? { "Content-Type": mime } : {};
    expect((await simulate(new Response(bytes, { headers }))).result).toEqual({
      data: bytes.toString("base64"),
    });
  },
);

it("rejects empty responses, oversized bodies and invalid guest output", async () => {
  expect((await simulate(new Response(null))).result).toEqual({ error: "empty" });
  const large = new Response(new Uint8Array(8 * 1024 * 1024 + 1), {
    headers: { "Content-Type": "image/webp" },
  });
  expect((await simulate(large)).result).toEqual({ error: "size" });
  expect(downloadResult.safeParse({ data: "invalid-encoding" }).success).toBe(false);
});
