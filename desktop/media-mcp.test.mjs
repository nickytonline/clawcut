import { createServer } from "node:http";
import { expect, it, vi } from "vite-plus/test";
import { empty } from "../out/model.js";
import { mediaServer, networkToolName, toolName } from "./media-mcp.mjs";

it.each([false, "clawcut-check-aaaaaaaaaaaa.invalid"])(
  "only reports a matched network decision (%s)",
  async (target) => {
    const checkNetwork = vi.fn(async () => target);
    const media = mediaServer({
      project: empty("test"),
      question: "check network access",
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
      media.authorize({ tool: networkToolName, arguments: {} });
      expect(await check({ url: "https://example.invalid" })).toHaveProperty("error");
      expect(checkNetwork).not.toHaveBeenCalled();
      expect(await check()).toHaveProperty("result");
      expect(media.result.answer).toContain(target || "unverified");
      expect(media.result.answer.includes("OpenShell denied")).toBe(Boolean(target));
      expect(await check()).toHaveProperty("error");
      expect(checkNetwork).toHaveBeenCalledOnce();
    } finally {
      server.close();
    }
  },
);
