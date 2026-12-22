import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, X } from "lucide-react";
import { projectSkills } from "./skills";
import type { Skill, SkillDraft } from "./skills";

export function useProjectSkills(id?: string) {
  return useQuery({
    queryKey: ["skills", id],
    enabled: Boolean(id),
    retry: false,
    queryFn: async () => projectSkills.parse(await window.desktop.invoke("skills", { id })),
  });
}

type Change =
  | { action: "share"; item: Skill; enabled: boolean }
  | { action: "add" }
  | { action: "approve"; item: Skill }
  | { action: "remove"; name: string }
  | { action: "automatic"; name: string; enabled: boolean };

export function ProjectSkills({ id }: { id: string }) {
  const client = useQueryClient();
  const list = useProjectSkills(id);
  const save = useMutation({
    mutationFn: async (change: Change) =>
      projectSkills.nullable().parse(await window.desktop.invoke("updateSkills", { id, change })),
    onSuccess: (items) => {
      if (items) {
        client.setQueryData(["skills", id], items);
      }
    },
    onError: () => client.invalidateQueries({ queryKey: ["skills", id] }),
  });
  const adding = save.isPending && save.variables.action === "add";
  const error = save.error ?? list.error;
  return (
    <section aria-label="Project skills">
      <p className="mt-0 text-(--secondary)">
        Choose a folder containing SKILL.md or a Markdown file. Clawcut copies it into
        <code> skills/</code> in this project. Scripts never run.
      </p>
      <button
        type="button"
        className="soft"
        disabled={!list.data || save.isPending}
        onClick={() => save.mutate({ action: "add" })}
      >
        <Plus /> {adding ? "Adding skill…" : "Add a skill"}
      </button>
      {error && (
        <p role="alert" className="text-(--warning)">
          {error.message.replace(/^Error invoking remote method 'editor': (?:Error: )?/, "")}
        </p>
      )}
      {list.isPending && <p role="status">Loading skills…</p>}
      {list.data && list.data.length > 0 && (
        <p className="my-4">
          Type /name in chat or choose a skill from Prompts. Automatic matching uses the words in
          your current request.
        </p>
      )}
      <ul aria-label="Installed skills">
        {list.data?.map((item) => (
          <li key={item.name}>
            <div className="min-w-0 grow wrap-anywhere">
              <details>
                <summary className="cursor-pointer font-semibold">/{item.name}</summary>
                <pre className="my-2 select-text">{item.instructions}</pre>
                {item.compatibility && <p>{item.compatibility}</p>}
                {item.recipe && (
                  <pre className="my-2 select-text">
                    {JSON.stringify(item.recipe.steps, null, 2)}
                  </pre>
                )}
                {item.approved && !item.builtIn && (
                  <label className="my-2 block">
                    <input
                      type="checkbox"
                      aria-label={`Share /${item.name} over MCP`}
                      checked={!!item.shared}
                      disabled={save.isPending}
                      onChange={(e) =>
                        save.mutate({ action: "share", item, enabled: e.target.checked })
                      }
                    />{" "}
                    Share /{item.name} over MCP
                    <small className="block">
                      Local clients can read these instructions and settings and may send them to
                      their model. Supporting files stay private.
                    </small>
                  </label>
                )}
                {!item.approved && (
                  <button
                    type="button"
                    className="soft"
                    disabled={save.isPending}
                    onClick={() => save.mutate({ action: "approve", item })}
                  >
                    Enable on this computer
                  </button>
                )}
              </details>
              <p className="my-2">{item.description}</p>
              {!item.approved ? (
                <small>Expand to review before use</small>
              ) : item.manualOnly ? (
                <small>{item.recipe ? "Replay locally · manual only" : "Manual only"}</small>
              ) : (
                <label>
                  <input
                    type="checkbox"
                    disabled={save.isPending}
                    checked={item.automatic}
                    aria-label={`Use /${item.name} automatically`}
                    onChange={(event) =>
                      save.mutate({
                        action: "automatic",
                        name: item.name,
                        enabled: event.target.checked,
                      })
                    }
                  />
                  Use automatically
                </label>
              )}
            </div>
            {item.builtIn ? (
              <small className="shrink-0 text-(--dim)">Built-in</small>
            ) : (
              <button
                type="button"
                title={`Move skills/${item.name} to Trash`}
                aria-label={`Remove /${item.name}`}
                disabled={save.isPending}
                onClick={() => save.mutate({ action: "remove", name: item.name })}
              >
                <X />
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function SkillDraftReview({ id, draft }: { id: string; draft: SkillDraft }) {
  const client = useQueryClient();
  const list = useProjectSkills(id);
  const installed = list.data?.find((item) => item.name === draft.name);
  const save = useMutation({
    mutationFn: async () =>
      projectSkills.parse(
        await window.desktop.invoke("updateSkills", {
          id,
          change: { action: "saveDraft", draft },
        }),
      ),
    onSuccess: (items) => client.setQueryData(["skills", id], items),
  });
  const matches =
    installed?.approved &&
    installed.instructions === draft.instructions &&
    installed.description === draft.description;
  return (
    <details className="mt-2 rounded border border-(--line) p-2">
      <summary className="cursor-pointer break-words font-medium text-(--text)">
        Review /{draft.name}
      </summary>
      <p>{draft.description}</p>
      <div
        className="max-h-56 overflow-auto whitespace-pre-wrap break-words text-xs text-(--secondary)"
        tabIndex={0}
      >
        {draft.instructions}
      </div>
      {installed ? (
        <p role="status">
          {matches
            ? "Saved. Use /" + draft.name + " with a new request."
            : "This name is taken. Ask for a different name."}
        </p>
      ) : (
        <>
          <p>
            Save these instructions to this project for manual use. Review them before approving.
          </p>
          <button
            type="button"
            className="primary"
            disabled={save.isPending || !list.isSuccess}
            onClick={() => save.mutate()}
          >
            {save.isPending ? "Saving…" : "Save and approve skill"}
          </button>
        </>
      )}
      {save.error && <p role="alert">{save.error.message}</p>}
    </details>
  );
}
