import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { transcriptAccess, transcriptRecipients } from "./device-settings";
import type { DesktopCommands } from "./desktop-ipc";

type Change = DesktopCommands["setTranscriptAccess"]["input"];
const groups = [
  { label: "Local access", recipients: ["local", "shared"] },
  { label: "Remote providers", recipients: ["chatgpt", "openai", "copilot"] },
] as const;
const warning =
  "Access includes unused takes. Allowing a remote provider sends requested text and timings to that provider. MCP clients may forward text.";

export function TranscriptAccess({
  id,
  current,
}: {
  id?: string;
  current?: Record<Change["recipient"], boolean>;
}) {
  const client = useQueryClient();
  const queryKey = ["transcriptAccess", id];
  const access = useQuery({
    queryKey,
    retry: false,
    gcTime: 0,
    queryFn: async () =>
      transcriptAccess.parse(await window.desktop.invoke("transcriptAccess", { id })),
  });
  const change = useMutation({
    mutationFn: async (value: Change) =>
      transcriptAccess.parse(await window.desktop.invoke("setTranscriptAccess", value)),
    onSuccess: async (data) => {
      await client.cancelQueries({ queryKey });
      client.setQueryData(queryKey, data);
      if (!id) {
        await client.invalidateQueries({ queryKey: ["transcriptAccess"], refetchType: "active" });
      }
    },
  });
  const { data } = access;
  return (
    <section
      className={
        current ? "border-y border-(--line) py-3" : "mt-4 shrink-0 border-t border-(--line) pt-3"
      }
      aria-label="Transcript access"
    >
      {!current && <h3 className="font-semibold">Transcript access</h3>}
      {!current && (
        <p className="my-2 text-(--secondary)">
          {id
            ? "Changes apply to this project folder on this device."
            : "These defaults apply to all projects on this device unless overridden in Project Settings."}{" "}
          {warning}
        </p>
      )}
      {data ? (
        <div className="grid gap-3">
          {groups.map(({ label, recipients }) => (
            <fieldset key={label} className="min-w-0">
              <legend className="mb-1 text-xs font-semibold text-(--secondary)">{label}</legend>
              <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),max-content))] gap-x-6 gap-y-2">
                {recipients.map((recipient) => {
                  const label = transcriptRecipients[recipient];
                  const allowed = data.defaults[recipient];
                  const selected = id ? data.overrides[recipient] : allowed;
                  return (
                    <label key={recipient} className="grid min-w-0 gap-1">
                      <span aria-live="polite">
                        {label}
                        {current && (current[recipient] ? " · Allowed" : " · Blocked")}
                      </span>
                      <select
                        className="min-w-0 max-w-full justify-self-start"
                        aria-label={label}
                        disabled={change.isPending}
                        value={selected === undefined ? "inherit" : selected ? "allow" : "block"}
                        onChange={(event) => {
                          const choice = event.target.value;
                          const allow = choice === "allow";
                          change.mutate(
                            id
                              ? {
                                  scope: "project",
                                  id,
                                  recipient,
                                  allow: choice === "inherit" ? null : allow,
                                }
                              : { scope: "global", recipient, allow },
                          );
                        }}
                      >
                        {id && (
                          <option value="inherit">
                            Use global default ({allowed ? "Allow" : "Block"})
                          </option>
                        )}
                        <option value="allow">Allow</option>
                        <option value="block">Block</option>
                      </select>
                    </label>
                  );
                })}
              </div>
            </fieldset>
          ))}
        </div>
      ) : access.isError ? (
        <p role="alert">Couldn’t load transcript access.</p>
      ) : (
        <p role="status">Loading transcript access…</p>
      )}
      {current && (
        <p className="mt-2 text-(--dim)">Changes apply to this project on this device. {warning}</p>
      )}
      {change.isError && <p role="alert">Couldn’t save transcript access. Try again.</p>}
    </section>
  );
}
