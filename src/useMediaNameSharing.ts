import { sessionId } from "./desktop-ipc";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { z } from "zod";

export function useMediaNameSharing(id?: string) {
  const client = useQueryClient();
  const key = ["mediaNameSharing", id];
  const [once, setOnce] = useState(false);
  const clearOnce = useCallback(() => setOnce(false), []);
  const saved = useQuery({
    queryKey: key,
    enabled: !!id,
    networkMode: "always",
    staleTime: Infinity,
    retry: false,
    queryFn: async () =>
      z.boolean().parse(await window.desktop.invoke("mediaNameSharing", { id: sessionId(id) })),
  });
  const save = useMutation({
    networkMode: "always",
    mutationFn: async (enabled: boolean) =>
      z
        .literal(enabled)
        .parse(await window.desktop.invoke("setMediaNameSharing", { id: sessionId(id), enabled })),
    onSuccess: (enabled) => client.setQueryData(key, enabled),
  });
  const pending = (!!id && saved.isPending) || save.isPending;
  const remembered = saved.data === true && !save.isError && !pending;
  return {
    scope: remembered ? "project" : once ? "once" : "off",
    pending,
    error: save.isError || saved.isError,
    retry: () => (save.isError ? save.mutate(save.variables) : void saved.refetch()),
    clearOnce,
    change(value: string) {
      setOnce(value === "once");
      const enabled = value === "project";
      if (enabled !== !!saved.data || save.isError || saved.isError) {
        save.mutate(enabled);
      }
    },
  };
}
