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
import { allowedDomains, storedDomains } from "./domains";

const settings = z.strictObject({
  folder: z.string(),
  globalAssetsDirectory: z.string(),
  domains: storedDomains,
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

function validateDomains(
  current: z.infer<typeof settings>,
  rules: Array<DomainRule>,
  host: string,
) {
  const parsed = allowedDomains.safeParse(
    host.trim() ? [...rules, { host, includeSubdomains: false }] : rules,
  );
  const changed =
    !current.approved || JSON.stringify(parsed.data) !== JSON.stringify(current.domains);
  return { parsed, changed };
}

function NetworkSettings({ id, current }: { id: string; current: z.infer<typeof settings> }) {
  const { domains, approved } = current;
  const client = useQueryClient();
  const key = ["projectSettings", id];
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
  const rules = draft ?? domains;
  const { parsed, changed } = validateDomains(current, rules, host);
  function update(next: Array<DomainRule>) {
    edit(next);
    save.reset();
  }
  return (
    <form
      className="flex h-full flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        if (host.trim() && parsed.success) {
          update(parsed.data);
          setHost("");
        }
      }}
    >
      <div className="min-h-0 flex-1 overflow-y-auto px-1 py-5">
        <p className="mt-0 text-(--secondary)">
          OpenShell allows read-only HTTPS access to these domains. It blocks connections to
          non-public IP addresses, including redirects.
        </p>
        {!approved && (
          <p className="mb-3 text-(--warning)" role="alert">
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
          <DomainList rules={rules} update={update} />
          {!rules.length && !host.trim() && (
            <p className="mt-3 text-sm text-(--dim)">
              No domains allowed. External access is blocked.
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
            Could not save settings. Finish any active request and check that the project folder is
            writable.
          </p>
        )}
      </footer>
    </form>
  );
}

function DomainList({
  rules,
  update,
}: {
  rules: Array<DomainRule>;
  update: (next: Array<DomainRule>) => void;
}) {
  return (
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
  );
}
