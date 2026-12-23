import { Tabs } from "@base-ui/react/tabs";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Check, ChevronRight, Copy, Plug, ShieldCheck, Wrench } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { z } from "zod";
import type { McpTab } from "./mcp-review";
import { McpTools, mcpTools } from "./McpTools";

const absolutePath = z.string().startsWith("/");
const setup = z.strictObject({
  adapter: absolutePath.nullable(),
  mode: z.enum(["development", "production", "packaged", "unsupported"]),
  running: z.boolean(),
  tools: mcpTools,
});

const agents = [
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
type Agent = (typeof agents)[number];

function quote(value: string) {
  return "'" + value.replaceAll("'", String.raw`'\''`) + "'";
}

export function instructions(name: Agent[0], adapter: string) {
  const launch = quote(adapter);
  const cli = (command: string, next = "Start a new " + name + " session.") => ({
    label: "command",
    step: "Run this command in Terminal on this Mac.",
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
      return cli(
        "code --add-mcp " + quote(JSON.stringify({ name: "clawcut", type: "stdio", ...server })),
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

function Snippet({ label, text }: { label: string; text: string }) {
  const [status, setStatus] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setStatus("Copied");
    } catch {
      setStatus("Select the text and press ⌘C to copy.");
    }
  }
  return (
    <div className="mt-2 rounded-md bg-(--card) p-3">
      <div className="flex items-start gap-3">
        <code className="min-w-0 grow select-text text-[12px] leading-5 whitespace-pre-wrap [overflow-wrap:anywhere]">
          {text}
        </code>
        <button
          className="soft w-[82px] shrink-0"
          type="button"
          aria-label={"Copy " + label}
          onClick={() => void copy()}
          onBlur={() => setStatus("")}
        >
          {status === "Copied" ? <Check /> : <Copy />}
          {status === "Copied" ? status : "Copy"}
        </button>
      </div>
      <span className={status === "Copied" ? "sr-only" : "text-(--error)"} role="status">
        {status}
      </span>
    </div>
  );
}

function logo([, icon]: Agent) {
  return (
    <img
      alt=""
      width={23}
      height={23}
      className={icon.endsWith("-color") ? "" : "mcp-mono"}
      src={"./agents/" + icon + ".svg"}
    />
  );
}

function Steps({ agent, adapter, back }: { agent: Agent; adapter: string; back: () => void }) {
  const [name] = agent;
  const guide = instructions(name, adapter);
  const backButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => backButton.current?.focus(), []);
  return (
    <>
      <div className="row sticky top-0 z-10 mb-3 border-b border-(--line) bg-(--raised) px-1 py-3">
        <h3 className="flex items-center gap-3 text-[16px] font-semibold">
          {logo(agent)}
          {name}
        </h3>
        <button type="button" className="soft" ref={backButton} onClick={back}>
          <ArrowLeft /> Back to all agents
        </button>
      </div>
      {name === "OpenClaw" && (
        <p>
          These steps are for a separate OpenClaw gateway on this Mac. Clawcut’s built-in Agent is
          already configured.
        </p>
      )}
      {name === "VS Code" && (
        <p>In the Command Palette, install the ‘code’ command in PATH if needed.</p>
      )}
      <ol className="list-decimal space-y-4 pl-5 marker:font-semibold">
        <li>
          {guide.step}{" "}
          {guide.label === "configuration" && "Merge the clawcut entry with existing servers."}
          <Snippet label={guide.label} text={guide.snippet} />
        </li>
        <li>{guide.next}</li>
        <li>
          Keep Clawcut open and try this prompt.
          <Snippet label="test prompt" text="Describe my Clawcut timeline without changing it." />
        </li>
      </ol>
      <details className="mt-5 text-[12px] text-(--dim)">
        <summary className="cursor-pointer font-medium">Trouble connecting?</summary>
        <p>
          Use the same macOS account for both apps. Quit other copies of Clawcut, open a saved
          project, then reconnect your client. If you moved Clawcut, update the executable path in
          your client.
        </p>
      </details>
    </>
  );
}

export function McpSetup({
  session,
  tab,
  saving,
  setTab,
  mode,
  children,
}: {
  session: string;
  tab: McpTab;
  saving: boolean;
  setTab: (tab: McpTab) => void;
  mode: string;
  children: ReactNode;
}) {
  const [agent, select] = useState<Agent>();
  const previous = useRef<Agent | null>(null);
  const query = useQuery({
    queryKey: ["mcpSetup", session],
    queryFn: async () => setup.parse(await window.desktop.invoke("mcpSetup", { id: session })),
    retry: false,
  });
  const info = query.data;
  const problem = query.isError
    ? "Could not load MCP setup. Check your Clawcut installation."
    : !info
      ? ""
      : info.mode === "unsupported"
        ? "Local MCP is available on macOS only."
        : !info.adapter
          ? {
              development: "Run npm run build:mcp in the Clawcut folder and reopen this dialog.",
              production:
                "The production helper is missing. Run npm run build in the Clawcut folder and reopen this dialog.",
              packaged: "The MCP helper is missing or cannot run. Reinstall Clawcut and try again.",
            }[info.mode]
          : !info.running
            ? "The MCP server is unavailable. Quit other copies of Clawcut and restart this one."
            : "";
  return (
    <Tabs.Root
      className="mcp-setup"
      value={tab}
      onValueChange={(value: unknown) => {
        if (value === "connect" || value === "tools" || value === "access") {
          setTab(value);
        }
      }}
    >
      <Tabs.List aria-label="Local MCP" className="flex gap-2 border-b border-(--line)">
        <Tabs.Tab
          disabled={saving}
          value="connect"
          onClick={() => {
            if (tab === "connect") {
              select(undefined);
            }
          }}
        >
          <Plug /> Connect an agent
        </Tabs.Tab>
        <Tabs.Tab disabled={saving} value="tools">
          <Wrench /> Tools
        </Tabs.Tab>
        <Tabs.Tab value="access">
          <ShieldCheck /> Access
        </Tabs.Tab>
      </Tabs.List>
      <Tabs.Panel value="connect" keepMounted className="overflow-y-auto px-1 scroll-pt-16">
        {problem && <p role="alert">{problem}</p>}
        {!info && !problem && <p role="status">Checking local MCP…</p>}
        {info?.adapter &&
          (agent ? (
            <Steps agent={agent} adapter={info.adapter} back={() => select(undefined)} />
          ) : (
            <>
              <p className="mt-5">
                {
                  {
                    development: "Choose an agent to connect to this development build.",
                    production: "Choose an agent to connect to this local production build.",
                    packaged: "Choose an agent to use with the open project on this Mac.",
                    unsupported: "",
                  }[info.mode]
                }
              </p>
              <div className="grid grid-cols-2 gap-2.5">
                {agents.map((item) => (
                  <button
                    type="button"
                    key={item[0]}
                    className="mcp-choice"
                    ref={(button) => {
                      if (button && previous.current === item) {
                        button.focus();
                        previous.current = null;
                      }
                    }}
                    onClick={() => {
                      previous.current = item;
                      select(item);
                    }}
                  >
                    {logo(item)}
                    {item[0]}
                    <ChevronRight className="ml-auto text-(--dim)" />
                  </button>
                ))}
              </div>
              <p className="mt-4 mb-1 text-[12px]">
                Local clients can read filenames, titles and notes. Check what your agent shares
                with its model provider.
              </p>
            </>
          ))}
      </Tabs.Panel>
      <Tabs.Panel value="tools" keepMounted>
        {!info?.running && <p role="status">{problem || "Checking local MCP…"}</p>}
        {info?.running && <McpTools tools={info.tools} />}
      </Tabs.Panel>
      <Tabs.Panel value="access" className="overflow-y-auto px-1 pt-4">
        {children}
      </Tabs.Panel>
      <div className="row mt-4 border-t border-(--line) pt-4 text-[12px] text-(--secondary)">
        <span className="flex items-center gap-2" role="status">
          {info?.running && <span className="size-2.5 rounded-full bg-(--local)" />}
          {info?.running
            ? "Local MCP server running"
            : info
              ? "Local MCP server unavailable"
              : "Local MCP"}
        </span>
        {tab !== "access" ? (
          <button type="button" className="px-2 py-1" onClick={() => setTab("access")}>
            Access · {mode} <ChevronRight />
          </button>
        ) : (
          <span role="status">Access · {mode}</span>
        )}
      </div>
    </Tabs.Root>
  );
}
