import { ChevronRight, Eye, Globe, Pencil, Search } from "lucide-react";
import { useState } from "react";
import { z } from "zod";

export const mcpTools = z.array(
  z.strictObject({
    name: z.string().min(1),
    description: z.string().min(1),
    annotations: z.discriminatedUnion("readOnlyHint", [
      z.strictObject({ readOnlyHint: z.literal(true), openWorldHint: z.boolean() }),
      z.strictObject({
        readOnlyHint: z.literal(false),
        openWorldHint: z.boolean(),
        destructiveHint: z.boolean(),
        idempotentHint: z.boolean(),
      }),
    ]),
  }),
);

type Tool = z.infer<typeof mcpTools>[number];

const externalAccessHint =
  "May interact with external services or change network permissions. Called openWorldHint in MCP.";

function ToolRow({ tool }: { tool: Tool }) {
  const hints = tool.annotations;
  return (
    <details className="mcp-tool group border-b border-(--line)">
      <summary className="cursor-pointer list-none rounded-md px-2 py-3 hover:bg-(--card)">
        <span className="flex items-center gap-3">
          <ChevronRight className="size-4 group-open:rotate-90" />
          <code className="grow font-semibold">{tool.name}</code>
          {hints.openWorldHint && (
            <span
              title={externalAccessHint}
              className="flex items-center gap-1 text-[12px] text-(--dim)"
            >
              <Globe /> External access
            </span>
          )}
          {hints.readOnlyHint ? (
            <span className="flex items-center gap-1 text-[12px] text-(--dim)">
              <Eye /> Read only
            </span>
          ) : (
            <span className="flex items-center gap-1 text-[12px] text-(--dim)">
              <Pencil /> Write
            </span>
          )}
        </span>
        <span className="mt-2 ml-7 line-clamp-2 text-[12px] leading-relaxed text-(--secondary) group-open:line-clamp-none">
          {tool.description}
        </span>
      </summary>
      <div className="mx-2 mb-3 ml-9 rounded-md bg-(--card) p-3 text-[12px]">
        <div className="font-medium">MCP hints</div>
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-(--secondary)">
          <dt>Read only</dt>
          <dd>{hints.readOnlyHint ? "Yes" : "No"}</dd>
          <dt>External access</dt>
          <dd>{hints.openWorldHint ? externalAccessHint : "Local only"}</dd>
          {!hints.readOnlyHint && (
            <>
              <dt>Destructive</dt>
              <dd>{hints.destructiveHint ? "May change or replace existing data" : "No"}</dd>
              <dt>Idempotent</dt>
              <dd>
                {hints.idempotentHint
                  ? "Repeating the same call has no additional effect"
                  : "Repeated calls may have additional effects"}
              </dd>
            </>
          )}
        </dl>
      </div>
    </details>
  );
}

export function McpTools({ tools }: { tools: Array<Tool> }) {
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const term = search.trim().toLowerCase().replaceAll("_", " ");
  const matches = tools.filter(
    ({ name, description, annotations }) =>
      (filter === "all" ||
        (filter === "external" && annotations.openWorldHint) ||
        (filter === "read" && annotations.readOnlyHint) ||
        (filter === "write" && !annotations.readOnlyHint)) &&
      (name + " " + description).toLowerCase().replaceAll("_", " ").includes(term),
  );
  return (
    <div className="flex h-full flex-col px-1">
      <div className="mt-4 flex items-center gap-3">
        <label className="search px-3">
          <Search />
          <input
            type="search"
            aria-label="Search tools"
            placeholder="Search tools"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
        <select
          aria-label="Filter tools"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
        >
          <option value="all">All tools</option>
          <option value="read">Read only</option>
          <option value="write">Write</option>
          <option value="external">External access</option>
        </select>
      </div>
      <div className="my-3 text-[12px] text-(--dim)" role="status">
        {matches.length} of {tools.length} tools · Expand a tool for its full description and MCP
        hints.
      </div>
      <div className="min-h-0 overflow-y-auto border-t border-(--line) p-1">
        {matches.map((tool) => (
          <ToolRow key={tool.name} tool={tool} />
        ))}
        {!matches.length && <p>No matching tools. Try a different search or filter.</p>}
      </div>
    </div>
  );
}
