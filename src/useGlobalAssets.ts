import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { sessionId } from "./desktop-ipc";
import type { AssetChange } from "./global-asset-operation";
import { assetSchema } from "./model";

export function useGlobalAssets(id: string | undefined, visible: boolean) {
  const client = useQueryClient();
  const queryKey = ["globalAssets", id];
  const globals = useQuery({
    queryKey,
    enabled: !!id && visible,
    retry: false,
    queryFn: async () =>
      z
        .array(assetSchema)
        .parse(await window.desktop.invoke("globalAssets", { id: sessionId(id) })),
  });
  const { mutateAsync } = useMutation({
    gcTime: 0,
    mutationFn: async (change: AssetChange) => {
      const session = sessionId(id);
      if (change.action === "promoteAsset") {
        return assetSchema.parse(
          await window.desktop.invoke("promoteAsset", { id: session, asset: change.asset }),
        );
      }
      const target = { id: session, assetId: change.assetId };
      if (change.action === "deleteGlobalAsset") {
        await window.desktop.invoke("deleteGlobalAsset", target);
        return;
      }
      return assetSchema.parse(
        change.action === "renameGlobalAsset"
          ? await window.desktop.invoke("renameGlobalAsset", { ...target, name: change.name })
          : await window.desktop.invoke("importGlobalAsset", target),
      );
    },
    onSuccess: async (_, change) => {
      if (change.action !== "importGlobalAsset") {
        await client.invalidateQueries({ queryKey });
      }
    },
  });
  return { globals, mutate: mutateAsync };
}
