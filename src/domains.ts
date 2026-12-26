import { z } from "zod";
import { getDomain } from "tldts";

// Keep previously valid names visible for removal. Only domainName can
// authorize access, including when the file has an existing local approval.
const nameError =
  "Enter a public domain like example.com. IP addresses, local names, protocols, paths, wildcards and ports are blocked.";
const storedName = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .regex(
    /^(?!(?:.*\.)?(?:localhost|local|internal|invalid|openshell)$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/,
    nameError,
  );
export const domainName = storedName.regex(/^(?!(?:.*\.)?(?:lan|home\.arpa)$)/, nameError);
export const domainRule = z
  .strictObject({
    host: domainName,
    includeSubdomains: z.boolean(),
  })
  .refine(
    (rule) => !rule.includeSubdomains || !!getDomain(rule.host, { allowPrivateDomains: true }),
    "Choose a specific domain before including subdomains.",
  );
// OpenShell's REST paths are globs over canonical path segments. Keep all
// wildcards out of user input. Only Clawcut can add a final recursive segment.
export const literalPath = z
  .string()
  .max(2048)
  .regex(
    /^\/(?:[A-Za-z0-9._~!$&'()+,:=@-]|\/|%20|%[89A-F][A-F0-9])*$/,
    "Use a literal path like /images without wildcards, a query or a fragment.",
  )
  .refine(
    (path) => !/\/\/|\/\.{1,2}(?:\/|$)/.test(path),
    "Use a path without empty, . or .. segments.",
  );
export const pathPrefix = literalPath
  .max(256)
  .min(2, "Leave the prefix blank for the whole host.")
  .transform((path) => path.replace(/\/$/, ""));
// Keep the external MCP allow_domain contract host-only.
const projectRule = domainRule.safeExtend({ pathPrefix: pathPrefix.optional() });
export type DomainRule = z.infer<typeof projectRule>;
export const storedDomains = projectRule.safeExtend({ host: storedName }).array().max(64);
const publicDomains = projectRule
  .array()
  .max(64, "Use up to 64 domains.")
  .refine(
    (rules) =>
      new Set(rules.map((rule) => rule.host + (rule.pathPrefix ?? ""))).size === rules.length,
    "That domain is already listed.",
  );

// OpenShell 0.1.12 caps a serialized sandbox policy at 256 KiB. Reserve
// 512 bytes for the template and rule, then 2,100 per endpoint (2,077 for
// the public CIDRs and up to 23 for protobuf framing and HTTPS options).
// Group shared hosts as in sandboxPolicy. Each GET/HEAD rule adds the
// ASCII path and up to 17 bytes of protobuf framing and method text.
export function fitsNetworkPolicy(rules: Array<DomainRule>, once?: URL) {
  let bytes = 512;
  const hosts = new Set<string>();
  for (const { host, includeSubdomains, pathPrefix } of rules) {
    const access = pathPrefix ? 4 * (17 + pathPrefix.length) + 6 : 2 * (17 + 3);
    for (const name of includeSubdomains ? [host, "**." + host] : [host]) {
      if (!hosts.has(name)) {
        hosts.add(name);
        bytes += 2100 + name.length;
      }
      bytes += access;
    }
  }
  if (once) {
    bytes += 2117 + once.hostname.length + once.pathname.length;
  }
  return bytes <= 256 * 1024;
}
export const networkLimit =
  "These rules exceed the network policy size limit. Revoke session grants, remove domains or turn off Include subdomains.";
export function domainsWithGrants(grants: Array<DomainRule> = []) {
  return publicDomains.refine((rules) => fitsNetworkPolicy([...rules, ...grants]), networkLimit);
}
export const allowedDomains = domainsWithGrants();
export const sessionGrants = allowedDomains;
export const networkPrompt = z.strictObject({
  token: z.uuid(),
  url: z
    .string()
    .max(2048)
    .url({ protocol: /^https$/ }),
  method: z.enum(["GET", "HEAD"]),
  pathPrefix: pathPrefix.optional(),
  sessionHostOnly: z.literal(true).optional(),
});
export const networkDecision = z.strictObject({
  id: z.string().min(1),
  token: networkPrompt.shape.token,
  choice: z.enum(["once", "session", "project", "deny"]),
  wholeHost: z.boolean(),
});
export const networkRevocation = z.strictObject({
  id: z.string().min(1),
  rule: projectRule.optional(),
});

// The desktop repeats this classification on the current user message. No URL
// in a note, skill, provider response or prior turn authorizes a request.
export const searchHost = "html.duckduckgo.com";
const mediaFile = /\.(?:png|jpe?g|webp|mov|mp4|wav|mp3|webm|m4a|avi|mkv|gif)$/i;
export function webIntent(question: string) {
  const search =
    /^(?:(?:can|could|would) you )?(?:please )?(?:web[_ ]search|search (?:the )?(?:web|internet|online))(?:\s+for)?[:\s]+(.+)$/i.exec(
      question,
    );
  if (search) {
    return { name: "web_search", arguments: { query: search[1].trim() } } as const;
  }
  const links =
    question.match(
      /(?<![\w@/:=.-])(?:https?:\/\/[^\s<>"']+|(?:[a-z0-9-]+\.)+[a-z]{2,63}\b(?:[/?#][^\s<>"']*)?)/gi,
    ) ?? [];
  const urls = links.filter(
    (link) => link.includes("://") || link.includes("/") || !mediaFile.test(link),
  );
  if (urls.length !== 1) {
    return;
  }
  const target = urls[0].replace(/[.,)]+$/, "");
  const url = target.includes("://") ? target : "https://" + target;
  const instruction = question.replace(urls[0], " ").trim();
  if (
    /\b(?:do not|don['’]t|never|avoid|what if|should I|network access|connectivity|reachable|isolation check|can (?:you|we|i) access)\b/i.test(
      instruction,
    )
  ) {
    return;
  }
  // Literal commands (including drafts from WebSources) need no model.
  // A URL in prose identifies a possible target, never the operation.
  if (/^(?:import_web_asset|import web asset|import|download)$/i.test(instruction)) {
    return { name: "import_web_asset", arguments: { url } } as const;
  }
  if (/^discover_web_assets$/i.test(instruction)) {
    return { name: "discover_web_assets", arguments: { url } } as const;
  }
  if (/^(?:fetch_webpage|read)$/i.test(instruction)) {
    return { name: "fetch_webpage", arguments: { url } } as const;
  }
  const address = URL.parse(url);
  const media = address && mediaFile.test(address.pathname);
  return {
    name: "choose_web_tool",
    target,
    arguments: { url },
    prompt: JSON.stringify({
      webChoice: true,
      question: question.replace(urls[0], media ? "[media URL]" : "[URL]"),
    }),
  } as const;
}

const entry = z.strictObject({
  url: z
    .string()
    .max(2048)
    .url({ protocol: /^https?$/ }),
  label: z.string().max(160),
  allowed: z.boolean(),
});
export const webSources = z.strictObject({
  untrusted: z.literal(true),
  url: entry.shape.url,
  title: z.string().max(240),
  text: z.string().max(12_000),
  links: entry.array().max(30),
  assets: entry
    .extend({ kind: z.enum(["image", "audio", "video"]) })
    .array()
    .max(40),
});
