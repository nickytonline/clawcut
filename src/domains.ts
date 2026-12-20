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
