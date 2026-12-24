import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { time } from "./model";
import type { Project } from "./model";
import { sessionId } from "./desktop-ipc";
import type { DesktopCommands } from "./desktop-ipc";

const update = z.object({
  id: z.string(),
  status: z.object({
    status: z.enum(["idle", "queued", "running", "complete", "paused", "unavailable", "failed"]),
    version: z.int(),
    revision: z.string(),
    paused: z.boolean(),
    shared: z.boolean(),
    local: z.boolean(),
    done: z.int(),
    total: z.int(),
    sources: z.int(),
    ready: z.int(),
  }),
});
const page = z.object({
  phrases: z.array(
    z.object({
      assetId: z.string(),
      clipId: z.string().optional(),
      text: z.string(),
      start: z.int(),
      end: z.int(),
      matchStart: z.int().optional(),
    }),
  ),
  next: z.int().optional(),
});

type Event = DesktopCommands["transcriptControl"]["input"]["event"];
export function useTranscript(
  id: string | undefined,
  revision: string,
  project: Project,
  busy: boolean,
) {
  const client = useQueryClient();
  const desktop = window.desktop;
  const queryKey = ["speech", id];
  const { data } = useQuery<z.infer<typeof update>["status"]>({
    queryKey,
    enabled: false,
    gcTime: 0,
  });
  const { mutate, isPending, isError } = useMutation({
    mutationFn: (event: Event) => desktop.invoke("transcriptControl", { id: sessionId(id), event }),
    onSuccess: (_, event) => {
      if (event.type === "RESUME") {
        return client.invalidateQueries({ queryKey: ["transcript", id] });
      }
    },
    gcTime: 0,
  });
  useEffect(() => {
    if (!id || !desktop?.onTranscript) {
      return;
    }
    return desktop.onTranscript((message) => {
      const result = update.safeParse(message);
      if (result.success && result.data.id === id) {
        client.setQueryData(["speech", id], result.data.status);
      }
    });
  }, [client, desktop, id]);
  useEffect(() => {
    if (id && desktop?.onTranscript) {
      mutate({ type: "SYNC", revision, project, busy });
    }
  }, [desktop, id, revision, project, busy, mutate]);
  return {
    available: Boolean(id && desktop?.onTranscript),
    status: data?.revision === revision ? data : undefined,
    send: mutate,
    isPending,
    isError,
  };
}

const labels = {
  idle: "No dialogue sources",
  queued: "Waiting for idle time",
  running: "Transcribing locally",
  paused: "Paused",
  complete: "Processed",
  unavailable: "Install Whisper and its base model to continue.",
  failed: "Some recordings could not be processed.",
};
export function Transcript({
  id,
  revision,
  speech,
  project,
  jump,
}: {
  id: string;
  revision: string;
  speech: ReturnType<typeof useTranscript>;
  project: Project;
  jump: (at: number) => void;
}) {
  const { status: s, send, isPending, isError } = speech;
  const [search, filter] = useState("");
  const [source, choose] = useState("");
  const [offset, setOffset] = useState(0);
  const { data, isError: failed } = useQuery({
    queryKey: ["transcript", id, revision, s?.version, source, offset, search],
    queryFn: async () =>
      page.parse(
        await window.desktop.invoke("transcriptPage", {
          id,
          revision,
          query: { assetId: source || undefined, offset, search: search.trim() || undefined },
        }),
      ),
    enabled: !!s,
    retry: false,
    gcTime: 0,
  });
  if (!s) {
    return <p role="status">{isError ? "Transcript unavailable." : "Checking recordings…"}</p>;
  }
  const retry = s.status === "failed" || s.status === "unavailable";
  return (
    <div className="grid min-w-0 gap-3">
      <div className="flex items-center justify-between gap-3">
        <span role="status">
          {labels[s.status]} · {s.ready}/{s.sources} sources
        </span>
        <button
          type="button"
          disabled={isPending}
          onClick={() => send({ type: retry || s.paused ? "RESUME" : "PAUSE" })}
        >
          {retry ? "Retry" : s.paused ? "Resume" : "Pause"}
        </button>
      </div>
      {s.total > 0 && (
        <label>
          Timeline dialogue · {Math.floor((100 * s.done) / s.total)}%
          <progress
            className="w-full"
            aria-label="Dialogue processed"
            value={s.done}
            max={s.total}
          />
        </label>
      )}
      <p className="text-[var(--dim)]">
        Whisper caches timed speech on this Mac. Music tracks are skipped. Access below lasts until
        this project closes. External clients may forward text. Agent replies can become part of
        later chat context.
      </p>
      <label>
        <input
          type="checkbox"
          disabled={isPending}
          checked={s.local}
          onChange={(e) => send({ type: "ACCESS", local: e.target.checked, shared: s.shared })}
        />{" "}
        Allow the local Ollama agent to read speech
      </label>
      <label>
        <input
          type="checkbox"
          disabled={isPending}
          checked={s.shared}
          onChange={(e) => send({ type: "ACCESS", local: s.local, shared: e.target.checked })}
        />{" "}
        Share speech with local MCP clients
      </label>
      <select
        className="min-w-0 rounded-md border border-(--border) bg-(--field) p-2"
        aria-label="Transcript source"
        value={source}
        onChange={(e) => {
          choose(e.target.value);
          setOffset(0);
        }}
      >
        <option value="">Current timeline</option>
        {project.assets
          .filter(
            (a) =>
              a.audio &&
              (!project.clips.some((c) => c.asset === a.id) ||
                project.clips.some((c) => c.asset === a.id && c.track !== "music")),
          )
          .map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
      </select>
      <input
        className="min-w-0 rounded-md border border-(--border) bg-(--field) p-2"
        type="search"
        placeholder="Find spoken words"
        aria-label="Find spoken words"
        value={search}
        maxLength={120}
        onChange={(e) => {
          filter(e.target.value);
          setOffset(0);
        }}
      />
      <div className="grid max-h-60 gap-1 overflow-auto">
        {data?.phrases.map(({ assetId, clipId, text, start, matchStart = start }) => {
          const key = [clipId ?? assetId, start, matchStart].join("/");
          return source ? (
            <p key={key}>
              {time(matchStart)} {text}
            </p>
          ) : (
            <button
              type="button"
              key={key}
              className="h-auto justify-start gap-2 py-2 text-left whitespace-normal wrap-anywhere"
              onClick={() => jump(matchStart)}
            >
              <kbd>{time(matchStart)}</kbd> {text}
            </button>
          );
        })}
        {data && !data.phrases.length && <p>No matching speech in processed audio.</p>}
        {(failed || isError) && <p role="alert">Unable to update the transcript.</p>}
      </div>
      <div className="row">
        {offset > 0 && (
          <button type="button" onClick={() => setOffset(offset - 40)}>
            Previous phrases
          </button>
        )}
        {data?.next !== undefined && (
          <button type="button" onClick={() => setOffset(offset + 40)}>
            Next phrases
          </button>
        )}
      </div>
    </div>
  );
}
