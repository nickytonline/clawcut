import { publicDestinations } from "./public-destinations.mjs";
import { expect, it } from "vite-plus/test";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { allowedDomains } from "../out/domains.js";
import { BlockList, isIPv6 } from "node:net";
import { sandboxPolicy, verifyNetworkPolicy } from "./openshell.mjs";
import { projectNetwork, saveNetwork } from "./project-network.mjs";

const exact = { host: "example.com", includeSubdomains: false };
const family = (ip) => (isIPv6(ip) ? "ipv6" : "ipv4");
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
        allowed_ips: publicDestinations,
        protocol: "rest",
        enforcement: "enforce",
        rules: ["GET", "HEAD"].map((method) => ({ allow: { method, path: "/**" } })),
      })),
    },
  });
});

it("restricts DNS answers to public IPv4 and allocated IPv6 unicast", () => {
  // Exercise the actual positive policy with an independent CIDR matcher.
  const permitted = new BlockList();
  for (const cidr of publicDestinations) {
    const [ip, prefix] = cidr.split("/");
    permitted.addSubnet(ip, Number(prefix), family(ip));
  }
  const allows = (ip) => permitted.check(ip, family(ip));
  for (const ip of [
    "0.0.0.0",
    "0.1.2.3",
    "10.0.0.1",
    "10.255.255.255",
    "100.64.0.0",
    "100.127.255.255",
    "127.0.0.1",
    "127.255.255.255",
    "169.254.169.254",
    "172.16.0.0",
    "172.17.0.1",
    "172.31.255.255",
    "192.0.0.1",
    "192.0.2.1",
    "192.88.99.1",
    "192.168.0.1",
    "198.18.1.1",
    "198.51.100.5",
    "203.0.113.7",
    "224.0.0.1",
    "239.255.255.255",
    "240.0.0.0",
    "255.255.255.255",
    "::",
    "::1",
    "::ffff:127.0.0.1",
    "::ffff:192.168.1.1",
    "::ffff:6440:1",
    "64:ff9b::a00:1",
    "2001::1",
    "2001:db8::1",
    "2001:db8:ffff:ffff:ffff:ffff:ffff:ffff",
    "2002:c0a8:101::1",
    "3fff::1",
    "fc00::1",
    "fd00::1",
    "fe80::1",
    "febf::1",
    "ff02::1",
  ]) {
    expect(allows(ip), ip).toBe(false);
  }
  for (const ip of [
    "1.1.1.1",
    "8.8.8.8",
    "100.63.255.255",
    "100.128.0.0",
    "172.15.255.255",
    "172.32.0.0",
    "192.167.255.255",
    "192.169.0.0",
    "223.255.255.255",
    "2001:db7:ffff::1",
    "2001:db9::1",
    "2001:4860:4860::8888",
    "2606:4700:4700::1111",
  ]) {
    expect(allows(ip), ip).toBe(true);
  }
});

it("requires the effective project policy to retain every address constraint", async () => {
  const text = await sandboxPolicy([recursive]);
  const network = JSON.parse(text.split("network_policies: ")[1]);
  network.project_assets.name = "project_assets";
  const verify = (source = "sandbox") =>
    verifyNetworkPolicy(
      JSON.stringify({
        status: "effective",
        scope: "sandbox",
        policy_source: source,
        policy: { network_policies: network },
      }),
      text,
    );
  expect(verify).not.toThrow();
  expect(() => verify("global")).toThrow();
  delete network.project_assets.endpoints[1].allowed_ips;
  expect(verify).toThrow("requested network policy");
});

it("rejects literal IPs and local-only names even in exact-host rules", () => {
  for (const host of [
    "localhost",
    "api.localhost",
    "dev.local",
    "host.docker.internal",
    "host.openshell.internal",
    "router.LAN",
    "home.arpa",
    "printer.home.arpa",
    " 10.0.0.1 ",
    "8.8.8.8",
    "127.1",
    "2130706433",
    "0x7f000001",
    "[::1]",
    "2606:4700:4700::1111",
    "::ffff:192.168.1.1",
  ]) {
    expect(allowedDomains.safeParse([{ ...exact, host }]).success, host).toBe(false);
  }
  expect(allowedDomains.safeParse([{ ...exact, host: "internal.example.com" }]).success).toBe(true);
});

it("keeps the largest supported lists within the OpenShell policy size budget", async () => {
  const domains = Array.from({ length: 64 }, (_, i) => ({
    host: [String(i).padStart(63, "a"), "b".repeat(63), "c".repeat(63), "d".repeat(61)].join("."),
    includeSubdomains: i < 45,
  }));
  // Protobuf encodes each short string with a one-byte tag and one-byte length.
  expect(publicDestinations.reduce((size, cidr) => size + cidr.length + 2, 0)).toBeLessThanOrEqual(
    2077,
  );
  await expect(sandboxPolicy(domains)).resolves.toContain("allowed_ips");
  await expect(sandboxPolicy(domains, [exact])).rejects.toThrow("policy size");
  await expect(
    sandboxPolicy(domains, [], {
      token: crypto.randomUUID(),
      method: "GET",
      url: "https://example.com/",
    }),
  ).rejects.toThrow("policy size");
  domains[45].includeSubdomains = true;
  await expect(sandboxPolicy(domains)).rejects.toThrow("policy size");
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
    const oldRules = [exact, { ...exact, host: "server.lan" }, { ...exact, host: "nas.home.arpa" }];
    await fs.writeFile(firstFile, JSON.stringify({ allowedDomains: oldRules }));
    expect(await projectNetwork(first, user)).toEqual({ domains: oldRules, approved: false });
    await expect(saveNetwork(first, user, oldRules)).rejects.toThrow("public domain");
    await expect(sandboxPolicy(oldRules)).rejects.toThrow("public domain");
    await saveNetwork(first, user, [exact]);
    expect(await projectNetwork(second, user)).toEqual({ domains: [exact], approved: false });
    expect((await projectNetwork(first, path.join(dir, "other-user"))).approved).toBe(false);
    await fs.writeFile(
      firstFile,
      JSON.stringify({ allowedDomains: [{ ...exact, includeSubdomains: true }] }),
    );
    expect((await projectNetwork(first, user)).approved).toBe(false);
    // A previously approved list may no longer fit alongside the IP policy.
    // Leave the entries visible for editing, with external access disabled.
    const large = Array.from({ length: 64 }, (_, i) => ({
      ...recursive,
      host: "assets" + i + ".org",
    }));
    const old = JSON.stringify({ allowedDomains: large });
    const permissions = path.join(user, "project-permissions");
    const [approval] = await fs.readdir(permissions);
    await fs.writeFile(firstFile, old);
    await fs.writeFile(path.join(permissions, approval), old);
    expect(await projectNetwork(first, user)).toEqual({ domains: large, approved: false });
    await expect(saveNetwork(first, user, large)).rejects.toThrow("policy size");
    expect(await fs.readFile(firstFile, "utf8")).toBe(old);
    await fs.writeFile(firstFile, "invalid");
    expect(await projectNetwork(first, user)).toEqual({ domains: [], approved: false });
    await saveNetwork(first, user, []);
    expect(await projectNetwork(first, user)).toEqual({ domains: [], approved: true });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

it("groups multiple prefixes under one host and keeps one-shot paths literal", async () => {
  const project = [
    { ...exact, pathPrefix: "/owner/" },
    { ...exact, pathPrefix: "/other" },
  ];
  const temporary = [{ ...recursive, pathPrefix: "/assets" }];
  const once = {
    token: crypto.randomUUID(),
    method: "GET",
    url: "https://example.com/My%20Photo$&.png?token=private",
  };
  const text = await sandboxPolicy(project, temporary, once);
  expect(text).not.toContain("private");
  const { project_assets, one_shot } = JSON.parse(text.split("network_policies: ")[1]);
  expect(project_assets.endpoints.map((e) => e.host)).toEqual([
    "example.com",
    "assets.example.org",
    "**.assets.example.org",
  ]);
  expect(project_assets.endpoints[0].rules).toEqual(
    ["/owner", "/owner/**", "/other", "/other/**"].flatMap((path) =>
      ["GET", "HEAD"].map((method) => ({ allow: { method, path } })),
    ),
  );
  expect(one_shot.endpoints).toMatchObject([
    {
      host: exact.host,
      rules: [{ allow: { method: "GET", path: "/My%20Photo$&.png" } }],
    },
  ]);
  for (const pathPrefix of [
    "",
    "/",
    "owner",
    "/owner/**",
    "/?",
    "/a//b",
    "/a/../b",
    "/a;x/b",
    "/a/%2E%2E/b",
    "/a%2Fb",
    "/a%2A",
    "/a%252F",
    "/a[0]",
    "/a{b,c}",
    "/a#b",
  ]) {
    expect(allowedDomains.safeParse([{ ...exact, pathPrefix }]).success, pathPrefix).toBe(false);
  }
  expect(allowedDomains.safeParse([...project, { ...exact, pathPrefix: "/owner" }]).success).toBe(
    false,
  );
  await expect(sandboxPolicy([], [], { ...once, url: "https://example.com/*" })).rejects.toThrow();
});
