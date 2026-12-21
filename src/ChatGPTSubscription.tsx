import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowRight, ExternalLink, RefreshCw } from "lucide-react";
import { z } from "zod";
import { modelName } from "./model";

export function useChatGPTModels(id?: string, watch = false) {
  return useQuery({
    queryKey: ["chatgptModels", id],
    enabled: Boolean(id),
    retry: false,
    // Setup runs in Terminal. Only watch the local model list while the dialog is open.
    refetchInterval: watch ? 1500 : false,
    queryFn: async () =>
      modelName.array().parse(await window.desktop.invoke("chatgptModels", { id })),
  });
}

export function ChatGPTSubscription({
  id,
  onChoose,
}: {
  id: string;
  onChoose?: (name: string) => void;
}) {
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
      <p>
        Use your ChatGPT subscription through OpenClaw. No API key is needed. When you send a
        message, ChatGPT receives the timeline text shown in the Agent panel. Media stays on this
        computer.
      </p>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="soft"
          disabled={connect.isPending || models.isPending}
          onClick={() => connect.mutate()}
        >
          <ExternalLink />
          {available.length ? "Check connection" : "Sign in with ChatGPT"}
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
      {onChoose && available.length > 0 && (
        <div className="mt-2 grid max-h-56 gap-1 overflow-y-auto p-1">
          {available.map((name) => (
            <button key={name} type="button" className="soft" onClick={() => onChoose(name)}>
              <span className="mr-auto truncate">{name}</span>
              <ArrowRight />
            </button>
          ))}
        </div>
      )}
    </>
  );
}
