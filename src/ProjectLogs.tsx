import { useMutation, useQuery } from "@tanstack/react-query";
import { Copy, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { z } from "zod";

const entry = z.strictObject({
  session: z.string(),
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

export function ProjectLogs({ id }: { id: string }) {
  const [denials, filter] = useState(false);
  const logs = useQuery({
    queryKey: ["projectLogs", id],
    queryFn: async () => snapshot.parse(await window.desktop.invoke("projectLogs", { id })),
    refetchInterval: 1000,
    retry: false,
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
  const copy = useMutation({
    mutationFn: () => navigator.clipboard.writeText(JSON.stringify(entries, null, 2)),
  });
  return (
    <section className="project-logs">
      <p>
        Last 100 events since opening this project. The isolation check tests a reserved .invalid
        address from inside OpenShell.
      </p>
      <div className="my-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="soft"
          disabled={check.isPending || logs.data?.status !== "ready"}
          onClick={() => check.mutate()}
        >
          <ShieldCheck />
          {check.isPending ? "Checking…" : "Run isolation check"}
        </button>
        <button type="button" disabled={!entries.length} onClick={() => copy.mutate()}>
          <Copy />
          Copy JSON
        </button>
        <label className="ml-auto flex items-center gap-2">
          <input type="checkbox" checked={denials} onChange={(e) => filter(e.target.checked)} />
          Denials only
        </label>
      </div>
      <p role="status">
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
          <li key={item.time + "-" + index}>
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
            </div>
          </li>
        ))}
        {entries.length === 0 && <li>{denials ? "No denials recorded." : "No events yet."}</li>}
      </ol>
    </section>
  );
}
