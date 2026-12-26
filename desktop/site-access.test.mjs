import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vite-plus/test";
import {
  verifySiteAddress,
  siteAccess,
  resolveSite,
  siteEndpoint,
  savedSites,
} from "./site-access.mjs";
import { projectWeb } from "./web.mjs";
import { saveNetwork } from "./project-network.mjs";
import { privateAddress, siteInput, siteLabel } from "../out/sites.js";

const picture = { type: "image/png", data: "YQ==" };
const server = "http://studio.lan:3000";
const url = server + "/assets/logo.png?size=20";
const ip = "192.168.1.50";
const answer = (address) => [{ address }];

async function setup(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), "clawcut-sites-")));
  t.onTestFinished(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, ".clawcut"));
  const user = path.join(root, "user");
  const network = await saveNetwork(root, user, []);
  const lookup = vi.fn().mockResolvedValue(answer(ip));
  const events = { record: vi.fn() };
  const agent = { status: () => "ready", web: vi.fn(), site: vi.fn().mockResolvedValue(picture) };
  const session = { root, network, agent };
  const access = siteAccess(session);
  t.onTestFinished(() => access.close());
  const web = projectWeb(
    () => session,
    () => user,
    undefined,
    lookup,
    async () => {},
  );
  const fetch = (target = url, signal = new AbortController().signal, internal = true) =>
    web(
      session,
      { name: "import_web_asset", arguments: { url: target } },
      signal,
      events,
      internal ? { agent: true, requested: target } : undefined,
    );
  const prompt = () => vi.waitFor(() => expect(access.prompt).toBeDefined(), { interval: 5 });
  const decide = (choice) => access.decide({ id: "editor", token: access.prompt.token, choice });
  return { fetch, agent, access, lookup, prompt, decide, session, user };
}

it("keeps the default scheme implicit but shows HTTP and custom ports", () => {
  expect(siteInput("https://Example.COM/")).toBe("example.com");
  expect(siteLabel(siteInput(ip + ":3000"))).toBe(ip + ":3000");
  expect(siteLabel(siteInput(server))).toBe(server);
  for (const address of [
    "127.0.0.1",
    "169.254.169.254",
    "0.0.0.0",
    "::1",
    "fc::1",
    "::ffff:192.168.1.50",
    "fe80::2",
    "ff02::1",
    "2001:db8::1",
    "8.8.8.8",
    "100.64.0.1",
  ]) {
    expect(privateAddress(address)).toBe(false);
  }
  for (const address of [ip, "172.17.0.1", "10.1.2.3", "fd00::1"]) {
    expect(privateAddress(address)).toBe(true);
  }
});

it("pins a single IP, GET, port and literal path without disclosing the query to the policy", async () => {
  const target = new URL(url);
  const site = await resolveSite(target, async () => answer(ip));
  const verified = siteEndpoint(target, site);
  expect(verified.endpoint).toMatchObject({
    host: "studio.lan",
    allowed_ips: [ip + "/32"],
    port: 3000,
    rules: [{ allow: { method: "GET", path: "/assets/logo.png" } }],
  });
  expect(verified.target.search).toBe("?size=20");
  expect(() => siteEndpoint(new URL("/**", url), site)).toThrow();
  expect(() => siteEndpoint(new URL("https://studio.lan:3000/"), site)).toThrow();
  expect(
    await resolveSite(target, async () => [...answer(ip), ...answer("8.8.8.8")]),
  ).toBeUndefined();
  expect(await resolveSite(target, async () => answer("127.0.0.1"))).toBeUndefined();
  const secure = new URL("https://studio.lan:4000/a");
  const v6 = await resolveSite(secure, async () => answer("fd00::12"));
  expect(siteEndpoint(secure, v6).endpoint).toMatchObject({
    host: "studio.lan",
    port: 4000,
    allowed_ips: ["fd00::12/128"],
  });
});

it("requires a fresh decision after one GET, a redirect or a denial", async (t) => {
  const { fetch, agent, access, prompt, decide, session, user } = await setup(t);
  agent.site.mockResolvedValueOnce({ location: "/another.png" });
  const first = fetch();
  await prompt();
  const token = access.prompt.token;
  expect(access.prompt).toMatchObject({ url, address: ip });
  expect(agent.site).not.toHaveBeenCalled();
  decide("once");
  await prompt();
  expect(access.prompt.url).toBe(server + "/another.png");
  expect(() => access.decide({ id: "demo", choice: "project", token })).toThrow();
  decide("deny");
  await expect(first).rejects.toThrow("Access denied");
  expect(agent.site).toHaveBeenCalledOnce();
  expect(await savedSites(session, user)).toEqual([]);
  expect(access.temporary).toEqual([]);
});

it("limits temporary grants to a single origin and address, then revokes them", async (t) => {
  const { fetch, agent, access, lookup, prompt, decide } = await setup(t);
  const first = fetch();
  await prompt();
  decide("session");
  await first;
  await fetch(server + "/other.png");
  expect(agent.site).toHaveBeenCalledTimes(2);
  const changed = fetch(server.replace("3000", "3001") + "/other.png");
  await prompt();
  decide("deny");
  await expect(changed).rejects.toThrow("Access denied");
  lookup.mockResolvedValueOnce(answer("192.168.1.51"));
  const rebound = fetch();
  await prompt();
  decide("deny");
  await expect(rebound).rejects.toThrow("Access denied");
  access.revoke(server);
  expect(access.temporary).toEqual([]);
  const last = fetch();
  await prompt();
  access.close();
  await expect(last).rejects.toThrow("Project closed");
  expect(agent.site).toHaveBeenCalledTimes(2);
});

it("saves project exceptions only on this device and keeps them out of external MCP", async (t) => {
  const { fetch, agent, prompt, decide, session, user } = await setup(t);
  const first = fetch();
  await prompt();
  decide("project");
  await first;
  await fetch();
  expect(await savedSites({ ...session }, user)).toEqual([{ origin: server, address: ip }]);
  expect(await savedSites(session, path.join(user, "other"))).toEqual([]);
  expect(
    await fs.readFile(path.join(session.root, ".clawcut", "network.json"), "utf8"),
  ).not.toContain("studio");
  await expect(fetch(url, undefined, false)).rejects.toThrow("public HTTPS");
  agent.site.mockResolvedValueOnce({ location: "http://other.lan:3000/secret" });
  await expect(fetch()).rejects.toThrow("Redirect blocked");
  expect(agent.web).not.toHaveBeenCalled();
  expect(agent.site).toHaveBeenCalledTimes(3);
});

it("discards late permission on cancellation and never lets wildcard rules grant private access", async (t) => {
  const { session, user, fetch, prompt, access, agent } = await setup(t);
  session.network = await saveNetwork(session.root, user, [
    { host: "example.com", includeSubdomains: true },
  ]);
  const controller = new AbortController();
  const result = fetch("https://preview.example.com/demo", controller.signal);
  await prompt();
  const token = access.prompt.token;
  controller.abort();
  await expect(result).rejects.toThrow();
  expect(() => access.decide({ id: "editor", choice: "session", token })).toThrow();
  expect(agent.site).not.toHaveBeenCalled();
  expect(agent.web).not.toHaveBeenCalled();
});

it("blocks host interfaces, Docker gateways and aliases, and fails closed without the bridge", async () => {
  const docker = vi.fn(async (_, args) => ({
    stdout: args[1] === "ls" ? "123456789abc" : JSON.stringify([{ Gateway: "192.168.1.1" }]),
  }));
  const machine = { eth0: answer("192.168.1.2") };
  const resolve = async () => answer("192.168.1.3");
  for (const address of ["192.168.1.1", "192.168.1.2", "192.168.1.3"]) {
    await expect(verifySiteAddress(address, docker, machine, resolve)).rejects.toThrow(
      "cannot be approved",
    );
  }
  await verifySiteAddress(ip, docker, machine, resolve);
  await expect(
    verifySiteAddress(ip, async () => ({ stdout: "" }), machine, resolve),
  ).rejects.toThrow("Docker network");
  const target = await resolveSite(new URL(url), async () => [...answer("fd00::1"), ...answer(ip)]);
  expect(target.address).toBe(ip);
});
it("does not resolve a different destination, MCP input or a provider-generated URL", async (t) => {
  const { lookup, session, user } = await setup(t);
  const call = projectWeb(
    () => session,
    () => user,
    undefined,
    lookup,
  );
  const input = { name: "import_web_asset", arguments: { url } };
  for (const turn of [
    undefined,
    { agent: true },
    { agent: true, requested: "https://example.com/" },
    { agent: true, requested: url, fetch: vi.fn() },
  ]) {
    await expect(
      call(session, input, new AbortController().signal, { record: vi.fn() }, turn),
    ).rejects.toThrow();
  }
  expect(lookup).not.toHaveBeenCalled();
});
