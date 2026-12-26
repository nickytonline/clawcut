import { useLocalCommand } from "./useLocalCommand";
import { useDeviceSettings, updateSettingsCache } from "./settings-query";
import { sessionId } from "./desktop-ipc";
import { Tabs } from "@base-ui/react/tabs";
import { useState } from "react";
import { useMachine } from "@xstate/react";
import {
  subscriptionSignIn,
  profileStatus,
  setupStatus,
  subscriptions,
  selectedSubscription,
} from "./subscription-sign-in";
import type { Subscription } from "./subscription-sign-in";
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

export function useSubscriptionModels(plan: Subscription, id?: string) {
  return useQuery({
    queryKey: [plan.models, id],
    enabled: Boolean(id),
    retry: false,
    queryFn: async () =>
      modelName.array().parse(await window.desktop.invoke(plan.models, { id: sessionId(id) })),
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
      defaultValue={
        selectedSubscription(choice)?.tab ?? (choice === "@openai" ? "openai" : "ollama")
      }
      className="flex h-full min-h-0 flex-col gap-4"
    >
      <Tabs.List
        aria-label="Model providers"
        className="model-providers grid grid-cols-3 gap-1 rounded-lg bg-(--field) p-1"
      >
        <Tabs.Tab value="ollama">Ollama</Tabs.Tab>
        {Object.values(subscriptions).map((plan) => (
          <Tabs.Tab key={plan.key} value={plan.tab}>
            {plan.label}
          </Tabs.Tab>
        ))}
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
      {Object.values(subscriptions).map((plan) => (
        <Tabs.Panel
          key={plan.key}
          value={plan.tab}
          keepMounted
          className="overflow-y-auto px-1 pb-1"
        >
          <section aria-label={plan.name + " subscription"}>
            <h3>{plan.name} subscription</h3>
            {plan.key === "copilot" && (
              <p className="mt-2 text-(--secondary)">
                Use your GitHub account with Copilot access. Your plan and organization determine
                available models and usage charges.
              </p>
            )}
            <SubscriptionSettings
              key={id}
              plan={plan}
              id={id}
              choice={choice}
              onChoose={onChoose}
            />
          </section>
        </Tabs.Panel>
      ))}
    </Tabs.Root>
  );
}

function useSubscriptionSignIn(plan: Subscription, id: string) {
  const client = useQueryClient();
  const models = useSubscriptionModels(plan, id);
  const profileKey = ["subscriptionProfile", id, plan.key];
  const { mutateAsync: launch } = useLocalCommand({
    mutationFn: async () =>
      z
        .int()
        .nonnegative()
        .nullable()
        .parse(await window.desktop.invoke(plan.connect, { id })),
  });
  const { mutateAsync: signOut } = useLocalCommand({
    mutationFn: async () => z.boolean().parse(await window.desktop.invoke(plan.signOut, { id })),
  });
  const [state, send] = useMachine(subscriptionSignIn, {
    input: {
      launch: () => launch(),
      check: (since) =>
        client.fetchQuery({
          queryKey: [plan.status, id, since],
          retry: false,
          gcTime: 0,
          queryFn: async () =>
            setupStatus.parse(await window.desktop.invoke(plan.status, { id, since })),
        }),
      refreshModels: () => {
        void client.resetQueries({ queryKey: profileKey });
        void models.refetch();
      },
      signOut: () => signOut(),
    },
  });
  const profile = useQuery({
    queryKey: profileKey,
    enabled: state.matches("available"),
    retry: false,
    queryFn: async () =>
      profileStatus.parse(
        await window.desktop.invoke("subscriptionProfile", { id, provider: plan.key }),
      ),
  });
  const saved = profile.data === "saved";
  const canRemove = saved || profile.data === "unknown";
  const available = saved && !models.isError ? (models.data ?? []) : [];
  const waiting = state.matches("waiting");
  // Terminal can finish setup after Clawcut stops watching it.
  const setupElsewhere = (["launchFailed", "timedOut", "stopped"] as const).some((available) =>
    state.matches({ available }),
  );
  return { models, profile, state, send, saved, canRemove, available, waiting, setupElsewhere };
}

function SubscriptionActions({
  plan,
  signIn,
}: {
  plan: Subscription;
  signIn: ReturnType<typeof useSubscriptionSignIn>;
}) {
  const { models, profile, state, send, canRemove, waiting, setupElsewhere } = signIn;
  return (
    <div className="mt-3 flex flex-wrap gap-2">
      <button
        type="button"
        className="soft"
        disabled={!state.can({ type: "CONNECT" }) || profile.isPending || models.isPending}
        onClick={() => send({ type: "CONNECT" })}
      >
        <ExternalLink />
        {canRemove ? "Check connection" : "Connect to " + plan.name}
      </button>
      {waiting && (
        <button type="button" className="soft" onClick={() => send({ type: "STOP_WAITING" })}>
          Stop waiting
        </button>
      )}
      {!waiting && (canRemove || setupElsewhere || models.isError || profile.isError) && (
        <button
          type="button"
          className="soft"
          disabled={!state.can({ type: "REFRESH" }) || models.isFetching}
          onClick={() => send({ type: "REFRESH" })}
        >
          <RefreshCw /> Refresh models
        </button>
      )}
      {(canRemove || state.matches({ available: "signOutFailed" })) && (
        <button
          type="button"
          className="soft ml-auto"
          disabled={!state.can({ type: "SIGN_OUT" })}
          onClick={() => send({ type: "SIGN_OUT" })}
        >
          <LogOut /> Sign out
        </button>
      )}
    </div>
  );
}

function SubscriptionSettings({
  plan,
  id,
  choice,
  onChoose,
}: ModelSettings & { plan: Subscription }) {
  const signIn = useSubscriptionSignIn(plan, id);
  const { models, profile, state, saved, available, waiting, setupElsewhere } = signIn;
  function feedback() {
    if (state.matches("opening")) {
      return { status: "Choose Open Terminal to continue." };
    }
    if (waiting) {
      return {
        status:
          plan.key === "copilot"
            ? "Enter the one-time code from Terminal on GitHub. Keep Terminal open until your models appear."
            : "Finish sign-in in Terminal and approve plan sharing in your browser. Models will appear here automatically.",
      };
    }
    if (state.matches("signingOut")) {
      return { status: "Signing out of " + plan.name + "…" };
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
            Couldn’t open Terminal. Run <code>npm run setup:{plan.key}</code> in the Clawcut
            repository, then refresh models.
          </>
        ),
      };
    }
    if (plan.key === "chatgpt" && state.matches({ available: "certificate" })) {
      return {
        error:
          "Sign-in stopped because OpenClaw couldn’t verify the certificate for auth.openai.com. Check your network’s certificate settings before retrying.",
      };
    }
    if (profile.isPending) {
      return { status: "Checking the saved " + plan.name + " sign-in…" };
    }
    if (profile.data === "unknown") {
      return { error: "Couldn’t verify the saved sign-in. Check the connection or sign out." };
    }
    if (profile.isError) {
      return { error: "Couldn’t verify the saved sign-in. Check the connection or try again." };
    }
    if (state.matches({ available: "failed" }) && !saved) {
      return {
        error: plan.name + " sign-in didn’t finish. Check Terminal for details and try again.",
      };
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
      return { status: "Loading " + plan.name + " models…" };
    }
    if (state.matches({ available: "signedOut" }) && !saved) {
      return {
        status: "Signed out. The sign-in was removed from this computer.",
      };
    }
    if (!saved) {
      return {
        status: setupElsewhere
          ? "Clawcut stopped checking. Refresh models when sign-in finishes in Terminal."
          : "You’re not signed in to " + plan.name + ".",
      };
    }
    if (!available.length) {
      return {
        error:
          plan.name +
          " sign-in is saved. No models are available. Check the connection or sign out.",
      };
    }
    if (state.matches({ available: "connected" })) {
      return { status: plan.name + " is connected. Your model selection hasn’t changed." };
    }
    return {
      status: onChoose
        ? "Choose a model for the Agent panel."
        : plan.name + " models are available in the Agent panel.",
    };
  }
  const { error, status } = feedback();
  return (
    <>
      <SubscriptionActions plan={plan} signIn={signIn} />
      <p role={error ? "alert" : "status"} className="mt-3 mb-0">
        {error ?? status}
      </p>
      {available.length > 0 && (
        <ModelList
          names={available}
          prefix={"@" + plan.key + "/"}
          choice={choice}
          onChoose={onChoose}
        />
      )}
    </>
  );
}
