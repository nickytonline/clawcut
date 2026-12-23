import { expect, expectTypeOf, it } from "vite-plus/test";
import type { DesktopInvoke } from "./desktop-ipc";
import { sessionId } from "./desktop-ipc";
import { deviceSettings, settingInputs } from "./device-settings";
import type { DeviceSettings } from "./device-settings";

// TypeScript checks both the valid calls and the expected errors without IPC.
const contract = (invoke: DesktopInvoke) => {
  expectTypeOf(invoke("settings")).toEqualTypeOf<Promise<DeviceSettings>>();
  expectTypeOf(invoke("setAutosave", { enabled: true })).toEqualTypeOf<Promise<boolean>>();
  // @ts-expect-error a typo must not reach Electron
  void invoke("setAutoSave", { enabled: true });
  // @ts-expect-error a read takes no payload
  void invoke("settings", { id: "session" });
  // @ts-expect-error a write needs a boolean
  void invoke("setAutosave", { enabled: "true" });
  // @ts-expect-error a project command needs a session
  void invoke("conversation");
  // @ts-expect-error a save needs the project snapshot
  void invoke("save", { id: "session" });
};

it("binds each IPC action to its own payload and result", () => {
  expectTypeOf(contract).toBeFunction();
  expect(() => sessionId(undefined)).toThrow("Open a project");
});

it("rejects malformed settings before a read or write can change preferences", () => {
  expect(settingInputs.setAutosave.safeParse({ enabled: "false" }).success).toBe(false);
  expect(
    settingInputs.setMcpAlways.safeParse({ id: "session", allow: true, other: true }).success,
  ).toBe(false);
  expect(settingInputs.setExportResolution.safeParse({ resolution: "8K" }).success).toBe(false);
  expect(deviceSettings.safeParse({ mcpAlways: true }).success).toBe(false);
});
