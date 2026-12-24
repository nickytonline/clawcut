import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { transcriptAccess } from "./device-settings";
import type { DesktopCommands } from "./desktop-ipc";

type Change = DesktopCommands["setTranscriptAccess"]["input"];
const recipients = [
  ["local", "Local Ollama agent"],
  ["shared", "Local MCP clients"],
] as const;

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
            ? "Changes apply to this project folder on this Mac."
            : "These defaults apply to all projects on this Mac unless overridden in Project Settings."}{" "}
          Access includes unused takes. MCP clients may forward text. Agent replies may appear in
          later chats.
        </p>
      )}
      {data ? (
        <div className="grid gap-2 sm:grid-cols-2">
          {recipients.map(([recipient, label]) => {
            const allowed = data.defaults[recipient];
            const override = data.overrides[recipient];
            return id ? (
              <label key={recipient} className="grid min-w-0 gap-1">
                <span aria-live="polite">
                  {label}
                  {current && (current[recipient] ? " · Allowed" : " · Blocked")}
                </span>
                <select
                  className="w-full min-w-0"
                  aria-label={label}
                  disabled={change.isPending}
                  value={override === undefined ? "inherit" : override ? "allow" : "block"}
                  onChange={(event) =>
                    change.mutate({
                      scope: "project",
                      id,
                      recipient,
                      allow:
                        event.target.value === "inherit" ? null : event.target.value === "allow",
                    })
                  }
                >
                  <option value="inherit">
                    Use global default ({allowed ? "Allow" : "Block"})
                  </option>
                  <option value="allow">Allow</option>
                  <option value="block">Block</option>
                </select>
              </label>
            ) : (
              <label key={recipient} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={allowed}
                  disabled={change.isPending}
                  onChange={(event) =>
                    change.mutate({ scope: "global", recipient, allow: event.target.checked })
                  }
                />
                {label}
              </label>
            );
          })}
        </div>
      ) : access.isError ? (
        <p role="alert">Couldn’t load transcript access.</p>
      ) : (
        <p role="status">Loading transcript access…</p>
      )}
      {current && (
        <p className="mt-2 text-(--dim)">
          Access applies to this project on this Mac and includes unused takes. MCP clients may
          forward text. Agent replies can appear in later chats.
        </p>
      )}
      {change.isError && <p role="alert">Couldn’t save transcript access. Try again.</p>}
    </section>
  );
}
