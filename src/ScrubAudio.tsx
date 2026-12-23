import { useLayoutEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { fps } from "./model";
import type { compile } from "./model";
import type { Playhead } from "./TimelinePreview";

// Match the local worker's 10-second, 12 kHz mono PCM windows.
const sampleRate = 12_000;
const samplesPerFrame = sampleRate / fps;
const blockFrames = 10 * fps;
const interval = 60;
const pcm = z
  .instanceof(Uint8Array)
  .refine(
    (bytes) => bytes.byteLength <= 2 * blockFrames * samplesPerFrame && bytes.byteLength % 2 === 0,
  );
type Plan = ReturnType<typeof compile>;

function samples(client: QueryClient, id: string, path: string, block: number) {
  const queryKey = ["scrubAudio", id, path, block];
  const cached = client.getQueryState<Int16Array>(queryKey);
  if (cached) {
    return cached.data;
  }
  // Drop misses under load. Never queue every position crossed during a fast drag.
  if (client.isFetching({ queryKey: ["scrubAudio"] }) < 3) {
    void client.prefetchQuery({
      queryKey,
      gcTime: 10_000,
      retry: false,
      queryFn: async () => {
        const bytes = pcm.parse(await window.desktop.invoke("scrubAudio", { id, path, block }));
        return new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2);
      },
    });
  }
}

// Use short snippets at the current position, without seeking or playing the preview decoders.
export function ScrubAudio({ id, plan, clock }: { id: string; plan: Plan; clock: Playhead }) {
  const client = useQueryClient();
  useLayoutEffect(() => {
    const clips = plan.clips.filter((clip) => clip.audio);
    if (!clips.length || typeof AudioContext === "undefined") {
      return;
    }
    let output: AudioContext | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let previous = clock.getState();
    let last = performance.now();
    let moved = last;
    function schedule(delay: number) {
      if (timer === undefined) {
        timer = setTimeout(sample, delay);
      }
    }
    function sample() {
      timer = undefined;
      const frame = clock.getState();
      const now = performance.now();
      const delta = frame - previous;
      if (!delta || now - moved > 150) {
        return;
      }
      const speed = Math.max(1, Math.min(3, (Math.abs(delta) * 1000) / (fps * (now - last))));
      const size = Math.round((sampleRate * interval * speed) / 1000);
      let buffer: AudioBuffer | undefined;
      for (const clip of clips) {
        const local = frame - clip.start;
        if (!clip.path || local < 0 || local >= clip.frames) {
          continue;
        }
        const offset = clip.offset + local;
        const data = samples(client, id, clip.path, Math.floor(offset / blockFrames));
        if (!data) {
          continue;
        }
        const index = (offset % blockFrames) * samplesPerFrame;
        const reverse = delta < 0;
        const start = reverse ? index + samplesPerFrame - 1 : index;
        const remaining = (reverse ? local + 1 : clip.frames - local) * samplesPerFrame;
        const count = Math.min(size, remaining, reverse ? start + 1 : data.length - start);
        if (count <= 0 || start >= data.length) {
          continue;
        }
        try {
          output ??= new AudioContext({ latencyHint: "interactive" });
          buffer ??= output.createBuffer(1, size, sampleRate);
        } catch {
          return;
        }
        const channel = buffer.getChannelData(0);
        const level = (clip.track === "music" ? 0.18 : 1) / 32_768;
        // Fade the edges to avoid clicks between discontinuous snippets.
        for (let i = 0; i < count; i++) {
          const fade = Math.min(1, i / 48, (count - 1 - i) / 48);
          channel[i] += data[reverse ? start - i : start + i] * level * fade;
        }
      }
      if (!buffer || !output) {
        // A cold window may still arrive while the pointer is near this frame.
        schedule(interval);
        return;
      }
      const source = output.createBufferSource();
      source.buffer = buffer;
      source.playbackRate.value = speed;
      source.connect(output.destination);
      source.start();
      previous = frame;
      last = now;
    }
    const unsubscribe = clock.subscribe(() => {
      moved = performance.now();
      schedule(Math.max(0, interval - (moved - last)));
    });
    return () => {
      unsubscribe();
      clearTimeout(timer);
      void output?.close();
    };
  }, [client, clock, id, plan]);
  return null;
}
