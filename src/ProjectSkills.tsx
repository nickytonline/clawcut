import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, X } from "lucide-react";
import { projectSkills } from "./skills";
import type { Skill } from "./skills";

export function useProjectSkills(id?: string) {
  return useQuery({
    queryKey: ["skills", id],
    enabled: Boolean(id),
    retry: false,
    queryFn: async () => projectSkills.parse(await window.desktop.invoke("skills", { id })),
  });
}

type Change =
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
      <p className="mt-0 text-zinc-300">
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
        <p role="alert" className="text-amber-300">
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
                <small>Manual only</small>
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
              <small className="shrink-0 text-zinc-400">Built-in</small>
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
