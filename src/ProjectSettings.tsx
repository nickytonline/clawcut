import { TranscriptAccess } from "./TranscriptAccess";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Tabs } from "@base-ui/react/tabs";
import { AppearanceSetting } from "./AppearanceSetting";
import { ProjectSkills } from "./ProjectSkills";
import { AgentModels } from "./AgentModels";
import { Globe, Plus, Plug, BookOpen, Cpu, X, FolderLock } from "lucide-react";
import { useState } from "react";
import type { Ref } from "react";
import { z } from "zod";
import type { DomainRule } from "./domains";
import { systemCardStyle } from "./model";
import type { CardStyle } from "./model";
import { siteList, siteInput, siteLabel, siteOrigin } from "./sites";
import { allowedDomains, storedDomains } from "./domains";

const settings = z.strictObject({
  folder: z.string(),
  globalAssetsDirectory: z.string(),
  domains: storedDomains,
  sites: siteList.optional(),
  temporarySites: siteList.optional(),
  approved: z.boolean(),
});

export default function ProjectSettings({
  id,
  view = "projectSettings",
  connectMcp,
  settingsTrigger,
  editCardDefaults,
  cardDefaults = systemCardStyle,
  choice,
  onChoose,
}: {
  id: string;
  view?: "agentSettings" | "projectSettings";
  connectMcp?: () => void;
  settingsTrigger?: Ref<HTMLButtonElement>;
  editCardDefaults?: () => void;
  cardDefaults?: CardStyle;
  choice?: string;
  onChoose?: (value: string) => void;
}) {
  const current = useQuery({
    queryKey: ["projectSettings", id],
    queryFn: async () => settings.parse(await window.desktop.invoke("projectSettings", { id })),
    retry: false,
  });
  const [modelsOpened, setModelsOpened] = useState(view === "agentSettings");
  if (!current.data) {
    return (
      <p role="status">{current.isError ? "Could not load settings." : "Loading settings…"}</p>
    );
  }
  const { folder } = current.data;
  return (
    <section className="project-settings">
      {view === "projectSettings" && (
        <>
          <label>
            Project folder
            <input readOnly value={folder} title={folder} />
          </label>
          <AppearanceSetting showScope />
          {editCardDefaults && (
            <div className="row">
              <button className="soft" type="button" onClick={editCardDefaults}>
                Title card defaults…
              </button>
              <span className="text-(--dim)">
                {cardDefaults.family} · {cardDefaults.size} / {cardDefaults.subtitleSize} px
              </span>
            </div>
          )}
          {window.desktop?.onTranscript && <TranscriptAccess id={id} />}
          <h3 className="mt-5 mb-2 border-t border-(--line) pt-4">Agent</h3>
        </>
      )}
      <Tabs.Root
        defaultValue={view === "agentSettings" ? "models" : "network"}
        onValueChange={(tab) => {
          if (tab === "models") {
            setModelsOpened(true);
          }
        }}
        className="flex min-h-48 grow flex-col"
      >
        <Tabs.List aria-label="Agent settings" className="flex gap-2 border-b border-(--line)">
          <Tabs.Tab value="models">
            <Cpu /> Models
          </Tabs.Tab>
          <Tabs.Tab value="network">
            <Globe /> Network
          </Tabs.Tab>
          <Tabs.Tab value="skills">
            <BookOpen /> Skills
          </Tabs.Tab>
          <Tabs.Tab value="files">
            <FolderLock /> File access
          </Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="models" keepMounted className="px-1 pt-4 pb-1">
          {modelsOpened && <AgentModels id={id} choice={choice} onChoose={onChoose} />}
        </Tabs.Panel>
        <Tabs.Panel value="network" keepMounted>
          <NetworkSettings id={id} current={current.data} />
        </Tabs.Panel>
        <Tabs.Panel value="skills" keepMounted className="overflow-y-auto px-1 pt-5 pb-1">
          <ProjectSkills id={id} />
        </Tabs.Panel>
        <Tabs.Panel value="files" className="overflow-y-auto px-1 pt-5 pb-1">
          <div className="folder-setting">
            <label htmlFor="project-access" className="font-semibold">
              Project folder
            </label>
            <textarea id="project-access" readOnly rows={1} value={folder} />
          </div>
          <div className="folder-setting">
            <label htmlFor="global-access" className="font-semibold">
              Global assets folder
            </label>
            <textarea
              id="global-access"
              readOnly
              rows={1}
              value={current.data.globalAssetsDirectory}
            />
            <p className="mt-2 text-(--secondary)">
              Read-only. The agent can browse assets and propose a copy for your approval.
            </p>
          </div>
        </Tabs.Panel>
      </Tabs.Root>
      {view === "agentSettings" && connectMcp && (
        <div className="mt-3 shrink-0 border-t border-(--line) pt-3">
          <button type="button" className="soft" ref={settingsTrigger} onClick={connectMcp}>
            <Plug /> Connect an external agent via MCP
          </button>
        </div>
      )}
    </section>
  );
}

function listedSites(current: z.infer<typeof settings>): Array<DomainRule> {
  return [
    ...current.domains,
    ...(current.sites ?? []).map((host) => ({ host, includeSubdomains: false })),
  ];
}

function validateDomains(
  current: z.infer<typeof settings>,
  rules: Array<DomainRule>,
  host: string,
) {
  const next = host.trim()
    ? [...rules, { host: siteInput(host), includeSubdomains: false }]
    : rules;
  const publicRules = next.filter((rule) => !rule.host.includes("://"));
  const sites = next.filter((rule) => rule.host.includes("://")).map((rule) => rule.host);
  const parsed = z
    .object({
      domains: allowedDomains,
      sites: siteList.refine(
        (values) => new Set(values).size === values.length,
        "That site is already listed.",
      ),
    })
    .safeParse({ domains: publicRules, sites });
  const changed =
    !current.approved || JSON.stringify(next) !== JSON.stringify(listedSites(current));
  return {
    parsed,
    changed,
    next,
    canAdd: !!host.trim() && parsed.success,
    empty: !next.length && !current.temporarySites?.length,
  };
}

function NetworkSettings({ id, current }: { id: string; current: z.infer<typeof settings> }) {
  const { approved } = current;
  const client = useQueryClient();
  const key = ["projectSettings", id];
  const [draft, edit] = useState<Array<DomainRule>>();
  const [host, setHost] = useState("");
  const save = useMutation({
    mutationFn: async ({ domains, sites }: { domains: Array<DomainRule>; sites: Array<string> }) =>
      settings.parse(
        await window.desktop.invoke("saveProjectSettings", {
          id,
          domains,
          ...(current.sites || sites.length ? { sites } : null),
        }),
      ),
    onSuccess: async (saved) => {
      client.setQueryData(key, saved);
      edit(undefined);
      setHost("");
      await client.invalidateQueries({ queryKey: ["agentStatus", id] });
    },
  });
  const revoke = useMutation({
    mutationFn: async (origin: string) =>
      settings.parse(await window.desktop.invoke("revokeSite", { id, origin })),
    onSuccess: (saved) => {
      client.setQueryData(key, saved);
    },
  });
  const rules = draft ?? listedSites(current);
  const { parsed, changed, next, canAdd, empty } = validateDomains(current, rules, host);
  function update(next: Array<DomainRule>) {
    edit(next);
    save.reset();
  }
  return (
    <form
      className="flex h-full flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        if (canAdd) {
          update(next);
          setHost("");
        }
      }}
    >
      <div className="min-h-0 flex-1 overflow-y-auto px-1 py-5">
        <p className="mt-0 text-(--secondary)">
          Enter a site or IP address. HTTPS is the default. Private addresses are blocked unless you
          approve an exception for one site.
        </p>
        {!approved && (
          <p className="mb-3 text-(--warning)" role="alert">
            Access is blocked. Review and save these permissions to approve them on this computer.
          </p>
        )}
        <fieldset disabled={save.isPending || revoke.isPending}>
          <label htmlFor="allowed-domain" className="mt-4">
            Allowed sites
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
            <button className="soft" type="submit" disabled={!canAdd}>
              <Plus size={16} />
              Add
            </button>
          </div>
          <DomainList
            rules={rules}
            update={update}
            temporary={current.temporarySites}
            revoke={revoke.mutate}
          />
          {revoke.isError && <p role="alert">Could not revoke that permission. Try again.</p>}
          {empty && (
            <p className="mt-3 text-sm text-(--dim)">
              No sites allowed. External access is blocked.
            </p>
          )}
          {!parsed.success && (
            <p role="alert" className="mt-2 text-(--warning)">
              {parsed.error.issues[0].message}
            </p>
          )}
        </fieldset>
      </div>
      <footer className="shrink-0 border-t border-(--line) px-1 pt-4 pb-1">
        <div className="flex items-center justify-between gap-2">
          <button
            className="soft"
            type="button"
            disabled={save.isPending || (!rules.length && !host)}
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
            {save.isPending ? "Saving…" : "Save"}
          </button>
        </div>
        {save.isSuccess && (
          <p role="status" className="mt-3">
            Settings saved.
          </p>
        )}
        {save.isError && (
          <p role="alert" className="mt-3 text-(--warning)">
            Could not save settings. Check the site address, confirm access and try again.
          </p>
        )}
      </footer>
    </form>
  );
}

function DomainList({
  rules,
  update,
  temporary,
  revoke,
}: {
  temporary?: Array<string>;
  revoke: (origin: string) => void;
  rules: Array<DomainRule>;
  update: (next: Array<DomainRule>) => void;
}) {
  return (
    <ul aria-label="Allowed sites">
      {temporary?.map((origin) => (
        <li key={"session" + origin}>
          <div className="min-w-0 flex-1">
            <strong className="flex items-center gap-2">
              <Globe size={14} />
              <span className="wrap-anywhere">{siteLabel(origin)}</span>
            </strong>
            <span className="text-xs text-(--dim)">This session</span>
          </div>
          <button
            type="button"
            aria-label={"Revoke " + siteLabel(origin)}
            onClick={() => revoke(origin)}
          >
            <X size={16} />
          </button>
        </li>
      ))}
      {rules.map(({ host: domain, includeSubdomains }, index) => (
        <li key={domain}>
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <strong className="flex items-center gap-2">
              <Globe size={14} />
              <span className="wrap-anywhere">{siteLabel(domain)}</span>
            </strong>
            {siteOrigin.safeParse(domain).success ? (
              <span className="text-xs text-(--dim)">This project</span>
            ) : (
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
            )}
          </div>
          <button
            type="button"
            aria-label={"Remove " + siteLabel(domain)}
            title={"Remove " + siteLabel(domain)}
            onClick={() => update(rules.filter((_, i) => i !== index))}
          >
            <X size={16} />
          </button>
        </li>
      ))}
    </ul>
  );
}
