import { useEffect, useState } from "react";
import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { time } from "./model";
import { TranscriptAccess } from "./TranscriptAccess";
import type { Project } from "./model";
import { sessionId } from "./desktop-ipc";
import type { DesktopCommands } from "./desktop-ipc";

const update = z.object({
  id: z.string(),
  status: z.object({
    status: z.enum([
      "idle",
      "checking",
      "queued",
      "running",
      "complete",
      "paused",
      "unavailable",
      "failed",
    ]),
    version: z.int(),
    revision: z.string(),
    paused: z.boolean(),
    shared: z.boolean(),
    local: z.boolean(),
    chatgpt: z.boolean().default(false),
    openai: z.boolean().default(false),
    copilot: z.boolean().default(false),
    done: z.int(),
    total: z.int(),
    sources: z.int(),
    ready: z.int(),
  }),
});
export type TranscriptStatus = z.infer<typeof update>["status"];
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
  const { data } = useQuery<TranscriptStatus>({
    queryKey,
    // Electron pushes status through onTranscript. There is no fetch operation.
    queryFn: skipToken,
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
    current: () => client.getQueryData<TranscriptStatus>(queryKey),
    status: data?.revision === revision ? data : undefined,
    send: mutate,
    isPending,
    isError,
  };
}

export const labels = {
  idle: "No dialogue sources",
  checking: "Checking recordings",
  queued: "Waiting for idle time",
  running: "Transcribing locally",
  paused: "Paused",
  complete: "Processed",
  unavailable: "Install Whisper and its base model to continue.",
  failed: "Some recordings could not be processed.",
};
function useTranscriptPage(
  id: string,
  revision: string,
  version: number | undefined,
  source: string,
  search: string,
) {
  const [cursor, setCursor] = useState<{
    id: string;
    revision: string;
    version: number | undefined;
    offset: number;
  }>();
  const offset =
    cursor?.id === id && cursor.revision === revision && cursor.version === version
      ? cursor.offset
      : 0;
  const { data, isError: failed } = useQuery({
    queryKey: ["transcript", id, revision, version, source, offset, search],
    queryFn: async () =>
      page.parse(
        await window.desktop.invoke("transcriptPage", {
          id,
          revision,
          query: { assetId: source || undefined, offset, search: search.trim() || undefined },
        }),
      ),
    enabled: version !== undefined,
    retry: false,
    gcTime: 0,
  });
  const setOffset = (offset: number) => setCursor({ id, revision, version, offset });
  return { data, failed, offset, setOffset };
}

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
  const { data, failed, offset, setOffset } = useTranscriptPage(
    id,
    revision,
    s?.version,
    source,
    search,
  );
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
        Whisper caches timed speech on this device. Music tracks are skipped.
      </p>
      <TranscriptAccess id={id} current={s} />
      <div className="grid min-w-0 gap-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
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
      </div>
      <div className="grid max-h-60 min-w-0 grid-cols-1 gap-1 overflow-y-auto p-1">
        {data?.phrases.map(({ assetId, clipId, text, start, matchStart = start }) => {
          const key = [clipId ?? assetId, start, matchStart].join("/");
          const content = (
            <>
              <kbd className="whitespace-nowrap">{time(matchStart)}</kbd>
              <span className="min-w-0 wrap-anywhere">{text}</span>
            </>
          );
          return source ? (
            <p key={key} className="transcript-phrase">
              {content}
            </p>
          ) : (
            <button
              type="button"
              key={key}
              className="transcript-phrase"
              onClick={() => jump(matchStart)}
            >
              {content}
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
