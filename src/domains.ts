import { z } from "zod";
import { getDomain } from "tldts";

// A wildcard can only be introduced by the checkbox, never by host text.
export const domainName = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .regex(
    /^(?!(?:.*\.)?(?:localhost|local|internal|invalid|openshell)$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/,
    "Enter a domain like example.com without a protocol, path, wildcard or port.",
  );
export const domainRule = z
  .strictObject({
    host: domainName,
    includeSubdomains: z.boolean(),
  })
  .refine(
    (rule) => !rule.includeSubdomains || !!getDomain(rule.host, { allowPrivateDomains: true }),
    "Choose a specific domain before including subdomains.",
  );
export type DomainRule = z.infer<typeof domainRule>;
export const allowedDomains = domainRule
  .array()
  .max(64, "Use up to 64 domains.")
  .refine(
    (rules) => new Set(rules.map((rule) => rule.host)).size === rules.length,
    "That domain is already listed.",
  );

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
    .url({ protocol: /^https$/ }),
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
