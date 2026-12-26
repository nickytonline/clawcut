import { useLocalCommand } from "./useLocalCommand";
import { useDeviceSettings, updateSettingsCache } from "./settings-query";
import { sessionId } from "./desktop-ipc";
import { Tabs } from "@base-ui/react/tabs";
import { useState } from "react";
import { useMachine } from "@xstate/react";
import { chatGPTSignIn, setupStatus } from "./chatgpt-sign-in";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Check, ExternalLink, LogOut, RefreshCw } from "lucide-react";
import { z } from "zod";
import { modelName } from "./model";

export function useModelPreference(id?: string) {
  const client = useQueryClient();
  const preference = useDeviceSettings((settings) => settings.modelChoice ?? "", !!id);
  const saveChoice = useMutation({
    scope: { id: "preferredModel" },
    mutationFn: async (choice: string) =>
      z
        .literal(choice)
        .parse(await window.desktop.invoke("chooseModel", { id: sessionId(id), choice })),
    onSuccess: (choice) => updateSettingsCache(client, { modelChoice: choice }),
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
    queryFn: async () => {
      const models = await window.desktop.invoke("models", { id: sessionId(id) });
      if (models === null) {
        throw Error("Ollama is unavailable");
      }
      return modelName.array().parse(models);
    },
  });
}

export function useChatGPTModels(id?: string) {
  return useQuery({
    queryKey: ["chatgptModels", id],
    enabled: Boolean(id),
    retry: false,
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
          <ChatGPTSubscription key={id} id={id} choice={choice} onChoose={onChoose} />
        </section>
      </Tabs.Panel>
    </Tabs.Root>
  );
}

function useChatGPTSignIn(id: string) {
  const client = useQueryClient();
  const models = useChatGPTModels(id);
  const { mutateAsync: launch } = useLocalCommand({
    mutationFn: async () =>
      z
        .int()
        .nonnegative()
        .nullable()
        .parse(await window.desktop.invoke("connectChatGPT", { id })),
  });
  const { mutateAsync: signOut } = useLocalCommand({
    mutationFn: async () =>
      z.boolean().parse(await window.desktop.invoke("signOutChatGPT", { id })),
  });
  const [state, send] = useMachine(chatGPTSignIn, {
    input: {
      launch: () => launch(),
      check: (since) =>
        client.fetchQuery({
          queryKey: ["chatgptSetupStatus", id, since],
          retry: false,
          gcTime: 0,
          queryFn: async () =>
            setupStatus.parse(await window.desktop.invoke("chatgptSetupStatus", { id, since })),
        }),
      refreshModels: () => void models.refetch(),
      signOut: () => signOut(),
    },
  });
  return { models, state, send };
}

function ChatGPTSubscription({ id, choice, onChoose }: ModelSettings) {
  const { models, state, send } = useChatGPTSignIn(id);
  const available = models.data ?? [];
  const waiting = state.matches("waiting");
  // Terminal can finish setup after Clawcut stops watching it.
  const setupElsewhere = (["launchFailed", "timedOut", "stopped"] as const).some((available) =>
    state.matches({ available }),
  );
  function feedback() {
    if (state.matches("opening")) {
      return { status: "Choose Open Terminal to continue." };
    }
    if (waiting) {
      return {
        status:
          "Finish sign-in in Terminal and approve plan sharing in your browser. Models will appear here automatically.",
      };
    }
    if (state.matches("signingOut")) {
      return { status: "Signing out of ChatGPT…" };
    }
    if (state.matches({ available: "signOutFailed" })) {
      return {
        error:
          "Couldn’t finish signing out. Your sign-in may still be on this computer. Try again.",
      };
    }
    if (state.matches({ available: "launchFailed" })) {
      return {
        error: (
          <>
            Couldn’t open Terminal. Run <code>npm run setup:chatgpt</code> in the Clawcut
            repository, then refresh models.
          </>
        ),
      };
    }
    if (state.matches({ available: "certificate" })) {
      return {
        error:
          "Sign-in stopped because OpenClaw couldn’t verify the certificate for auth.openai.com. Check your network’s certificate settings before retrying.",
      };
    }
    if (state.matches({ available: "failed" })) {
      return { error: "ChatGPT sign-in didn’t finish. Check Terminal for details and try again." };
    }
    if (state.matches({ available: "timedOut" })) {
      return {
        error:
          "Clawcut stopped waiting after 10 minutes. Check Terminal and refresh models when setup finishes.",
      };
    }
    if (models.isError) {
      return { error: "Couldn’t read the model list. Try refreshing." };
    }
    if (models.isFetching && !available.length) {
      return { status: "Loading ChatGPT models…" };
    }
    if (state.matches({ available: "signedOut" }) && !available.length) {
      return {
        status:
          "Signed out. The sign-in was removed from this computer. OpenClaw may still be listed under connected apps in your ChatGPT security settings.",
      };
    }
    if (!available.length) {
      return {
        status: setupElsewhere
          ? "Clawcut stopped checking. Refresh models when sign-in finishes in Terminal."
          : "You’re not signed in to ChatGPT.",
      };
    }
    if (state.matches({ available: "connected" })) {
      return { status: "ChatGPT is connected. Your model selection hasn’t changed." };
    }
    return {
      status: onChoose
        ? "Choose a model for the Agent panel."
        : "ChatGPT models are available in the Agent panel.",
    };
  }
  const { error, status } = feedback();
  return (
    <>
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          className="soft"
          disabled={!state.can({ type: "CONNECT" }) || models.isPending}
          onClick={() => send({ type: "CONNECT" })}
        >
          <ExternalLink />
          {available.length ? "Check connection" : "Connect to ChatGPT"}
        </button>
        {waiting && (
          <button type="button" className="soft" onClick={() => send({ type: "STOP_WAITING" })}>
            Stop waiting
          </button>
        )}
        {!waiting && (available.length > 0 || setupElsewhere || models.isError) && (
          <button
            type="button"
            className="soft"
            disabled={!state.can({ type: "REFRESH" }) || models.isFetching}
            onClick={() => send({ type: "REFRESH" })}
          >
            <RefreshCw /> Refresh models
          </button>
        )}
        {(available.length > 0 || state.matches({ available: "signOutFailed" })) && (
          <button
            type="button"
            className="soft"
            disabled={!state.can({ type: "SIGN_OUT" })}
            onClick={() => send({ type: "SIGN_OUT" })}
          >
            <LogOut /> Sign out
          </button>
        )}
        {(available.length > 0 || state.matches({ available: "signedOut" })) && (
          <button
            type="button"
            className="soft"
            onClick={() => void window.desktop.invoke("manageChatGPT", { id })}
          >
            <ExternalLink /> Manage in ChatGPT
          </button>
        )}
      </div>
      <p role={error ? "alert" : "status"} className="mt-3 mb-0">
        {error ?? status}
      </p>
      {available.length > 0 && (
        <ModelList names={available} prefix="@chatgpt/" choice={choice} onChoose={onChoose} />
      )}
    </>
  );
}
