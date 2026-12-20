import { expect, it } from "vite-plus/test";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { allowedDomains } from "../out/domains.js";
import { sandboxPolicy } from "./openshell.mjs";
import { projectNetwork, saveNetwork } from "./project-network.mjs";

const exact = { host: "example.com", includeSubdomains: false };
const recursive = { host: "assets.example.org", includeSubdomains: true };

it("only grants the requested exact and recursive HTTPS hosts to sandbox Node", async () => {
  const base = await sandboxPolicy([]);
  expect(base).toContain("network_policies: {}");
  const policy = await sandboxPolicy([{ ...exact, host: " EXAMPLE.COM " }, recursive]);
  expect(policy.split("network_policies:")[0]).toBe(base.split("network_policies:")[0]);
  const parsed = JSON.parse(policy.split("network_policies: ")[1]);
  expect(parsed).toEqual({
    project_assets: {
      binaries: [{ path: "/usr/local/bin/node" }],
      endpoints: ["example.com", "assets.example.org", "**.assets.example.org"].map((host) => ({
        host,
        port: 443,
        protocol: "rest",
        enforcement: "enforce",
        access: "read-only",
      })),
    },
  });
});

it("rejects dangerous or ambiguous entries before creating a policy", () => {
  for (const host of [
    "*.example.com",
    "https://example.com",
    "localhost",
    "127.0.0.1",
    "test.local",
    "test.internal",
    "example.com:443",
    "example.com/a",
    "example.com\nfoo: yes",
    "co.uk",
    "github.io",
    "bad..host",
  ]) {
    expect(allowedDomains.safeParse([{ host, includeSubdomains: true }]).success).toBe(false);
  }
  expect(allowedDomains.safeParse([exact, { ...exact, host: "EXAMPLE.COM" }]).success).toBe(false);
  expect(allowedDomains.safeParse([{ ...exact, includeSubdomains: "false" }]).success).toBe(false);
});

it("keeps approvals scoped to a project folder and fails closed on copied or changed settings", async () => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), "clawcut-network-")));
  try {
    const first = path.join(dir, "one");
    const second = path.join(dir, "two");
    const user = path.join(dir, "user");
    for (const root of [first, second]) {
      await fs.mkdir(path.join(root, ".clawcut"), { recursive: true });
    }
    expect(await projectNetwork(first, user)).toEqual({ domains: [], approved: true });
    await saveNetwork(first, user, [exact]);
    expect(await projectNetwork(first, user)).toEqual({ domains: [exact], approved: true });
    const firstFile = path.join(first, ".clawcut/network.json");
    await fs.copyFile(firstFile, path.join(second, ".clawcut/network.json"));
    expect(await projectNetwork(second, user)).toEqual({ domains: [exact], approved: false });
    expect((await projectNetwork(first, path.join(dir, "other-user"))).approved).toBe(false);
    await fs.writeFile(
      firstFile,
      JSON.stringify({ allowedDomains: [{ ...exact, includeSubdomains: true }] }),
    );
    expect((await projectNetwork(first, user)).approved).toBe(false);
    await fs.writeFile(firstFile, "invalid");
    expect(await projectNetwork(first, user)).toEqual({ domains: [], approved: false });
    await saveNetwork(first, user, []);
    expect(await projectNetwork(first, user)).toEqual({ domains: [], approved: true });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
