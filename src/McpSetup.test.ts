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

it("quotes PowerShell literals and preserves JSON paths on Windows", () => {
  const file = String.raw`C:\Démo $photos\Pat's PC\clawcut-mcp.exe`;
  const codex = instructions("Codex", file);
  expect(codex.step).toContain("PowerShell");
  expect(codex.snippet).toBe(
    String.raw`codex mcp add clawcut -- 'C:\Démo $photos\Pat''s PC\clawcut-mcp.exe'`,
  );
  expect(JSON.parse(instructions("Cursor", file).snippet).mcpServers.clawcut.command).toBe(file);
  const vscode = instructions("VS Code", file);
  expect(vscode.label).toBe("configuration");
  expect(JSON.parse(vscode.snippet)).toEqual({
    servers: { clawcut: { type: "stdio", command: file, args: [] } },
  });
});
