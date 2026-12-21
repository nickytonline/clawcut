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
    (link) =>
      link.includes("://") ||
      !/\.(?:png|jpe?g|webp|mov|mp4|wav|mp3|webm|m4a|avi|mkv|gif)$/i.test(link),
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
  if (
    /^(?:(?:can|could|would) you )?(?:please )?(?:import_web_asset|download|import|bring in|add(?: this| the| a)? (?:image|asset|photo|audio|music|video|media|file|picture|clip))\b/i.test(
      instruction,
    )
  ) {
    return { name: "import_web_asset", arguments: { url } } as const;
  }
  if (
    /\b(?:discover_web_assets|(?:discover|list|show|find|look for)\b.*\b(?:assets?|media|images?|pictures?|photos?|videos?|audio|links?))\b/i.test(
      instruction,
    )
  ) {
    return { name: "discover_web_assets", arguments: { url } } as const;
  }
  if (
    /\b(?:fetch(?:_webpage)?|visit|browse|read|summari[sz]e|research|look at|based (?:on|off)|from (?:my |the )?(?:website|site)|use (?:my |the )?(?:website|site))\b/i.test(
      instruction,
    ) ||
    (/\b(?:create|make|build|generate|render|produce|preview|use)\b/i.test(instruction) &&
      (target.includes("://") || /\b(?:site|website|webpage|from|using)\b/i.test(instruction)))
  ) {
    return { name: "fetch_webpage", arguments: { url } } as const;
  }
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
