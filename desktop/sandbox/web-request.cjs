// Fixed program for "openshell sandbox exec". The desktop only reads this source.
// No cookies, model credentials, forwarding headers, or automatic redirect hops.
async function request() {
  let input = "";
  for await (const chunk of process.stdin) {
    input += chunk;
  }
  const { href, asset, site } = JSON.parse(input);
  const url = new URL(href);
  if (
    url.username ||
    url.password ||
    (site
      ? url.href !== site || !["http:", "https:"].includes(url.protocol)
      : url.protocol !== "https:" || url.port)
  ) {
    throw Error("Invalid target");
  }
  const response = await fetch(url, {
    redirect: "manual",
    credentials: "omit",
    headers: { Accept: asset ? "image/*, video/*, audio/*" : "text/html, text/plain" },
    signal: AbortSignal.timeout(12_000),
  });
  const { status, headers } = response;
  const location = headers.get("location");
  if (location && [301, 302, 303, 307, 308].includes(status)) {
    await response.body?.cancel();
    return { location };
  }
  if (status !== 200) {
    return { status };
  }
  const type = (headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  const limit = asset ? 8 * 1024 * 1024 : 1024 * 1024;
  if (Number(headers.get("content-length")) > limit) {
    return { error: "size" };
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > limit) {
      return { error: "size" };
    }
    chunks.push(chunk);
  }
  return size ? { type, data: Buffer.concat(chunks).toString("base64") } : { error: "empty" };
}
request()
  .then((r) => process.stdout.write(JSON.stringify(r)))
  .catch(() => {});
