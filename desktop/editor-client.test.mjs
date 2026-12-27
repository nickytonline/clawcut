import { expect, it, vi } from "vite-plus/test";
import { editorClient } from "./editor-client.mjs";

const call = { name: "export_video", arguments: { resolution: "1440p" } };

it("keeps format and destination forms independent and expires old choices", () => {
  vi.useFakeTimers();
  const client = editorClient();
  try {
    client.read("v1");
    const destination = client.prompt("v1", call);
    const format = client.promptFormat("v1", {});
    expect(client.command("v1")).toBe(false);
    expect(client.answerFormat(destination, "v1", {})).toBe(false);
    expect(client.answer(true, destination, "v1", call)).toBe(true);
    expect(client.answerFormat(format, "v1", {})).toBe(true);
    const expired = client.promptFormat("v1", {});
    vi.advanceTimersByTime(300_001);
    expect(client.answerFormat(expired, "v1", {})).toBe(false);
    expect(client.command("v1")).toBe(false);
  } finally {
    client.close();
    vi.useRealTimers();
  }
});

it("expires render offers and binds each answer to its client, failure and channel", () => {
  vi.useFakeTimers();
  const client = editorClient();
  const other = editorClient();
  try {
    const id = client.promptLimits("v1", "first", "form");
    expect(other.answerLimits("v1", "first", "form", id)).toBe(false);
    expect(client.answerLimits("v1", "first", "chat")).toBe(false);
    expect(client.answerLimits("v1", "second", "form", id)).toBe(false);
    expect(client.answerLimits("v2", "first", "form", id)).toBe(false);
    client.promptLimits("v1", "second", "chat");
    expect(client.answerLimits("v1", "first", "form", id)).toBe(false);
    vi.advanceTimersByTime(300_001);
    expect(client.answerLimits("v1", "second", "chat")).toBe(false);
  } finally {
    client.close();
    other.close();
    vi.useRealTimers();
  }
});

it("consumes each connection's latest read exactly once", () => {
  const client = editorClient();
  const other = editorClient();
  expect(client.command(undefined)).toBe(false);
  client.read("old");
  client.read("current");
  expect(other.command("current")).toBe(false);
  expect(client.command("old")).toBe(false);
  expect(client.command("current")).toBe(true);
  expect(client.command("current")).toBe(false);
  client.close();
  other.close();
});

it("keeps a new read independent from an outstanding, connection-bound form", () => {
  const client = editorClient();
  const other = editorClient();
  expect(client.prompt("v1", call)).toBeUndefined();
  client.read("v1");
  const id = client.prompt("v1", call);
  expect(client.command("v1")).toBe(false);
  client.read("v2");
  expect(other.answer(true, id, "v1", call)).toBe(false);
  expect(client.answer(false, id, "v1", call)).toBe(false);
  expect(client.answer(true, id, "v2", call)).toBe(false);
  expect(client.answer(true, id, "v1", call)).toBe(true);
  expect(client.answer(true, id, "v1", call)).toBe(false);
  expect(client.command("v2")).toBe(true);
  client.close();
  other.close();
});

it.each(["timer", "wake"])(
  "expires the latest form on %s and cancels timers on disconnect",
  (mode) => {
    vi.useFakeTimers();
    const client = editorClient();
    try {
      client.read("v1");
      const first = client.prompt("v1", call);
      vi.advanceTimersByTime(1000);
      client.read("v1");
      const next = client.prompt("v1", call);
      expect(client.answer(true, first, "v1", call)).toBe(false);
      vi.advanceTimersByTime(299_999);
      expect(vi.getTimerCount()).toBe(1);
      if (mode === "timer") {
        vi.advanceTimersByTime(1);
        expect(vi.getTimerCount()).toBe(0);
      } else {
        vi.setSystemTime(Date.now() + 1);
      }
      expect(client.answer(true, next, "v1", call)).toBe(false);
      client.read("v2");
      client.prompt("v2", call);
      client.close();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      client.close();
      vi.useRealTimers();
    }
  },
);
