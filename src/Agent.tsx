import { useState, useRef, useEffect } from "react";
import { ArrowUp, ChevronDown, ListVideo, MessageSquareText, Scissors } from "lucide-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { modelName, conversation, apply, context, reply, compile } from "./model";
import type { Project, Reply } from "./model";
import { Button, Modal } from "./ui";
export function Agent({
  project,
  at,
  selected,
  id,
  edit,
  save,
}: {
  project: Project;
  at: number;
  selected?: string;
  id?: string;
  edit: (p: Project) => void;
  save: () => void;
}) {
  const [choice, choose] = useState(""),
    [text, setText] = useState(""),
    [inspect, setInspect] = useState(false);
  const models = useQuery({
    queryKey: ["models", id],
    enabled: Boolean(id),
    retry: false,
    queryFn: async () => modelName.array().parse(await window.desktop.invoke("models", { id })),
  });
  const prior = useQuery({
    queryKey: ["conversation", id],
    enabled: Boolean(id),
    queryFn: async () => conversation.parse(await window.desktop.invoke("conversation", { id })),
  });
  const available = models.data?.length ? models.data : ["qwen2.5:7b"];
  const remote = choice === "@openai";
  const model = remote ? "gpt-4.1-mini" : available.includes(choice) ? choice : available[0];
  const [result, setResult] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const [proposal, setProposal] = useState<{ p: Project; edits: Reply["edits"] }>();
  const [error, setError] = useState("");
  const task = useMutation({
    mutationFn: async ({ question, base }: { question: string; base: Project }) => {
      if (!id) {
        throw Error("Choose a saved project first");
      }
      return reply.parse(
        await window.desktop.invoke("ask", {
          project: base,
          id,
          question,
          at,
          selected,
          remote,
          model,
        }),
      );
    },
    onSuccess: (r, v) => {
      void prior.refetch();
      if (r.edits.length) {
        setProposal({ p: v.base, edits: r.edits });
      }
    },
    onError: (e, v) => {
      setError(e.message.replace(/^Error invoking remote method 'editor': (?:Error: )?/, ""));
      setText(v.question);
    },
  });
  useEffect(() => {
    if (list.current) {
      list.current.scrollTop = list.current.scrollHeight;
    }
  }, [prior.data, task.isPending, proposal, error]);
  const prompt = context(project, text, at, selected);
  function send() {
    if (!id) {
      save();
      return;
    }
    if (!text.trim() || task.isPending) {
      return;
    }
    setResult("");
    setError("");
    setProposal(undefined);
    task.mutate({ question: text, base: project });
    setText("");
  }
  return (
    <aside className="agent pane">
      <div className="panel-title row">
        <h2>Agent</h2>
        <div className="provider">
          <span className={remote ? "remote" : ""} />
          <select
            aria-label="Model provider"
            value={remote ? "@openai" : model}
            onFocus={() => {
              if (id) {
                void models.refetch();
              }
            }}
            disabled={task.isPending}
            onChange={(e) => choose(e.target.value)}
          >
            {available.map((m) => (
              <option value={m} key={m}>
                Ollama · {m}
              </option>
            ))}
            <option value="@openai">OpenAI · gpt-4.1-mini</option>
          </select>
          <ChevronDown />
        </div>
      </div>
      <div ref={list} className="grow overflow-auto px-4 pb-3">
        {!prior.data?.length && !task.isPending ? (
          <div className="welcome">
            <h3>How can I help?</h3>
            <p>Ask about your timeline, suggest edits, or work through review notes.</p>
            {[
              [ListVideo, "Summarize this cut"],
              [Scissors, "Suggest tighter trims"],
              [MessageSquareText, "Review open notes"],
            ].map(([Icon, label]) => (
              <button
                type="button"
                className="suggest"
                key={String(label)}
                onClick={() => setText(String(label))}
              >
                <Icon />
                {String(label)}
              </button>
            ))}
          </div>
        ) : (
          prior.data?.map((m, i) => (
            <div key={i} className="message">
              <strong>{m.question}</strong>
              <p>{m.answer}</p>
              <small>{m.model}</small>
            </div>
          ))
        )}
        {task.isPending && <p role="status">{task.variables.question} · Reviewing timeline…</p>}
        {prior.error && <p>Could not load project conversation.</p>}
        {result && <p>{result}</p>}
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        {proposal && (
          <div className="proposal">
            <h3>Proposed changes</h3>
            {proposal.edits.map((e, i) => {
              const c = compile(proposal.p).clips.findIndex((c) => "id" in e && e.id === c.id);
              return (
                <p key={i}>
                  {c >= 0 ? "Clip " + (c + 1) + " · " : ""}
                  {e.op} ·{" "}
                  {Object.entries(e)
                    .filter(([k]) => k !== "op")
                    .map(([k, v]) => (k === "id" && c >= 0 ? "" : k + " " + String(v)))
                    .join(" ")}
                </p>
              );
            })}
            {proposal.p !== project ? (
              <p>Timeline changed. Ask again to refresh.</p>
            ) : (
              <button
                type="button"
                className="primary"
                onClick={() => {
                  try {
                    edit(apply(project, proposal.edits));
                    setResult("Applied " + proposal.edits.length + " changes. Use Undo to revert.");
                    setProposal(undefined);
                  } catch (error_) {
                    setError(String(error_));
                  }
                }}
              >
                Apply edits
              </button>
            )}
            <button type="button" onClick={() => setProposal(undefined)}>
              Dismiss
            </button>
          </div>
        )}
      </div>
      <div className="composer">
        {remote && (
          <p>
            OpenAI will receive your question, clip timings, settings and notes. Review before
            sending.
          </p>
        )}
        {id && !remote && (models.isError || models.data?.length === 0) && (
          <button type="button" className="context" onClick={() => void models.refetch()}>
            Ollama unavailable · Retry
          </button>
        )}
        <textarea
          disabled={task.isPending}
          aria-label="Ask the agent"
          placeholder="Ask the agent…"
          value={text}
          maxLength={1500}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
        />
        <div className="row">
          <button type="button" className="context" onClick={() => setInspect(true)}>
            <ListVideo /> Timeline context
          </button>
          <Button
            label={id ? "Send request" : "Choose a project folder to ask the agent"}
            variant="secondary"
            className="send"
            disabled={!text.trim() || task.isPending}
            onClick={send}
          >
            <ArrowUp />
          </Button>
        </div>
      </div>
      {inspect && (
        <Modal title="Timeline context" close={() => setInspect(false)}>
          <p>
            This is the project text included with your question. Media, paths and transcript
            phrases stay local. The last 100 exchanges are stored in this project and excluded from
            new requests.
          </p>
          <pre>{JSON.stringify(JSON.parse(prompt), null, 2)}</pre>
        </Modal>
      )}
    </aside>
  );
}
