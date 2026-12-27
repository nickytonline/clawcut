import { Collapsible } from "@base-ui/react/collapsible";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { MutationStatus } from "@tanstack/react-query";
import { ChevronRight, HardDrive, Settings, TriangleAlert } from "lucide-react";
import { useEffect, useImperativeHandle, useRef, useState } from "react";
import type { Ref } from "react";
import type { z } from "zod";
import {
  defaultLimits,
  fileMaxMiB,
  filePresets,
  memoryMaxMiB,
  renderLimits,
  renderSettings,
} from "./render-limits";
import type { FileIncrease, RenderLimits } from "./render-limits";

const memorySizes = [256, 512, 1024, 2048, 4096, 8192];
const size = (value: number) => (value % 1024 === 0 ? value / 1024 + " GiB" : value + " MiB");

export type LimitFormGuard = { canLeave: () => boolean };

function settingsQuery(id: string) {
  return {
    queryKey: ["renderLimits", id],
    queryFn: async () => renderSettings.parse(await window.desktop.invoke("renderLimits", { id })),
    retry: false,
    gcTime: 0,
  };
}

export function AdjustRenderLimits({
  id,
  open,
  increase,
  retry,
}: {
  id: string;
  open: () => void;
  increase?: FileIncrease;
  retry: (increase: FileIncrease) => void;
}) {
  const { data } = useQuery({ ...settingsQuery(id), enabled: !!increase });
  const offer =
    increase && data?.limits.fileMiB === increase.fromMiB && data.limits.memoryMiB >= increase.toMiB
      ? increase
      : undefined;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {offer && (
        <>
          <span className="w-full text-xs">
            Saves the new limit for this project on this device.
          </span>
          <button className="primary" type="button" onClick={() => retry(offer)}>
            Increase to {size(offer.toMiB)} and retry
          </button>
        </>
      )}
      <button className="soft" type="button" aria-haspopup="dialog" onClick={open}>
        <Settings aria-hidden="true" /> {offer ? "Custom limits" : "Adjust render limits"}
      </button>
    </div>
  );
}

export function ProjectRenderLimits({
  id,
  defaultOpen = false,
  guard,
}: {
  id: string;
  defaultOpen?: boolean;
  guard?: Ref<LimitFormGuard>;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const settings = useQuery(settingsQuery(id));
  const current = settings.data?.limits;
  useEffect(() => {
    if (defaultOpen && !settings.isPending) {
      trigger.current?.focus({ preventScroll: true });
      trigger.current?.scrollIntoView?.({ block: "start" });
    }
  }, [defaultOpen, settings.isPending]);
  return (
    <Collapsible.Root
      defaultOpen={defaultOpen}
      className="render-limits mt-4 shrink-0 border-t border-(--line) pt-2"
    >
      <Collapsible.Trigger
        ref={trigger}
        className="group flex w-full scroll-mt-2 items-center text-left font-semibold"
      >
        <HardDrive size={16} /> Render limits
        {current && (
          <span className="ml-auto text-xs font-normal text-(--secondary)">
            {size(current.fileMiB)} per file · {size(current.memoryMiB)} memory
          </span>
        )}
        <ChevronRight className="group-data-[panel-open]:rotate-90" size={16} />
      </Collapsible.Trigger>
      <Collapsible.Panel keepMounted className="px-2 pt-2 pb-1">
        {settings.data ? (
          <LimitsForm id={id} settings={settings.data} guard={guard} retry={defaultOpen} />
        ) : (
          <p role="status">
            {settings.isError
              ? "Couldn’t read render limits. Check that CLAWCUT_RENDER_MEMORY_MIB is 256–2048 and CLAWCUT_RENDER_TIMEOUT_SECONDS is 5–120 if set."
              : "Loading render limits…"}
          </p>
        )}
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}

function saveStatus(status: MutationStatus, changed: boolean, retry: boolean) {
  if (status === "pending") {
    return "Saving…";
  }
  if (changed) {
    return "Unsaved changes";
  }
  if (status === "success") {
    return retry ? "Saved. Close settings to retry." : "Saved";
  }
  return "";
}

function LimitsForm({
  id,
  settings,
  guard,
  retry,
}: {
  id: string;
  settings: z.infer<typeof renderSettings>;
  guard?: Ref<LimitFormGuard>;
  retry: boolean;
}) {
  const { limits, maxMemoryMiB } = settings;
  const client = useQueryClient();
  const defaults = defaultLimits(maxMemoryMiB);
  const [file, setFile] = useState<string>();
  const [memory, setMemory] = useState<number>();
  const fileMiB = Number(file ?? limits.fileMiB);
  const memoryMiB = memory ?? limits.memoryMiB;
  const maximum = Math.min(memoryMiB, fileMaxMiB);
  const valid = renderLimits.safeParse({ fileMiB, memoryMiB });
  const changed = fileMiB !== limits.fileMiB || memoryMiB !== limits.memoryMiB;
  const save = useMutation({
    mutationFn: async (limits: RenderLimits | null) =>
      renderSettings.parse(await window.desktop.invoke("setRenderLimits", { id, limits })),
    onSuccess: async (result) => {
      const queryKey = ["renderLimits", id];
      await client.cancelQueries({ queryKey });
      client.setQueryData(queryKey, result);
      setFile(undefined);
      setMemory(undefined);
    },
  });
  const raised = fileMiB > defaults.fileMiB || memoryMiB > defaults.memoryMiB;
  useImperativeHandle(
    guard,
    () => ({
      canLeave: () =>
        !save.isPending &&
        (!changed ||
          window.confirm("Discard unsaved render limits? Choose Cancel to keep editing.")),
    }),
    [changed, save.isPending],
  );
  return (
    <form
      aria-label="Render limits"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (valid.success && changed && !save.isPending) {
          save.mutate(valid.data);
        }
      }}
    >
      <fieldset
        disabled={save.isPending}
        className="grid min-w-0 gap-3"
        aria-label="Project render limits"
      >
        <p className="text-(--secondary)">
          These limits apply to this project’s offline renders on this device. They don’t limit
          imports or exports.
        </p>
        <div>
          <label className="font-semibold" htmlFor="render-file">
            Temporary file size
          </label>
          <div
            role="group"
            aria-label="Temporary file presets"
            className="my-2 flex flex-wrap gap-1.5"
          >
            {filePresets.map((value) => (
              <button
                type="button"
                key={value}
                disabled={value > maximum}
                aria-pressed={value === fileMiB}
                onClick={() => setFile(String(value))}
                className="soft flex-1 whitespace-nowrap text-xs"
              >
                {size(value)}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              id="render-file"
              type="number"
              min={1}
              max={maximum}
              step={1}
              value={file ?? limits.fileMiB}
              onChange={(event) => setFile(event.target.value)}
              className="w-24 rounded-md border border-(--line) bg-(--card) px-2 py-1.5"
              aria-invalid={!valid.success}
              aria-describedby="render-range"
            />
            <span id="render-range" className="text-xs text-(--secondary)">
              MiB per file · Custom range 1–{maximum} MiB
            </span>
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="font-semibold" htmlFor="render-memory">
            Render memory
          </label>
          <select
            id="render-memory"
            aria-describedby="render-memory-hint"
            value={memoryMiB}
            onChange={(event) => setMemory(Number(event.target.value))}
          >
            {Array.from(
              new Set([
                ...memorySizes.filter((value) => value < maxMemoryMiB),
                maxMemoryMiB,
                limits.memoryMiB,
              ]),
            )
              .sort((a, b) => a - b)
              .map((value) => (
                <option value={value} key={value}>
                  {size(value)}
                  {value === defaults.memoryMiB ? " (default)" : ""}
                </option>
              ))}
          </select>
        </div>
        <p id="render-memory-hint" className="text-xs text-(--secondary)">
          {maxMemoryMiB < memoryMaxMiB && (
            <strong>Clawcut was launched with a {size(maxMemoryMiB)} memory ceiling. </strong>
          )}
          Temporary files share this memory with the renderer. Docker or your system may allow less.
        </p>
        {settings.reducedFileMiB !== undefined && fileMiB > settings.reducedFileMiB && (
          <p role="alert">
            Docker or your system limited the last render to {size(settings.reducedFileMiB)} per
            file. Raising the project limit alone won’t increase that space.
          </p>
        )}
        {!valid.success ? (
          <p role="alert" className="text-(--warning)">
            Choose a whole number from 1 to {maximum} MiB. Each file must fit within render memory.
          </p>
        ) : (
          raised && (
            <p className="flex items-start gap-2 text-xs text-(--warning)">
              <TriangleAlert size={16} className="shrink-0" />
              Higher limits can slow other apps or leave less memory for playback.
            </p>
          )
        )}
        <div className="flex items-center gap-2">
          <button type="button" className="soft" onClick={() => save.mutate(null)}>
            Restore defaults
          </button>
          <span className="ml-auto text-xs text-(--secondary)" role="status">
            {saveStatus(save.status, changed, retry)}
          </span>
          <button type="submit" disabled={!valid.success || !changed} className="primary ml-auto">
            Save limits
          </button>
        </div>
        {save.isError && (
          <p role="alert">
            Couldn’t save limits. Finish any active render or Agent request and try again.
          </p>
        )}
      </fieldset>
    </form>
  );
}
