import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { deviceSettings } from "./device-settings";
import type { DeviceSettings } from "./device-settings";

// Preferences belong to the device and survive project switches. Only the
// desktop writes them, and each successful write updates its own fields.
export const settingsQuery = queryOptions({
  queryKey: ["deviceSettings"],
  networkMode: "always",
  staleTime: Infinity,
  retry: false,
  queryFn: async () => deviceSettings.parse(await window.desktop.invoke("settings")),
});

export function useDeviceSettings<T>(select: (settings: DeviceSettings) => T, enabled = true) {
  return useQuery({ ...settingsQuery, select, enabled: !!window.desktop && enabled });
}

export async function updateSettingsCache(client: QueryClient, change: Partial<DeviceSettings>) {
  const { queryKey } = settingsQuery;
  // Never publish a partial record or let an earlier read overwrite a saved value.
  if (!client.getQueryData(queryKey)) {
    await client.resetQueries({ queryKey });
    return;
  }
  await client.cancelQueries({ queryKey });
  client.setQueryData(queryKey, (previous) => previous && { ...previous, ...change });
}

export type FolderAction = "chooseProjectsDirectory" | "chooseGlobalAssetsDirectory";

export function useFolderSettings() {
  const client = useQueryClient();
  return useMutation({
    networkMode: "always",
    mutationFn: async (action: FolderAction) => {
      if (action === "chooseProjectsDirectory") {
        return z
          .object({ projectsDirectory: z.string() })
          .parse(await window.desktop.invoke(action));
      }
      return { globalAssetsDirectory: z.string().parse(await window.desktop.invoke(action)) };
    },
    onSuccess: async (change) => {
      const current = client.getQueryData(settingsQuery.queryKey);
      await updateSettingsCache(client, change);
      if (
        "globalAssetsDirectory" in change &&
        change.globalAssetsDirectory !== current?.globalAssetsDirectory
      ) {
        await Promise.all([
          client.resetQueries({ queryKey: ["globalAssets"] }),
          client.resetQueries({ queryKey: ["projectSettings"] }),
        ]);
      }
    },
  });
}

export async function readMcpAlways(client: QueryClient) {
  // Never enable direct control for a new session on a cached grant alone.
  const cached = client.getQueryData(settingsQuery.queryKey);
  const settings = await client.fetchQuery(
    cached?.mcpAlways ? { ...settingsQuery, staleTime: 0 } : settingsQuery,
  );
  return settings.mcpAlways === true;
}

export function useMcpAccessSettings(session: string) {
  const client = useQueryClient();
  const { mutateAsync } = useMutation({
    networkMode: "always",
    mutationFn: async (allow: boolean) => {
      z.literal(allow).parse(await window.desktop.invoke("setMcpAlways", { id: session, allow }));
    },
    onSuccess: (_, allow) => updateSettingsCache(client, { mcpAlways: allow }),
  });
  return {
    readAlways: () => readMcpAlways(client),
    setAlways: mutateAsync,
  };
}
