import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Globe, Plus, ShieldCheck, X } from "lucide-react";
import { useState } from "react";
import { z } from "zod";
import type { DomainRule } from "./domains";
import { allowedDomains } from "./domains";

const settings = z.strictObject({
  folder: z.string(),
  domains: allowedDomains,
  approved: z.boolean(),
});

export default function ProjectSettings({ id }: { id: string }) {
  const client = useQueryClient();
  const key = ["projectSettings", id];
  const current = useQuery({
    queryKey: key,
    queryFn: async () => settings.parse(await window.desktop.invoke("projectSettings", { id })),
    retry: false,
  });
  const [draft, edit] = useState<Array<DomainRule>>();
  const [host, setHost] = useState("");
  const save = useMutation({
    mutationFn: async (domains: Array<DomainRule>) =>
      settings.parse(await window.desktop.invoke("saveProjectSettings", { id, domains })),
    onSuccess: async (saved) => {
      client.setQueryData(key, saved);
      edit(undefined);
      setHost("");
      await client.invalidateQueries({ queryKey: ["agentStatus", id] });
    },
  });
  if (!current.data) {
    return (
      <p role="status">
        {current.isError ? "Could not load project settings." : "Loading project settings…"}
      </p>
    );
  }
  const { folder, domains, approved } = current.data;
  const rules = draft ?? domains;
  const parsed = allowedDomains.safeParse(
    host.trim() ? [...rules, { host, includeSubdomains: false }] : rules,
  );
  const changed = !approved || JSON.stringify(parsed.data) !== JSON.stringify(domains);
  function update(next: Array<DomainRule>) {
    edit(next);
    save.reset();
  }
  return (
    <form
      className="project-settings"
      onSubmit={(event) => {
        event.preventDefault();
        if (host.trim() && parsed.success) {
          update(parsed.data);
          setHost("");
        }
      }}
    >
      <label>
        Project folder
        <input readOnly value={folder} title={folder} />
      </label>
      <h3 className="flex items-center gap-2 border-t border-zinc-700 pt-4 font-semibold">
        <ShieldCheck size={17} className="text-[var(--accent)]" /> Agent network access
      </h3>
      <p className="my-2 text-sm text-zinc-300">
        OpenShell allows read-only HTTPS access to the domains below. All other external sites are
        blocked.
      </p>
      {!approved && (
        <p className="mb-3 text-amber-300" role="alert">
          Access is blocked. Review and save these permissions to approve them on this computer.
        </p>
      )}
      <fieldset disabled={save.isPending}>
        <label htmlFor="allowed-domain" className="mt-4">
          Allowed domains
        </label>
        <div className="flex items-center gap-2">
          <input
            id="allowed-domain"
            spellCheck={false}
            autoCapitalize="none"
            autoCorrect="off"
            placeholder="example.com"
            value={host}
            aria-invalid={!parsed.success}
            onChange={(event) => {
              setHost(event.target.value);
              save.reset();
            }}
          />
          <button className="soft" type="submit" disabled={!host.trim() || !parsed.success}>
            <Plus size={16} />
            Add
          </button>
        </div>
        <ul aria-label="Allowed domains">
          {rules.map(({ host: domain, includeSubdomains }, index) => (
            <li key={domain}>
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <strong className="flex items-center gap-2">
                  <Globe size={14} />
                  <span className="wrap-anywhere">{domain}</span>
                </strong>
                <label>
                  <input
                    type="checkbox"
                    checked={includeSubdomains}
                    aria-label={"Include subdomains of " + domain}
                    onChange={(event) =>
                      update(
                        rules.map((rule, i) =>
                          i === index ? { ...rule, includeSubdomains: event.target.checked } : rule,
                        ),
                      )
                    }
                  />
                  Include subdomains
                </label>
              </div>
              <button
                type="button"
                aria-label={"Remove " + domain}
                title={"Remove " + domain}
                onClick={() => update(rules.filter((_, i) => i !== index))}
              >
                <X size={16} />
              </button>
            </li>
          ))}
        </ul>
        {!rules.length && !host.trim() && (
          <p className="mt-3 text-sm text-zinc-400">
            No domains allowed. External access is blocked.
          </p>
        )}
        {!parsed.success && (
          <p role="alert" className="mt-2 text-amber-300">
            {parsed.error.issues[0].message}
          </p>
        )}
        <div className="mt-5 flex items-center justify-between gap-2 border-t border-zinc-700 pt-4">
          <button
            className="soft"
            type="button"
            disabled={!rules.length && !host}
            onClick={() => {
              update([]);
              setHost("");
            }}
          >
            Clear list
          </button>
          <button
            className="primary"
            type="button"
            disabled={!changed || !parsed.success || save.isPending}
            onClick={() => {
              if (parsed.success) {
                save.mutate(parsed.data);
              }
            }}
          >
            {save.isPending ? "Saving…" : "Save and restart agent"}
          </button>
        </div>
      </fieldset>
      {save.isSuccess && (
        <p role="status" className="mt-3">
          Settings saved. Check the Agent panel for restart status.
        </p>
      )}
      {save.isError && (
        <p role="alert" className="mt-3 text-amber-300">
          Could not save settings. Finish any active request and check that the project folder is
          writable.
        </p>
      )}
    </form>
  );
}
