import { createHash } from "node:crypto";
import { stringify } from "yaml";
import { z } from "zod";
import { McpError, ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import { loadSkills } from "./project-skills.mjs";
import { recipeEdits } from "../out/skills.js";

export const complete = { resultType: "complete", ttlMs: 0, cacheScope: "private" };
export const capabilities = {
  tools: {},
  resources: {},
  extensions: { "io.modelcontextprotocol/skills": {} },
};
export const identity = { name: "clawcut-editor", version: "1.0.0" };
export const replay = z.strictObject({
  name: z.literal("propose_skill"),
  arguments: z.strictObject({
    uri: z.string().min(1).max(512),
    digest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
    clipId: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
  }),
});

// Publish a standalone document built only from the fields reviewed locally.
// A resource URI is an opaque lookup key and never becomes a filesystem path.
export function skillCatalog(active, userData, builtinsDir) {
  return async () => {
    const session = active();
    if (!session) {
      return [];
    }
    const items = await loadSkills(session.root, userData, builtinsDir);
    if (active() !== session) {
      return [];
    }
    return items
      .filter((s) => s.approved && (s.builtIn || s.shared))
      .map((s) => {
        const scope = s.builtIn ? "builtin" : session.id;
        const uri = "skill://clawcut/" + scope + "/" + s.name + "/SKILL.md";
        const frontmatter = {
          name: s.name,
          description: s.description,
          ...(s.compatibility ? { compatibility: s.compatibility } : null),
          ...(!s.automatic || s.manualOnly ? { "disable-model-invocation": true } : null),
          ...(s.recipe ? { metadata: { "clawcut-recipe": JSON.stringify(s.recipe) } } : null),
        };
        const text = "---\n" + stringify(frontmatter) + "---\n" + s.instructions + "\n";
        const digest = "sha256:" + createHash("sha256").update(text).digest("hex");
        const entry = {
          uri,
          frontmatter,
          resources: [{ uri, digest, size: Buffer.byteLength(text) }],
        };
        return { entry, text, recipe: s.recipe };
      })
      .sort((a, b) => a.entry.uri.localeCompare(b.entry.uri));
  };
}
export async function replayCall(list, { uri, digest, clipId }) {
  const item = (await list()).find(
    ({ entry }) => entry.uri === uri && entry.resources[0].digest === digest,
  );
  if (!item?.recipe) {
    throw new McpError(
      ErrorCode.InvalidParams,
      "Refresh the skill and choose a replayable recipe.",
    );
  }
  return { name: "propose_edits", arguments: { edits: recipeEdits(item.recipe, clipId) } };
}

const params = z.object({ _meta: z.record(z.string(), z.unknown()).optional() });
const read = params.extend({ uri: z.string().max(512) });
const page = params.extend({ cursor: z.string().optional() }).optional();
const resource = (entry) => ({
  uri: entry.uri,
  name: entry.frontmatter.name,
  description: entry.frontmatter.description,
  mimeType: "text/markdown",
});
export function registerSkills(server, list, updates) {
  const handler = (method, schema, respond) =>
    server.setRequestHandler(
      z.object({ method: z.literal(method), params: schema }),
      async ({ params }) => {
        if (params?.cursor !== undefined) {
          throw new McpError(ErrorCode.InvalidParams, "No additional pages.");
        }
        try {
          return { ...complete, ...(await respond(params)) };
        } catch (error) {
          if (error instanceof McpError) {
            throw error;
          }
          throw new McpError(ErrorCode.InternalError, "Skills unavailable.");
        }
      },
    );
  const get = async ({ uri }) => {
    const item = (await list()).find(({ entry }) => entry.uri === uri);
    if (!item) {
      throw new McpError(-32_002, "Skill unavailable. Refresh the catalog.");
    }
    return item;
  };
  handler("server/discover", params.optional(), () => ({
    supportedVersions: ["2026-07-28"],
    capabilities: updates ? { ...capabilities, resources: { subscribe: true } } : capabilities,
    _meta: { "io.modelcontextprotocol/serverInfo": identity },
  }));
  handler("skills/list", page, async () => ({ skills: (await list()).map((i) => i.entry) }));
  handler("skills/get", read, async (p) => ({ skill: (await get(p)).entry }));
  handler("resources/list", page, async () => {
    const resources = (await list()).map((i) => resource(i.entry));
    const status = updates?.current();
    if (status) {
      resources.push({
        uri: status.uri,
        name: "Transcript availability",
        mimeType: "application/json",
      });
    }
    return { resources };
  });
  handler("resources/templates/list", page, () => ({ resourceTemplates: [] }));
  handler("resources/read", read, async (p) => {
    const status = updates?.current();
    if (status?.uri === p.uri) {
      return {
        contents: [{ uri: p.uri, mimeType: "application/json", text: JSON.stringify(status) }],
      };
    }
    return { contents: [{ uri: p.uri, mimeType: "text/markdown", text: (await get(p)).text }] };
  });
}
