import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Globe } from "lucide-react";
import { useState } from "react";
import type { z } from "zod";
import type { networkPrompt } from "./domains";
import type { DesktopCommands } from "./desktop-ipc";

type Choice = DesktopCommands["decideNetworkGrant"]["input"]["choice"];

// The desktop owns the request and its lifetime. Only the selected scope is local.
export function NetworkApproval({
  id,
  prompt,
}: {
  id: string;
  prompt: z.infer<typeof networkPrompt>;
}) {
  const { token, method, url, pathPrefix } = prompt;
  const { hostname, pathname, search } = new URL(url);
  const [wholeHost, setWholeHost] = useState(!pathPrefix);
  const client = useQueryClient();
  const decision = useMutation({
    gcTime: 0,
    mutationFn: (choice: Choice) =>
      window.desktop.invoke("decideNetworkGrant", {
        id,
        token,
        choice,
        wholeHost: (choice === "session" || choice === "project") && wholeHost,
      }),
    onSettled: async (_, _error, choice) => {
      await client.invalidateQueries({ queryKey: ["agentStatus", id] });
      if (choice === "session" || choice === "project") {
        await client.invalidateQueries({ queryKey: ["projectSettings", id] });
      }
    },
  });
  return (
    <section
      aria-label="Network permission"
      className="mt-2 rounded-lg border border-(--line) bg-(--card) p-3 text-[13px]"
    >
      <h3 className="flex items-center gap-2">
        <Globe size={15} /> Allow this request?
      </h3>
      <dl className="my-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        <dt className="text-(--dim)">Host</dt>
        <dd className="font-semibold">{hostname}</dd>
        <dt className="text-(--dim)">Path</dt>
        <dd>{pathname}</dd>
        <dt className="font-semibold">{method}</dt>
        <dd className="font-mono text-xs">{url}</dd>
      </dl>
      {search && (
        <p className="mb-2 text-xs text-(--secondary)">
          Clawcut sends this exact query. Session and project permissions also allow other queries
          on approved paths.
        </p>
      )}
      <fieldset disabled={!decision.isIdle} className="grid min-w-0 gap-2">
        {prompt.sessionHostOnly ? (
          <>
            <p className="text-(--secondary)">
              Clawcut can’t limit access to this encoded path. Allowing access covers every path on{" "}
              {hostname} until you close or switch projects.
            </p>
            <button type="button" className="primary" onClick={() => decision.mutate("deny")}>
              Deny
            </button>
            <button type="button" className="soft" onClick={() => decision.mutate("session")}>
              Allow all paths for this session
            </button>
          </>
        ) : (
          <>
            <button type="button" className="primary" onClick={() => decision.mutate("once")}>
              Allow this URL once
            </button>
            <div className="mt-1 border-t border-(--line) pt-2">
              <strong>Session and project access</strong>
              {pathPrefix && (
                <label className="mt-1 flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={wholeHost}
                    onChange={(event) => setWholeHost(event.target.checked)}
                  />
                  Allow the whole host
                </label>
              )}
              <p className="mt-1 text-xs text-(--secondary)">
                {wholeHost
                  ? "All paths on " + hostname
                  : "Only " + pathPrefix + " and its subpaths"}
              </p>
            </div>
            <button type="button" className="soft" onClick={() => decision.mutate("session")}>
              Allow for this session
            </button>
            <button type="button" className="soft" onClick={() => decision.mutate("project")}>
              Always allow for this project
            </button>
            <button type="button" className="py-1" onClick={() => decision.mutate("deny")}>
              Deny
            </button>
          </>
        )}
      </fieldset>
      {decision.isError && (
        <p role="alert" className="text-(--warning)">
          Could not apply this choice. Send the request again for a new approval.
        </p>
      )}
    </section>
  );
}
