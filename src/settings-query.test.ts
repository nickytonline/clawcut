import { createDesktopQueryClient } from "./desktop-query";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type { DeviceSettings } from "./device-settings";
import { readMcpAlways, settingsQuery, updateSettingsCache } from "./settings-query";

const initial: DeviceSettings = {
  projectsDirectory: "/demo",
  globalAssetsDirectory: "/demo/global",
  logging: { level: "info", overridden: false },
  autosave: true,
  exportResolution: "4K",
};
afterEach(() => vi.unstubAllGlobals());

it("merges confirmed settings even when a stale desktop read resolves later", async () => {
  const client = createDesktopQueryClient();
  const pending = Promise.withResolvers<DeviceSettings>();
  vi.stubGlobal("window", { desktop: { invoke: () => pending.promise } });
  client.setQueryData(settingsQuery.queryKey, initial);
  const stale = client.fetchQuery({ ...settingsQuery, staleTime: 0 }).catch(() => undefined);
  await Promise.all([
    updateSettingsCache(client, { autosave: false }),
    updateSettingsCache(client, { exportResolution: "1080p" }),
  ]);
  pending.resolve(initial);
  await stale;
  expect(client.getQueryData(settingsQuery.queryKey)).toEqual({
    ...initial,
    autosave: false,
    exportResolution: "1080p",
  });
  client.clear();
});

it("rechecks a cached grant for a new session and refuses invalid or revoked grants", async () => {
  const client = createDesktopQueryClient();
  const invoke = vi
    .fn()
    .mockResolvedValueOnce({ ...initial, mcpAlways: true })
    .mockResolvedValueOnce({ mcpAlways: true })
    .mockResolvedValueOnce({ ...initial, mcpAlways: false });
  vi.stubGlobal("window", { desktop: { invoke } });
  expect(await readMcpAlways(client)).toBe(true);
  await expect(readMcpAlways(client)).rejects.toThrow();
  expect(await readMcpAlways(client)).toBe(false);
  expect(await readMcpAlways(client)).toBe(false);
  expect(invoke).toHaveBeenCalledTimes(3);
  client.clear();
});
