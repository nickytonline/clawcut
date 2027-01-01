import { assign, createActor, fromPromise, not, setup } from "xstate";
import { blockedTranscriptAccess } from "../out/device-settings.js";
import { compile } from "../out/model.js";
import { chunkFrames, contentKey, fingerprint, timedWords } from "./transcript-engine.mjs";
import {
  audible,
  correctedSpeech,
  dialogueWords,
  exportSpeech,
  progress,
  readSpeech,
  sources,
  locateSpeech,
} from "./transcript-view.mjs";

// Finish audible ranges across all sources before filling in unused takes.
// Missing Whisper still allows previously indexed recordings to be restored.
function nextJob({ assets, cache, plan, failed, unavailable }) {
  const playing = audible(plan);
  for (const activeOnly of [true, false]) {
    for (const asset of assets) {
      if (failed.has(asset.id)) {
        continue;
      }
      const ranges = activeOnly
        ? playing.filter((c) => c.asset === asset.id)
        : [{ offset: 0, frames: asset.frames }];
      if (!ranges.length) {
        continue;
      }
      const entry = cache.get(asset.id);
      if (!entry) {
        return { asset };
      }
      if (unavailable || entry.chunks.size === Math.ceil(asset.frames / chunkFrames)) {
        continue;
      }
      for (const { offset, frames } of ranges) {
        for (
          let at = Math.floor(offset / chunkFrames) * chunkFrames;
          at < offset + frames;
          at += chunkFrames
        ) {
          if (!entry.chunks.has(at)) {
            return { asset, entry, at };
          }
        }
      }
    }
  }
}

// Each invocation either restores cached windows or commits exactly one.
// A cancelled invocation can never publish a late result into another cut.
async function processJob({ input, signal }) {
  const {
    job: { asset, entry, at },
    store,
    resolve,
    engine,
  } = input;
  const file = await resolve(asset.path);
  const stamp = await fingerprint(file);
  // A retained recognizer may already be suspended. Let the scheduler start
  // a separate, cancellable lookup instead of hashing inside that job.
  if (entry && stamp !== entry.stamp) {
    return { replaced: true };
  }
  if (!entry) {
    const key = await contentKey(file, stamp, asset, { store, engine, signal });
    const rows = await store.load(key);
    const chunks = new Map(rows.map(([frame, words]) => [frame, timedWords.parse(words)]));
    if (stamp !== (await fingerprint(await resolve(asset.path)))) {
      throw Error("Source changed");
    }
    return { key, stamp, chunks, path: asset.path, frames: asset.frames };
  }
  const words = await engine.transcribe(asset, at, signal);
  signal.throwIfAborted();
  if (words === null) {
    return null;
  }
  if (stamp !== (await fingerprint(await resolve(asset.path)))) {
    throw Error("Source changed");
  }
  signal.throwIfAborted();
  await store.put(entry.key, at, words);
  return { ...entry, chunks: new Map(entry.chunks).set(at, words) };
}

// Edits can keep the same asset ID, path and duration after a file replacement.
// Only expose cached words again once the broker has verified the file identity.
async function verifySources({ input: { pending, resolve, cache }, signal }) {
  const verified = new Map(cache);
  await Promise.all(
    Array.from(pending, async ([id, entry]) => {
      // A job retained through the edit may have already published a newer entry.
      if (verified.has(id)) {
        return;
      }
      try {
        const file = await resolve(entry.path);
        if (!signal.aborted && entry.stamp === (await fingerprint(file))) {
          verified.set(id, entry);
        }
      } catch {
        // The scheduler handles missing or inaccessible sources as ordinary jobs.
      }
    }),
  );
  return verified;
}

const sync = assign(({ context, event }) => {
  const { project, busy, revision } = event;
  if (context.revision === revision) {
    return { busy };
  }
  const plan = correctedSpeech(compile(project), project.corrections);
  const assets = sources(project, plan);
  const cache = new Map();
  const pending = new Map();
  for (const a of assets) {
    const entry = context.cache.get(a.id) ?? context.pending.get(a.id);
    if (entry?.path === a.path && entry.frames === a.frames) {
      if (entry.chunks.size) {
        pending.set(a.id, entry);
      } else {
        cache.set(a.id, entry);
      }
    }
  }
  const failed = new Set(assets.filter((a) => context.failed.has(a.id)).map((a) => a.id));
  return { assets, cache, pending, plan, busy, revision, failed };
});
const failed = assign(({ context }) => {
  const { id } = context.job.asset;
  const failed = new Set(context.failed).add(id);
  const entry = context.cache.get(id);
  if (!entry?.chunks.size) {
    return { failed };
  }
  // A later chunk can fail because the recording changed without a timeline edit.
  // Recheck earlier words before exposing them, keeping the original SQLite rows.
  const cache = new Map(context.cache);
  cache.delete(id);
  return { failed, cache, pending: new Map(context.pending).set(id, entry) };
});
const publish = assign(({ context, event }) => ({
  cache: new Map(context.cache).set(context.job.asset.id, event.output),
  version: context.version + 1,
}));
const settled = assign({ interrupted: false });
const invalidateSource = assign(({ context }) => {
  const cache = new Map(context.cache);
  const pending = new Map(context.pending);
  cache.delete(context.job.asset.id);
  pending.delete(context.job.asset.id);
  return { cache, pending, version: context.version + 1, interrupted: context.busy };
});

// Only a recognizer can be held. Lookups hash in this process, so they cancel.
const canHold = ({ job, engine }) => !!job.entry && !!engine.suspension;

export const transcriptionMachine = setup({
  actors: { process: fromPromise(processJob), verify: fromPromise(verifySources) },
  guards: {
    paused: ({ context: c }) => c.busy || c.paused || c.exporting,
    // Looking up saved words never starts Whisper, so it can skip the idle delay.
    // A lookup hashes the whole recording. After an interruption, wait for idle
    // time so repeated playback or scrubbing cannot keep restarting a large read.
    lookup: ({ context: c }) => {
      const job = nextJob(c);
      return !!job && !job.entry && !c.interrupted;
    },
    missing: ({ context: c }) => !!nextJob(c),
    unavailable: ({ context: c }) => c.unavailable,
    busy: ({ context: c }) => c.busy,
  },
}).createMachine({
  id: "transcription",
  initial: "idle",
  context: ({ input }) => ({
    ...input,
    assets: [],
    plan: { clips: [], duration: 0 },
    cache: new Map(),
    pending: new Map(),
    failed: new Set(),
    version: 0,
    paused: false,
    busy: false,
    exporting: false,
    access: { ...blockedTranscriptAccess, ...input.access },
    unavailable: false,
    interrupted: false,
  }),
  on: {
    SYNC: { target: ".schedule", actions: sync },
    ACCESS: {
      actions: assign(({ event: { type, ...access } }) => ({
        access: { ...blockedTranscriptAccess, ...access },
      })),
    },
    PAUSE: { target: ".schedule", actions: assign({ paused: true }) },
    RESUME: {
      target: ".schedule",
      actions: assign({ paused: false, failed: () => new Set(), unavailable: false }),
    },
    EXPORT: { target: ".schedule", actions: assign({ exporting: ({ event }) => event.active }) },
  },
  states: {
    idle: {},
    paused: {},
    complete: {},
    failed: {},
    unavailable: {},
    schedule: {
      entry: assign({ job: undefined }),
      always: [
        { guard: ({ context: c }) => !c.assets.length, target: "idle" },
        { guard: ({ context: c }) => c.pending.size > 0, target: "checking" },
        { guard: "paused", target: "paused" },
        { guard: "lookup", target: "running" },
        { guard: "missing", target: "queued" },
        { guard: "unavailable", target: "unavailable" },
        { guard: ({ context: c }) => !!c.failed.size, target: "failed" },
        { target: "complete" },
      ],
    },
    checking: {
      invoke: {
        src: "verify",
        input: ({ context }) => context,
        onDone: {
          target: "schedule",
          actions: assign(({ context, event }) => ({
            pending: new Map(),
            cache: event.output,
            version: context.version + 1,
          })),
        },
      },
    },
    queued: { after: { 1200: "running" } },
    running: {
      entry: assign({ job: ({ context }) => nextJob(context) }),
      // The settled action clears this when a job finishes or fails on its own.
      exit: assign({ interrupted: true }),
      // Playback, scrubbing and file work hold the recognizer in place, so short
      // interruptions cannot keep discarding a window. Pause, export, a removed
      // source and closing the project still leave this state and cancel it.
      initial: "active",
      states: {
        active: { always: { guard: "busy", target: "suspended" } },
        suspended: {
          entry: ({ context }) => context.engine.suspension.suspend(),
          exit: ({ context }) => context.engine.suspension.resume(),
          always: { guard: not("busy"), target: "active" },
        },
      },
      on: {
        SYNC: [
          {
            guard: ({ context: c, event: e }) =>
              (!e.busy || canHold(c)) &&
              sources(e.project, compile(e.project)).some(
                (a) =>
                  a.id === c.job.asset.id &&
                  a.path === c.job.asset.path &&
                  a.frames === c.job.asset.frames,
              ),
            actions: sync,
          },
          { target: "schedule", actions: sync },
        ],
      },
      invoke: {
        src: "process",
        input: ({ context }) => context,
        onDone: [
          {
            guard: ({ event }) => event.output?.replaced,
            target: "schedule",
            actions: invalidateSource,
          },
          {
            guard: ({ event }) => event.output === null,
            target: "schedule",
            actions: [assign({ unavailable: true }), settled],
          },
          { target: "schedule", actions: [publish, settled] },
        ],
        onError: { target: "schedule", actions: [failed, settled] },
      },
    },
  },
});

export function startTranscription(input, notify) {
  const actor = createActor(transcriptionMachine, { input });
  const snapshot = () => actor.getSnapshot();
  function status() {
    const current = snapshot();
    const { context: c, value } = current;
    let status = value;
    if (current.matches({ running: "suspended" })) {
      status = "paused";
    } else if (current.matches("running")) {
      status = c.job.entry ? "running" : "checking";
    }
    return {
      status,
      revision: c.revision,
      version: c.version,
      paused: c.paused,
      local: c.access.local,
      shared: c.access.shared,
      ...progress(c.plan, c.cache),
      sources: c.assets.length,
      ready: c.assets.filter(
        (a) => c.cache.get(a.id)?.chunks.size === Math.ceil(a.frames / chunkFrames),
      ).length,
    };
  }
  // Remote provider choices are for the editor only, not the public MCP status.
  actor.subscribe(({ context }) => notify({ ...status(), ...context.access }));
  actor.start();
  function authorized(recipient, revision) {
    const c = snapshot().context;
    if (c.revision !== revision || (recipient !== "editor" && c.access[recipient] !== true)) {
      throw Error("Transcript access unavailable.");
    }
    return c;
  }
  return {
    send: (event) => actor.send(event),
    stop: () => actor.stop(),
    status,
    allowed: (recipient) => snapshot().context.access[recipient] === true,
    locate(search, recipient, revision) {
      const c = authorized(recipient, revision);
      return locateSpeech(c.plan, c.cache, search);
    },
    read(args, recipient, revision) {
      const c = authorized(recipient, revision);
      return { ...readSpeech(c.plan, c.assets, c.cache, args), revision, version: c.version };
    },
    editorWords(revision) {
      const c = authorized("editor", revision);
      return { words: dialogueWords(c.plan, c.cache), revision, version: c.version };
    },
    async export(plan, corrections) {
      const { cache } = snapshot().context;
      for (const clip of audible(plan)) {
        const source = cache.get(clip.asset);
        if (
          !source ||
          source.path !== clip.path ||
          source.stamp !== (await fingerprint(await input.resolve(clip.path)))
        ) {
          return;
        }
      }
      return exportSpeech(correctedSpeech(plan, corrections), cache);
    },
  };
}
