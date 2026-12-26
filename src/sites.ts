import { z } from "zod";

// Keep one canonical origin internally. Never hide a non-default port or HTTP.
export const siteOrigin = z
  .string()
  .max(320)
  .refine((value) => {
    const url = URL.parse(value);
    const name = url?.hostname.replaceAll(/^\[|\]$/g, "") ?? "";
    if (z.union([z.ipv4(), z.ipv6()]).safeParse(name).success && !privateAddress(name)) {
      return false;
    }
    return (
      url &&
      /^https?:$/.test(url.protocol) &&
      value === url.origin &&
      !/[\s*%]/.test(url.hostname) &&
      !url.hostname.endsWith(".") &&
      !/(^|\.)(localhost|openshell|invalid)$|^(host|gateway)\.(docker|openshell)\.internal$/.test(
        url.hostname,
      ) &&
      ![0, 2375, 2376, 2379, 2380, 6443, 10_250, 10_255, 11_434, 17_670].includes(
        Number(url.port || 443),
      )
    );
  }, "Use a site without credentials, paths or wildcards.");

export function siteLabel(origin: string) {
  return origin.replace(/^https:\/\//, "");
}

export const sitePrompt = z.strictObject({
  token: z.uuid(),
  url: z
    .string()
    .max(2048)
    .url({ protocol: /^https?$/ }),
  address: z.union([z.ipv4(), z.ipv6()]),
});
export const siteDecision = z.strictObject({
  id: z.string().min(1),
  token: z.uuid(),
  choice: z.enum(["once", "session", "project", "deny"]),
});
export const siteList = siteOrigin.array().max(64);
export const permissionWarning =
  "This site is blocked by default because it can reach a private network. Allowing it could expose private data or control a device. Only continue if you trust this site.";

export function privateAddress(value: string) {
  if (z.ipv6().safeParse(value).success) {
    return /^f[cd][0-9a-f]{2}:/i.test(value);
  }
  if (!z.ipv4().safeParse(value).success) {
    return false;
  }
  const [a, b] = value.split(".").map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

// A regular HTTPS domain still goes through the existing public validator.
// Exact origins below are independently resolved and confirmed at Save.
export function siteInput(value: string) {
  const input = value.trim().toLowerCase();
  const url = URL.parse(/^https?:\/\//.test(input) ? input : "https://" + input);
  if (
    !url ||
    url.href !== url.origin + "/" ||
    !siteOrigin.safeParse(url.origin).success ||
    !/^(?:https?:\/\/)?(?:\[[0-9a-f:]+\]|[a-z0-9.-]+)(?::\d+)?\/?$/.test(input)
  ) {
    return input;
  }
  const name = url.hostname.replaceAll(/^\[|\]$/g, "");
  const ip = z.union([z.ipv4(), z.ipv6()]).safeParse(name).success;
  if (ip && !privateAddress(name)) {
    return input;
  }
  if (
    ip ||
    url.protocol === "http:" ||
    url.port ||
    /\.(?:local|internal|lan|home\.arpa)$/.test(name)
  ) {
    return url.origin;
  }
  return url.hostname;
}
