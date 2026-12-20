import { createServer } from "node:http";
import { expect, it, vi } from "vite-plus/test";
import { empty } from "../out/model.js";
import { mediaServer, networkToolName, requestedDomain, toolName } from "./media-mcp.mjs";

it.each([
  [undefined, false, "unverified"],
  [undefined, "clawcut-check-aaaaaaaaaaaa.invalid", "OpenShell denied"],
  ["example.com", 200, "HTTP 200"],
  ["example.com", 200, "www.example.com", "www.example.com"],
  ["example.com", 302, "HTTP 302"],
  ["example.com", "example.com", "OpenShell denied"],
  ["example.com", false, "unverified"],
  ["other.example.com", 200, "include the exact domain"],
])(
  "checks only an authorized network target (%s, %s)",
  async (domain, target, expected, urlHost) => {
    const args = domain ? { domain } : {};
    const checkNetwork = vi.fn(async () => target);
    const media = mediaServer({
      project: empty("test"),
      question: domain
        ? "Check https://" + (urlHost ?? "EXAMPLE.com") + "/private.png?token=secret"
        : "check network access",
      checkNetwork,
    });
    const server = createServer((req, res) => {
      void media.handle(req, res).catch(() => res.destroy());
    });
    await new Promise((resolve) => {
      server.listen(0, "127.0.0.1", resolve);
    });
    try {
      const { url, headers } = media.config(server.address().port).servers.media;
      const call = async (method, params) => {
        const response = await fetch(url, {
          method: "POST",
          headers: {
            ...headers,
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        });
        return response.json();
      };
      const check = (args = {}) =>
        call("tools/call", { name: "check_network_access", arguments: args });
      await call("tools/list", {});
      expect(await check()).toHaveProperty("error");
      media.authorize({ tool: toolName, arguments: { clipId: "c0", mode: "first_half" } });
      expect(await check()).toHaveProperty("error");
      media.authorize({ tool: networkToolName, arguments: args });
      expect(await check({ domain: "different.com" })).toHaveProperty("error");
      expect(await check({ url: "https://example.invalid" })).toHaveProperty("error");
      expect(checkNetwork).not.toHaveBeenCalled();
      expect(await check(args)).toHaveProperty("result");
      expect(media.result.answer).toContain(expected);
      expect(media.result.answer).not.toContain("secret");
      expect(await check(args)).toHaveProperty("error");
      if (domain === "other.example.com") {
        expect(checkNetwork).not.toHaveBeenCalled();
      } else {
        expect(checkNetwork).toHaveBeenCalledExactlyOnceWith(urlHost ?? domain);
      }
    } finally {
      server.close();
    }
  },
);

it("requires the exact hostname in the question and ignores path, credentials and lookalikes", () => {
  expect(requestedDomain("Can I access (EXAMPLE.com)?", "example.com")).toBe(true);
  for (const input of [
    "notexample.com",
    "www.example.com",
    "https://other.com/example.com",
    "https://example.com@other.com",
    "https://user:password@example.com",
    "https://example.com:8000",
    "http://example.com",
    "https://example.com.other.com",
  ]) {
    expect(requestedDomain(input, "example.com")).toBe(false);
  }
});
