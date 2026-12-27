import { TranscriptAccess } from "./TranscriptAccess";
import { ProjectRenderLimits } from "./ProjectRenderLimits";
import type { LimitFormGuard } from "./ProjectRenderLimits";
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
import { domainsWithGrants, sessionGrants, storedDomains } from "./domains";

const settings = z.strictObject({
  folder: z.string(),
  globalAssetsDirectory: z.string(),
  domains: storedDomains,
  sessionGrants: sessionGrants.optional(),
  sites: siteList.optional(),
  temporarySites: siteList.optional(),
  approved: z.boolean(),
});

export default function ProjectSettings({
  id,
  view = "projectSettings",
  connectMcp,
  settingsTrigger,
  limitGuard,
  editCardDefaults,
  cardDefaults = systemCardStyle,
  choice,
  onChoose,
}: {
  id: string;
  view?: "agentSettings" | "projectSettings" | "renderLimits";
  connectMcp?: () => void;
  settingsTrigger?: Ref<HTMLButtonElement>;
  limitGuard?: Ref<LimitFormGuard>;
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
    <section className="project-settings overflow-y-auto">
      {view !== "agentSettings" && (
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
          <ProjectRenderLimits
            id={id}
            key={id}
            defaultOpen={view === "renderLimits"}
            guard={limitGuard}
          />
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

function listedSites(
  current: Pick<z.infer<typeof settings>, "domains" | "sites">,
): Array<DomainRule> {
  return [
    ...current.domains,
    ...(current.sites ?? []).map((host) => ({ host, includeSubdomains: false })),
  ];
}

function validateDomains(
  current: z.infer<typeof settings>,
  rules: Array<DomainRule>,
  host: string,
  pathPrefix: string,
) {
  const next =
    host.trim() || pathPrefix
      ? [
          ...rules,
          { host: siteInput(host), includeSubdomains: false, pathPrefix: pathPrefix || undefined },
        ]
      : rules;
  const publicRules = next.filter((rule) => !rule.host.includes("://"));
  const sites = next.filter((rule) => rule.host.includes("://")).map((rule) => rule.host);
  const parsed = z
    .object({
      domains: domainsWithGrants(current.sessionGrants),
      sites: siteList.refine(
        (values) => new Set(values).size === values.length,
        "That site is already listed.",
      ),
    })
    .refine(
      () => !next.some((rule) => rule.host.includes("://") && rule.pathPrefix),
      "Leave the path blank for this site.",
    )
    .safeParse({ domains: publicRules, sites });
  const changed =
    !current.approved || JSON.stringify(next) !== JSON.stringify(listedSites(current));
  const issue = parsed.error?.issues[0];
  const field = issue?.path[1] === publicRules.length - 1 ? issue?.path.at(-1) : undefined;
  return {
    next: parsed.success ? listedSites(parsed.data) : next,
    parsed,
    issue,
    field,
    canAdd: !!host.trim() && parsed.success,
    canClear: !!(rules.length || host || pathPrefix),
    canSave: changed && parsed.success,
  };
}

function NetworkSettings({ id, current }: { id: string; current: z.infer<typeof settings> }) {
  const { approved } = current;
  const client = useQueryClient();
  const key = ["projectSettings", id];
  const [draft, edit] = useState<Array<DomainRule>>();
  const [host, setHost] = useState("");
  const [prefix, setPrefix] = useState("");
  function clearInput() {
    setHost("");
    setPrefix("");
  }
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
      clearInput();
      await client.invalidateQueries({ queryKey: ["agentStatus", id] });
    },
  });
  const revoke = useMutation({
    mutationFn: async (rule?: DomainRule) =>
      settings.parse(await window.desktop.invoke("revokeNetworkGrant", { id, rule })),
    onSuccess: (saved) => {
      client.setQueryData(key, saved);
      save.reset();
    },
    onError: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: key }),
        client.invalidateQueries({ queryKey: ["agentStatus", id] }),
      ]);
    },
  });
  const removeSite = useMutation({
    mutationFn: async (origin: string) =>
      settings.parse(await window.desktop.invoke("revokeSite", { id, origin })),
    onSuccess: (saved) => {
      client.setQueryData(key, saved);
    },
  });
  const busy = save.isPending || revoke.isPending || removeSite.isPending;
  const rules = draft ?? listedSites(current);
  const { next, parsed, issue, field, canAdd, canClear, canSave } = validateDomains(
    current,
    rules,
    host,
    prefix,
  );
  function update(next: Array<DomainRule>) {
    edit(next);
    save.reset();
  }
  return (
    <form
      className="flex h-full flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy && canAdd && parsed.success) {
          update(next);
          clearInput();
        }
      }}
    >
      <div className="min-h-0 flex-1 overflow-y-auto px-1 py-3">
        <SessionGrants
          grants={[
            ...(current.sessionGrants ?? []),
            ...(current.temporarySites ?? []).map((host) => ({ host, includeSubdomains: false })),
          ]}
          disabled={busy}
          revoke={(rule) =>
            rule && siteOrigin.safeParse(rule.host).success
              ? removeSite.mutate(rule.host)
              : revoke.mutate(rule)
          }
          failed={revoke.isError || removeSite.isError}
        />
        <h4 className="mt-3 border-t border-(--line) pt-3 font-semibold">Saved for this project</h4>
        <p className="mt-1 mb-3 text-(--secondary)">
          Enter a site or IP address. HTTPS is the default. A private address needs separate
          approval. Leave the path blank for the whole site.
        </p>
        {!approved && (
          <p className="mb-3 text-(--warning)" role="alert">
            Access is blocked. Review and save these permissions to approve them on this computer.
          </p>
        )}
        <fieldset disabled={busy}>
          <div className="network-rule grid grid-cols-[1fr_1fr_auto] items-end gap-2">
            <label>
              Allowed sites
              <input
                id="allowed-domain"
                spellCheck={false}
                autoCapitalize="none"
                autoCorrect="off"
                placeholder="example.com"
                value={host}
                aria-invalid={field === "host"}
                onChange={(event) => {
                  setHost(event.target.value);
                  save.reset();
                }}
              />
            </label>
            <label>
              Path prefix
              <input
                spellCheck={false}
                autoCapitalize="none"
                autoCorrect="off"
                placeholder="/images"
                value={prefix}
                aria-invalid={field === "pathPrefix"}
                onChange={(event) => {
                  setPrefix(event.target.value);
                  save.reset();
                }}
              />
            </label>
            <button className="soft" type="submit" disabled={!canAdd}>
              <Plus size={16} />
              Add
            </button>
          </div>
          <DomainList rules={rules} update={update} invalid={issue?.path[1]} />
          {!canClear && <p className="mt-3 text-sm text-(--dim)">No saved sites.</p>}
          {issue && (
            <p role="alert" className="mt-2 text-(--warning)">
              {issue.message}
            </p>
          )}
        </fieldset>
      </div>
      <footer className="shrink-0 border-t border-(--line) px-1 pt-4 pb-1">
        <div className="flex items-center justify-between gap-2">
          <button
            className="soft"
            type="button"
            disabled={busy || !canClear}
            onClick={() => {
              update([]);
              clearInput();
            }}
          >
            Clear list
          </button>
          <button
            className="primary"
            type="button"
            disabled={busy || !canSave}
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
            Could not save settings. Finish any active request and check that the project folder is
            writable.
          </p>
        )}
      </footer>
    </form>
  );
}

function SessionGrants({
  grants,
  disabled,
  revoke,
  failed,
}: {
  grants: Array<DomainRule>;
  disabled: boolean;
  revoke: (rule?: DomainRule) => void;
  failed: boolean;
}) {
  return (
    <fieldset disabled={disabled}>
      <div className="flex flex-wrap items-center justify-between gap-1">
        <h4 className="font-semibold">Active session grants (temporary)</h4>
        {grants.length > 0 && (
          <button type="button" className="soft" onClick={() => revoke(undefined)}>
            Clear session grants
          </button>
        )}
      </div>
      {grants.length ? (
        <>
          <p className="mt-1 text-(--secondary)">These expire when you close or switch projects.</p>
          <ul aria-label="Active session grants">
            {grants.map((rule) => {
              const scope = siteLabel(rule.host) + (rule.pathPrefix ?? "");
              return (
                <li key={scope}>
                  <span className="min-w-0 flex-1 wrap-anywhere">{scope}</span>
                  <button
                    type="button"
                    className="soft"
                    aria-label={"Revoke " + scope}
                    onClick={() => revoke(rule)}
                  >
                    Revoke
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      ) : (
        <p className="mt-1 text-(--dim)">No temporary access.</p>
      )}
      {failed && (
        <p className="mt-2 text-(--warning)" role="alert">
          Could not confirm the update. Check the active grants and try again.
        </p>
      )}
    </fieldset>
  );
}

function DomainList({
  rules,
  update,
  invalid,
}: {
  rules: Array<DomainRule>;
  update: (next: Array<DomainRule>) => void;
  invalid: PropertyKey | undefined;
}) {
  return (
    <ul aria-label="Allowed sites">
      {rules.map(({ host: domain, includeSubdomains, pathPrefix }, index) => (
        <li key={domain + "/" + index}>
          {siteOrigin.safeParse(domain).success ? (
            <strong className="flex flex-1 items-center gap-2">
              <Globe size={14} />
              <span className="wrap-anywhere">{siteLabel(domain)}</span>
            </strong>
          ) : (
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="flex flex-wrap justify-between gap-1">
                <strong className="flex min-w-0 items-center gap-2">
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
              <label>
                <span className="shrink-0">Path prefix</span>
                <input
                  spellCheck={false}
                  autoCapitalize="none"
                  autoCorrect="off"
                  aria-label={"Path prefix for " + domain}
                  placeholder="Whole host"
                  aria-invalid={invalid === index}
                  value={pathPrefix ?? ""}
                  onChange={(event) =>
                    update(
                      rules.map((rule, i) =>
                        i === index
                          ? { ...rule, pathPrefix: event.target.value || undefined }
                          : rule,
                      ),
                    )
                  }
                />
              </label>
            </div>
          )}
          <button
            type="button"
            aria-label={"Remove " + siteLabel(domain) + (pathPrefix ?? "")}
            title={"Remove " + siteLabel(domain) + (pathPrefix ?? "")}
            onClick={() => update(rules.filter((_, i) => i !== index))}
          >
            <X size={16} />
          </button>
        </li>
      ))}
    </ul>
  );
}
