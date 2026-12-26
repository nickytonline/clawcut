import { useMutation, useQueryClient } from "@tanstack/react-query";
import { TriangleAlert } from "lucide-react";
import type { z } from "zod";
import { permissionWarning } from "./sites";
import type { sitePrompt, siteDecision } from "./sites";

export function SiteApproval({ id, prompt }: { id: string; prompt: z.infer<typeof sitePrompt> }) {
  const client = useQueryClient();
  const url = new URL(prompt.url);
  const decision = useMutation({
    gcTime: 0,
    mutationFn: (choice: z.infer<typeof siteDecision>["choice"]) =>
      window.desktop.invoke("decideSite", { id, token: prompt.token, choice }),
    onSettled: async () => {
      await client.invalidateQueries({ queryKey: ["agentStatus", id] });
      await client.invalidateQueries({ queryKey: ["projectSettings", id] });
    },
  });
  return (
    <section
      aria-label="Site permission"
      className="mt-2 rounded-lg border border-(--warning) bg-(--card) p-3 text-[13px]"
    >
      <h3 className="flex items-center gap-2 font-semibold">
        <TriangleAlert size={16} />
        Allow this site?
      </h3>
      <p className="my-2 select-text font-mono text-xs wrap-anywhere">GET {prompt.url}</p>
      <p className="mb-2 font-semibold">
        {prompt.address} · Port {url.port || (url.protocol === "https:" ? "443" : "80")}
      </p>
      <p className="mb-2 text-(--warning)">
        {permissionWarning} {url.protocol === "http:" && "HTTP is unencrypted."}
      </p>
      <fieldset disabled={decision.isPending || decision.isSuccess} className="grid gap-2">
        <div className="grid grid-cols-2 gap-2">
          <button className="soft" type="button" onClick={() => decision.mutate("deny")}>
            Deny
          </button>
          <button className="primary" type="button" onClick={() => decision.mutate("once")}>
            Allow once
          </button>
        </div>
        <p className="mt-1 border-t border-(--line) pt-2 text-xs text-(--secondary)">
          Longer access covers every path on this site.
        </p>
        <button type="button" className="soft" onClick={() => decision.mutate("session")}>
          Allow for this session
        </button>
        <button type="button" className="soft" onClick={() => decision.mutate("project")}>
          Allow for this project
        </button>
      </fieldset>
      {decision.isError && (
        <p role="alert">Could not apply your choice. Try again or stop the request.</p>
      )}
    </section>
  );
}
