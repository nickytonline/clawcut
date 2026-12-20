import { useMutation, useQuery } from "@tanstack/react-query";
import { Copy, Download, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { z } from "zod";

const entry = z.strictObject({
  session: z.string(),
  detailId: z.uuid().optional(),
  time: z.number(),
  source: z.string(),
  event: z.string(),
  message: z.string(),
  sandbox: z.string().optional(),
  operation: z.string().optional(),
  durationMs: z.number().optional(),
  reason: z.string().optional(),
  target: z.string().optional(),
  occurredAt: z.number().optional(),
});
const snapshot = z.object({
  status: z.enum(["starting", "ready", "thinking", "unavailable"]),
  entries: entry.array().max(100),
});

function Exchange({ id, detailId }: { id: string; detailId: string }) {
  const [open, setOpen] = useState(false);
  const detail = useQuery({
    queryKey: ["logDetail", id, detailId],
    enabled: open,
    gcTime: 0,
    retry: false,
    queryFn: async () =>
      z
        .object({ system: z.string().optional(), prompt: z.string(), response: z.string() })
        .parse(await window.desktop.invoke("logDetail", { id, detailId })),
  });
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer text-zinc-300 hover:text-white">
        Prompt and response
      </summary>
      {open &&
        (detail.data ? (
          <div className="my-2 select-text rounded bg-black/20 p-3">
            {detail.data.system && (
              <details>
                <summary className="cursor-pointer">System instructions</summary>
                <pre>{detail.data.system}</pre>
              </details>
            )}
            <strong>Prompt</strong>
            <pre>{detail.data.prompt}</pre>
            <strong>Response</strong>
            <pre>{detail.data.response}</pre>
          </div>
        ) : detail.isError ? (
          "Details no longer available."
        ) : (
          "Loading…"
        ))}
    </details>
  );
}

export function ProjectLogs({ id }: { id: string }) {
  const [denials, filter] = useState(false);
  const [includeText, include] = useState(false);
  const save = useMutation({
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
  const { refetch } = logs;
  useEffect(
    () =>
      window.desktop.listen((action) => {
        if (action === "refreshLogs") {
          void refetch();
        }
      }),
    [refetch],
  );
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
  const copy = useMutation({
    mutationFn: () => navigator.clipboard.writeText(JSON.stringify(entries, null, 2)),
  });
  return (
    <section className="project-logs">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">Project Logs</h1>
        <span className="flex items-center gap-2 text-zinc-300">
          <i className="size-2 rounded-full bg-emerald-400" />
          {logs.isError ? "Disconnected" : "Live"} · {logs.data?.status ?? "connecting"}
        </span>
      </div>
      <p className="mt-1">Latest 100 events in this project session. Newest first.</p>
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
      </div>
      <div className="log-filters">
        <label>
          <input type="checkbox" checked={denials} onChange={(e) => filter(e.target.checked)} />
          Denials only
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
      <p role="status">
        {save.isError
          ? "Could not export. Choose a new filename. "
          : save.data === true
            ? "Logs exported. "
            : ""}
        {logs.isError
          ? "Could not read the project logs."
          : check.isPending
            ? "Waiting for an OpenShell policy decision…"
            : check.isError
              ? "Could not run the isolation check."
              : logs.data?.status === "unavailable"
                ? "Agent unavailable. Check OpenShell and retry your request."
                : logs.data?.status === "starting"
                  ? "Starting OpenClaw…"
                  : check.data === true
                    ? "OpenShell confirmed the test denial."
                    : check.data === false
                      ? "No matching denial received. Isolation check inconclusive."
                      : ""}
        {copy.isError ? " Copy failed." : copy.isSuccess ? " JSON copied." : ""}
      </p>
      <ol aria-label="Project events" tabIndex={0}>
        {entries.map((item, index) => (
          <li key={item.detailId ?? item.time + "-" + index}>
            <time dateTime={new Date(item.time).toISOString()}>
              {new Date(item.time).toLocaleTimeString([], { hour12: false })}
            </time>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <strong>{item.source}</strong>
                <code
                  className={item.event.endsWith(".denied") ? "text-amber-300" : "text-zinc-400"}
                >
                  {item.event}
                </code>
                {item.durationMs !== undefined && (
                  <span className="ml-auto tabular-nums">
                    {(item.durationMs / 1000).toFixed(2)} s
                  </span>
                )}
              </div>
              <div>{item.message}</div>
              <code>
                {[item.operation, item.reason, item.target, item.sandbox]
                  .filter(Boolean)
                  .join(" · ")}
              </code>
              {item.detailId && <Exchange id={id} detailId={item.detailId} />}
            </div>
          </li>
        ))}
        {entries.length === 0 && <li>{denials ? "No denials recorded." : "No events yet."}</li>}
      </ol>
    </section>
  );
}
