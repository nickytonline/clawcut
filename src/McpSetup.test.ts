import { expect, it } from "vite-plus/test";
import { instructions } from "./mcp-client";

const adapter = "/Users/Pat's Mac/Clawcut/out/clawcut-mcp";
const launch = String.raw`'/Users/Pat'\''s Mac/Clawcut/out/clawcut-mcp'`;

it.each([
  ["Claude Code", "claude mcp add --transport stdio --scope user clawcut -- "],
  ["Codex", "codex mcp add clawcut -- "],
  ["OpenClaw", "openclaw mcp add clawcut --command "],
  ["Pi", "pi mcp add clawcut -- "],
  ["OpenCode", "opencode mcp add clawcut -- "],
  ["Gemini CLI", "gemini mcp add --scope user clawcut "],
] as const)("quotes the executable path for %s", (name, prefix) => {
  expect(instructions(name, adapter).snippet).toBe(prefix + launch);
});

it("quotes VS Code's single JSON argument", () => {
  expect(instructions("VS Code", adapter).snippet).toBe(
    String.raw`code --add-mcp '{"name":"clawcut","type":"stdio","command":"/Users/Pat'\''s Mac/Clawcut/out/clawcut-mcp","args":[]}'`,
  );
});

it.each([
  "Claude Desktop",
  "Cursor",
  "Windsurf",
  "GitHub Copilot CLI",
  "Other MCP client",
] as const)("preserves the executable path in %s settings", (name) => {
  const guide = instructions(name, adapter);
  expect(JSON.parse(guide.snippet)).toEqual({
    mcpServers: {
      clawcut: {
        command: adapter,
        args: [],
        ...(name === "GitHub Copilot CLI" ? { tools: ["*"] } : null),
      },
    },
  });
});
