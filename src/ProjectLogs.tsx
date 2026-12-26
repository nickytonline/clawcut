import { useLocalCommand } from "./useLocalCommand";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Copy, Download, Eraser, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { useDesktopCommands } from "./useDesktopEvents";
import { snapshot, privateText, nativeSnapshot } from "./log-contract";
import { z } from "zod";

const logTime = new Intl.DateTimeFormat(undefined, { timeStyle: "medium", hour12: false });
function detailLabel(event: string) {
  return event.endsWith(".denied")
    ? "Original prompt"
    : event === "model.started"
      ? "Model prompt and instructions"
      : event === "model.completed"
        ? "Model response"
        : event === "request.started"
          ? "Prompt"
          : "Response";
}

function LogDetail({
  id,
  detailId,
  event,
  showChat,
}: {
  id: string;
  detailId: string;
  event: string;
  showChat: boolean;
}) {
  const model = event.startsWith("model.");
  const [open, setOpen] = useState(showChat && !model);
  const detail = useQuery({
    queryKey: ["logDetail", id, detailId],
    enabled: open,
    gcTime: 0,
    staleTime: Infinity,
    retry: false,
    queryFn: async () =>
      privateText.parse(await window.desktop.invoke("logDetail", { id, detailId })),
  });
  return (
    <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer text-(--secondary) hover:text-(--strong)">
        {detailLabel(event)}
      </summary>
      {open &&
        (detail.data ? (
          <div className="my-2 select-text rounded bg-(--card) p-3">
            {"system" in detail.data && detail.data.system && (
              <details>
                <summary className="cursor-pointer">System instructions</summary>
                <pre>{detail.data.system}</pre>
              </details>
            )}
            <pre>{"prompt" in detail.data ? detail.data.prompt : detail.data.response}</pre>
          </div>
        ) : detail.isError ? (
          "Details no longer available."
        ) : (
          "Loading…"
        ))}
    </details>
  );
}

function exportStatus(save: { isError: boolean; data?: boolean }) {
  if (save.isError) {
    return "Could not export. Choose a new filename. ";
  }
  return save.data ? "Logs exported. " : "";
}

function copyStatus(copy: { isError: boolean; isSuccess: boolean }) {
  if (copy.isError) {
    return " Copy failed.";
  }
  return copy.isSuccess ? " JSON copied." : "";
}

function isolationStatus(
  logs: { isError: boolean; data?: z.infer<typeof snapshot> },
  check: { isPending: boolean; isError: boolean; data?: boolean },
) {
  if (logs.isError) {
    return "Could not read the project logs.";
  }
  if (check.isPending) {
    return "Waiting for an OpenShell policy decision…";
  }
  if (check.isError) {
    return "Could not run the isolation check.";
  }
  if (logs.data?.status === "unavailable") {
    return "Agent unavailable. Check OpenShell and retry your request.";
  }
  if (logs.data?.status === "starting") {
    return "Starting OpenClaw…";
  }
  if (check.data === undefined) {
    return "";
  }
  return check.data
    ? "OpenShell confirmed the test denial."
    : "No matching denial received. Isolation check inconclusive.";
}

export function ProjectLogs({ id }: { id: string }) {
  const [denials, filter] = useState(false);
  const [includeText, include] = useState(false);
  const [showChat, setShowChat] = useState(false);
  const save = useLocalCommand({
    mutationFn: async () =>
      z.boolean().parse(await window.desktop.invoke("exportLogs", { id, denials, includeText })),
  });
  const logs = useQuery({
    queryKey: ["projectLogs", id],
    queryFn: async () => snapshot.parse(await window.desktop.invoke("projectLogs", { id })),
    refetchInterval: 2500,
    refetchIntervalInBackground: true,
    retry: false,
  });
  useDesktopCommands((action) => {
    if (action === "refreshLogs") {
      void logs.refetch();
    }
  });
  const check = useMutation({
    mutationFn: async () =>
      z.boolean().parse(await window.desktop.invoke("checkIsolation", { id })),
    onSettled: async () => {
      await logs.refetch();
    },
  });
  const entries = (logs.data?.entries ?? []).filter(
    (item) => !denials || item.event.endsWith(".denied"),
  );
  const copy = useLocalCommand({
    mutationFn: () => navigator.clipboard.writeText(JSON.stringify(entries, null, 2)),
  });
  const clear = useMutation({
    mutationFn: async () =>
      z.boolean().parse(await window.desktop.invoke("clearProjectLogs", { id })),
    onSuccess: async (cleared) => {
      if (cleared) {
        check.reset();
        save.reset();
        copy.reset();
        await logs.refetch();
      }
    },
  });
  return (
    <section className="project-logs">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">Project Logs</h1>
        <span className="flex items-center gap-2 text-(--secondary)">
          <span
            className={`size-2 rounded-full ${logs.isError ? "bg-(--accent)" : "bg-(--local)"}`}
          />
          {logs.isError ? "Disconnected" : "Live"} · {logs.data?.status ?? "connecting"}
        </span>
      </div>
      <p className="mt-1">
        Latest 200 events, newest first. Full logs are in View → Open Logs Folder.
      </p>
      <div className="log-actions">
        <button
          type="button"
          className="soft"
          disabled={check.isPending || logs.data?.status !== "ready"}
          onClick={() => check.mutate()}
        >
          <ShieldCheck />
          {check.isPending ? "Checking…" : "Run isolation check"}
        </button>
        <button
          type="button"
          className="soft"
          disabled={!entries.length}
          onClick={() => copy.mutate()}
        >
          <Copy />
          Copy JSON
        </button>
        <button
          type="button"
          className="soft"
          disabled={!entries.length || save.isPending}
          onClick={() => save.mutate()}
        >
          <Download />
          Export JSON
        </button>
        <button
          type="button"
          className="soft ml-auto"
          disabled={
            !logs.data?.entries.length || clear.isPending || check.isPending || save.isPending
          }
          onClick={() => clear.mutate()}
        >
          <Eraser />
          Clear view
        </button>
      </div>
      <div className="log-filters">
        <label>
          <input type="checkbox" checked={denials} onChange={(e) => filter(e.target.checked)} />
          Denials only
        </label>
        <label>
          <input
            type="checkbox"
            checked={showChat}
            onChange={(e) => setShowChat(e.target.checked)}
          />
          Show chat text
        </label>
        <label>
          <input
            type="checkbox"
            checked={includeText}
            onChange={(e) => include(e.target.checked)}
          />
          Include prompts and responses in export
        </label>
      </div>
      {logs.data?.archiveFailed && <p role="alert">Some log entries could not be saved to disk.</p>}
      <p role="status">
        {clear.isError && "Could not clear project logs. "}
        {exportStatus(save)}
        {isolationStatus(logs, check)}
        {copyStatus(copy)}
      </p>
      <ProjectEvents entries={entries} denials={denials} id={id} showChat={showChat} />
    </section>
  );
}

export function OpenShellLogs({ id }: { id: string }) {
  const [denials, filter] = useState(false);
  const logs = useQuery({
    queryKey: ["openShellLogs", id],
    queryFn: async () => nativeSnapshot.parse(await window.desktop.invoke("openShellLogs", { id })),
    refetchInterval: 750,
    refetchIntervalInBackground: true,
    gcTime: 0,
    retry: false,
  });
  const stream = logs.data?.stream;
  const rows = stream?.lines.filter((row) => !denials || row.denied) ?? [];
  const unavailable = logs.isError || logs.data?.status === "unavailable";
  const save = useLocalCommand({
    mutationFn: async () =>
      z.boolean().parse(
        await window.desktop.invoke("exportOpenShellLogs", {
          id,
          denials,
          sandbox: stream?.sandbox,
        }),
      ),
  });
  const clear = useMutation({
    mutationFn: async () =>
      z
        .boolean()
        .parse(await window.desktop.invoke("clearOpenShellLogs", { id, sandbox: stream?.sandbox })),
    onSuccess: async (cleared) => {
      if (cleared) {
        save.reset();
        await logs.refetch();
      }
    },
  });
  return (
    <section className="project-logs">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">OpenShell Logs</h1>
        <SandboxStatus
          live={!logs.isError && !!stream?.live}
          disconnected={unavailable || !!stream}
        />
      </div>
      {stream && (
        <code className="mt-2 select-text">
          openshell logs {stream.sandbox} --source sandbox --tail
        </code>
      )}
      <p className="mt-2">
        Latest 200 lines, newest first. Full logs are saved locally and may contain private paths
        and addresses. Review before sharing.
      </p>
      <div className="log-actions">
        <div className="log-filters">
          <label>
            <input type="checkbox" checked={denials} onChange={(e) => filter(e.target.checked)} />
            Denials only
          </label>
        </div>
        <button
          type="button"
          className="soft ml-auto"
          disabled={!rows.length || save.isPending}
          onClick={() => save.mutate()}
        >
          <Download />
          Export log
        </button>
        <button
          type="button"
          className="soft"
          disabled={!stream?.lines.length || clear.isPending || save.isPending}
          onClick={() => clear.mutate()}
        >
          <Eraser />
          Clear view
        </button>
      </div>
      {logs.data?.archiveFailed && <p role="alert">Some log entries could not be saved to disk.</p>}
      <p role="status">
        {clear.isError && "Could not clear the log view. "}
        {save.isError
          ? "Export failed. Check the sandbox and choose a new filename."
          : save.data
            ? "Log exported."
            : ""}
      </p>
      <SandboxLines rows={rows} denials={denials} unavailable={unavailable} waiting={!stream} />
    </section>
  );
}

function SandboxLines({
  rows,
  denials,
  unavailable,
  waiting,
}: {
  rows: NonNullable<z.infer<typeof nativeSnapshot>["stream"]>["lines"];
  denials: boolean;
  unavailable: boolean;
  waiting: boolean;
}) {
  return (
    <ol aria-label="OpenShell log lines" className="select-text" tabIndex={0}>
      {rows.map(({ id, line, denied, explanation }) => (
        <li key={id} className={denied ? "bg-amber-300/5 text-(--warning)" : "text-(--secondary)"}>
          <code className="min-w-0 whitespace-pre-wrap wrap-anywhere">
            {explanation && <strong className="block">{explanation}</strong>}
            {line}
          </code>
        </li>
      ))}
      {!rows.length && (
        <li>
          {unavailable
            ? "OpenShell logs unavailable."
            : waiting
              ? "Waiting for the project sandbox…"
              : denials
                ? "No OpenShell denials recorded."
                : "No sandbox output yet."}
        </li>
      )}
    </ol>
  );
}

function ProjectEvents({
  entries,
  denials,
  id,
  showChat,
}: {
  entries: z.infer<typeof snapshot>["entries"];
  denials: boolean;
  id: string;
  showChat: boolean;
}) {
  return (
    <ol aria-label="Project events" tabIndex={0}>
      {entries.map((item, index) => (
        <li key={item.detailId ?? item.time + "-" + index}>
          <time dateTime={new Date(item.time).toISOString()}>{logTime.format(item.time)}</time>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <strong>{item.source}</strong>
              <code
                className={item.event.endsWith(".denied") ? "text-(--warning)" : "text-(--dim)"}
              >
                {item.event}
              </code>
              {item.requestId && (
                <code className="text-(--dim)" title={item.requestId}>
                  #{item.requestId.slice(0, 8)}
                </code>
              )}
              {item.durationMs !== undefined && (
                <span className="ml-auto tabular-nums">
                  {(item.durationMs / 1000).toFixed(2)} s
                </span>
              )}
            </div>
            <div>{item.message}</div>
            <code>
              {[item.operation, item.reason, item.target, item.sandbox].filter(Boolean).join(" · ")}
            </code>
            {item.detailId && (
              <LogDetail
                key={String(showChat)}
                id={id}
                detailId={item.detailId}
                event={item.event}
                showChat={showChat}
              />
            )}
          </div>
        </li>
      ))}
      {entries.length === 0 && <li>{denials ? "No denials recorded." : "No events yet."}</li>}
    </ol>
  );
}

function SandboxStatus({ live, disconnected }: { live: boolean; disconnected: boolean }) {
  return (
    <span className="flex items-center gap-2 text-(--secondary)">
      <span className={`size-2 rounded-full ${live ? "bg-(--local)" : "bg-(--remote)"}`} />
      {live ? "Live" : disconnected ? "Disconnected" : "Connecting"}
    </span>
  );
}
