import { sessionId } from "./desktop-ipc";
import { Tabs } from "@base-ui/react/tabs";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Check, ExternalLink, RefreshCw } from "lucide-react";
import { z } from "zod";
import { modelName } from "./model";

export function useModelPreference(id?: string) {
  const client = useQueryClient();
  const preference = useQuery({
    queryKey: ["preferredModel"],
    enabled: Boolean(id),
    retry: false,
    queryFn: async () => {
      const settings = z
        .object({ modelChoice: z.string().optional() })
        .parse(await window.desktop.invoke("settings"));
      return settings.modelChoice ?? "";
    },
  });
  const saveChoice = useMutation({
    scope: { id: "preferredModel" },
    mutationFn: async (choice: string) =>
      z
        .literal(choice)
        .parse(await window.desktop.invoke("chooseModel", { id: sessionId(id), choice })),
    onSuccess: (choice) => client.setQueryData(["preferredModel"], choice),
  });
  const [selection, choose] = useState<{ id?: string; value: string }>();
  const choice = selection && selection.id === id ? selection.value : (preference.data ?? "");

  function selectModel(value: string) {
    choose({ id, value });
    if (id) {
      saveChoice.mutate(value);
    }
  }
  return { choice, preference, saveChoice, selectModel };
}

export function useOllamaModels(id?: string) {
  return useQuery({
    queryKey: ["models", id],
    enabled: Boolean(id),
    retry: false,
    queryFn: async () =>
      modelName.array().parse(await window.desktop.invoke("models", { id: sessionId(id) })),
  });
}

export function useChatGPTModels(id?: string, watch = false) {
  return useQuery({
    queryKey: ["chatgptModels", id],
    enabled: Boolean(id),
    retry: false,
    // Setup runs in Terminal. Only watch the local model list while the dialog is open.
    refetchInterval: watch ? 1500 : false,
    queryFn: async () =>
      modelName.array().parse(await window.desktop.invoke("chatgptModels", { id: sessionId(id) })),
  });
}

type ModelSettings = {
  id: string;
  choice?: string;
  onChoose?: (value: string) => void;
};

function ModelList({
  names,
  choice,
  onChoose,
  prefix = "",
}: Omit<ModelSettings, "id"> & {
  names: Array<string>;
  prefix?: string;
}) {
  return (
    <div className="mt-2 grid grid-cols-2 gap-1.5 px-1">
      {names.map((name) => {
        const value = prefix + name;
        const selected = value === choice;
        return (
          <button
            key={name}
            type="button"
            className="soft min-w-0"
            title={name}
            aria-pressed={selected}
            disabled={!onChoose}
            onClick={() => onChoose?.(value)}
          >
            <span className="mr-auto truncate">{name}</span>
            {selected ? <Check /> : <ArrowRight />}
          </button>
        );
      })}
    </div>
  );
}

export function AgentModels({ id, choice, onChoose }: ModelSettings) {
  const models = useOllamaModels(id);
  const available = models.data ?? [];
  return (
    <Tabs.Root
      defaultValue={choice?.startsWith("@") ? "openai" : "ollama"}
      className="flex h-full min-h-0 flex-col gap-4"
    >
      <Tabs.List
        aria-label="Model providers"
        className="model-providers grid grid-cols-2 gap-1 rounded-lg bg-(--field) p-1"
      >
        <Tabs.Tab value="ollama">Ollama</Tabs.Tab>
        <Tabs.Tab value="openai">OpenAI</Tabs.Tab>
      </Tabs.List>
      <Tabs.Panel value="ollama" keepMounted className="overflow-y-auto px-1 pb-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3>Local models</h3>
          <button
            type="button"
            className="soft"
            disabled={models.isFetching}
            onClick={() => void models.refetch()}
          >
            <RefreshCw className={models.isFetching ? "animate-spin" : ""} /> Refresh Ollama models
          </button>
        </div>
        <p role="status" className="my-2 text-(--secondary)">
          {models.isError
            ? "Ollama is unavailable. Start Ollama on this computer, then refresh."
            : models.isPending
              ? "Checking Ollama…"
              : available.length
                ? "Models run locally. Your choice applies across projects."
                : "No local models found. Install a model in Ollama, then refresh."}
        </p>
        {!models.isError && (
          <ModelList names={available} choice={choice || available[0]} onChoose={onChoose} />
        )}
      </Tabs.Panel>
      <Tabs.Panel value="openai" keepMounted className="overflow-y-auto px-1 pb-1">
        <section aria-label="ChatGPT subscription">
          <h3>ChatGPT subscription</h3>
          <ChatGPTSubscription id={id} choice={choice} onChoose={onChoose} />
        </section>
      </Tabs.Panel>
    </Tabs.Root>
  );
}

function ChatGPTSubscription({ id, choice, onChoose }: ModelSettings) {
  const connect = useMutation({
    mutationFn: async () =>
      z.boolean().parse(await window.desktop.invoke("connectChatGPT", { id })),
  });
  const failure = useQuery({
    queryKey: ["chatgptSetupError", id, connect.submittedAt],
    enabled: connect.data === true,
    retry: false,
    refetchInterval: (query) => (query.state.data ? false : 1500),
    queryFn: async () =>
      z
        .enum(["certificate", "failed"])
        .nullable()
        .parse(
          await window.desktop.invoke("chatgptSetupError", { id, since: connect.submittedAt }),
        ),
  });
  const models = useChatGPTModels(id, connect.data && !failure.data);
  const available = models.data ?? [];
  return (
    <>
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          className="soft"
          disabled={connect.isPending || models.isPending}
          onClick={() => connect.mutate()}
        >
          <ExternalLink />
          {available.length ? "Check connection" : "Connect to ChatGPT"}
        </button>
        <button type="button" className="soft" onClick={() => void models.refetch()}>
          <RefreshCw /> Refresh models
        </button>
      </div>
      {connect.isError && (
        <p role="alert">
          Couldn’t open Terminal. Run <code>npm run setup:chatgpt</code> in the Clawcut repository,
          then refresh models.
        </p>
      )}
      {failure.data ? (
        <p role="alert" className="mt-3 mb-0">
          {failure.data === "certificate"
            ? "Sign-in stopped because OpenClaw couldn’t verify the certificate for auth.openai.com. Check your network’s certificate settings before retrying."
            : "ChatGPT sign-in didn’t finish. Check Terminal for details and try again."}
        </p>
      ) : (
        <p role="status" className="mt-3 mb-0">
          {models.isError
            ? "Couldn’t read the model list. Try refreshing."
            : available.length
              ? onChoose
                ? "Choose a model for the Agent panel."
                : "ChatGPT models are available in the Agent panel."
              : connect.data
                ? "Finish sign-in in Terminal and approve plan sharing in your browser. Models will appear here automatically."
                : "Signing in won’t change your selected model."}
        </p>
      )}
      {available.length > 0 && (
        <ModelList names={available} prefix="@chatgpt/" choice={choice} onChoose={onChoose} />
      )}
    </>
  );
}
