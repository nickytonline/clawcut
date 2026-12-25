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

export type Tool = z.infer<typeof mcpTools>[number];

export const agents = [
  ["Claude Code", "claudecode-color"],
  ["Codex", "codex-color"],
  ["OpenClaw", "openclaw-color"],
  ["Pi", "pi"],
  ["Cursor", "cursor"],
  ["VS Code", "vscode-color"],
  ["Gemini CLI", "geminicli-color"],
  ["Claude Desktop", "claude-color"],
  ["GitHub Copilot CLI", "githubcopilot"],
  ["OpenCode", "opencode"],
  ["Windsurf", "windsurf"],
  ["Other MCP client", "mcp"],
] as const;
export type Agent = (typeof agents)[number];

function quote(value: string, windows: boolean) {
  if (windows) {
    return "'" + value.replaceAll("'", "''") + "'";
  }
  return "'" + value.replaceAll("'", String.raw`'\''`) + "'";
}

export function instructions(name: Agent[0], adapter: string) {
  const windows = /^[a-z]:[\\/]/i.test(adapter);
  const launch = quote(adapter, windows);
  const cli = (command: string, next = "Start a new " + name + " session.") => ({
    label: "command",
    step: windows ? "Run this command in PowerShell." : "Run this command in a terminal.",
    snippet: command,
    next,
  });
  const server = { command: adapter, args: [] };
  const config = (step: string, next: string) => ({
    label: "configuration",
    step,
    snippet: JSON.stringify(
      {
        mcpServers: {
          clawcut: name === "GitHub Copilot CLI" ? { ...server, tools: ["*"] } : server,
        },
      },
      null,
      2,
    ),
    next,
  });
  switch (name) {
    case "Claude Code":
      return cli("claude mcp add --transport stdio --scope user clawcut -- " + launch);
    case "Codex":
      return cli("codex mcp add clawcut -- " + launch);
    case "OpenClaw":
      return cli(
        "openclaw mcp add clawcut --command " + launch,
        "Run openclaw mcp probe clawcut and start a new chat.",
      );
    case "Pi":
      return cli("pi mcp add clawcut -- " + launch);
    case "Gemini CLI":
      return cli("gemini mcp add --scope user clawcut " + launch);
    case "OpenCode":
      return cli("opencode mcp add clawcut -- " + launch);
    case "VS Code":
      if (windows) {
        return {
          label: "configuration",
          step: "In VS Code, run MCP: Open User Configuration. Merge the clawcut entry into servers in mcp.json.",
          snippet: JSON.stringify({ servers: { clawcut: { type: "stdio", ...server } } }, null, 2),
          next: "Save the file, run MCP: List Servers and start clawcut.",
        };
      }
      return cli(
        "code --add-mcp " +
          quote(JSON.stringify({ name: "clawcut", type: "stdio", ...server }), windows),
        "In VS Code, run MCP: List Servers from the Command Palette. Select clawcut and start it.",
      );
    case "Claude Desktop":
      return config(
        "In Claude Desktop, go to Settings → Developer → Edit Config.",
        "Save the file, then quit and reopen Claude Desktop.",
      );
    case "Cursor":
      return config(
        "Open or create ~/.cursor/mcp.json.",
        "Save the file and enable clawcut in Cursor’s MCP settings.",
      );
    case "Windsurf":
      return config(
        "Open the MCP configuration file in Windsurf’s Cascade settings.",
        "Save the file and refresh the MCP server list.",
      );
    case "GitHub Copilot CLI":
      return config(
        "Open or create ~/.copilot/mcp-config.json.",
        "Save the file and start a new Copilot CLI session.",
      );
    case "Other MCP client":
      return config(
        "Add a local stdio server in your client. Use this JSON if it supports mcpServers, or set the executable path as the command with no arguments.",
        "Save and reconnect the client.",
      );
  }
}
