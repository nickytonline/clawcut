import { blood } from "../out/blood.js";
import { z } from "zod";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";

const uri = z.string().max(256);
const listen = z.object({
  method: z.literal("subscriptions/listen"),
  params: z.object({
    notifications: z.object({ resourceSubscriptions: z.array(uri).max(64).optional() }),
  }),
});

// Only a status URI crosses the notification channel. Reading any words
// always requires a new, permission-checked tool call against the live cut.
export function transcriptUpdates(active) {
  const listeners = new Set();
  function current() {
    const s = active();
    const status = s?.speech?.status();
    return status?.revision
      ? { ...status, uri: "clawcut://project/" + s.id + "/transcript" }
      : undefined;
  }
  function connect(server, transport, socket) {
    const send = (method, params) =>
      transport.send({ jsonrpc: "2.0", method, params }).catch(() => socket.destroy());
    const changed = (key, id) =>
      send(
        "notifications/resources/updated",
        blood({ op: "protocol", method: "resources/updated", uri: key, id }),
      );
    const legacy = new Set();
    const streams = new Map();
    const update = () => {
      const key = current()?.uri;
      for (const resource of legacy) {
        if (resource === key) {
          void changed(key);
        } else {
          legacy.delete(resource);
        }
      }
      for (const [id, stream] of streams) {
        if (stream.uri === key) {
          void changed(key, id);
        } else {
          stream.close();
        }
      }
    };
    listeners.add(update);
    socket.once("close", () => {
      listeners.delete(update);
      for (const stream of streams.values()) {
        stream.close();
      }
    });
    for (const method of ["resources/subscribe", "resources/unsubscribe"]) {
      server.setRequestHandler(
        z.object({ method: z.literal(method), params: z.object({ uri }) }),
        ({ params }) => {
          if (method === "resources/unsubscribe") {
            legacy.delete(params.uri);
          } else if (params.uri === current()?.uri) {
            legacy.add(params.uri);
          } else {
            throw new McpError(ErrorCode.InvalidParams, "Unknown transcript resource.");
          }
          return {};
        },
      );
    }
    server.setRequestHandler(listen, ({ params }, { signal, requestId }) => {
      const key = current()?.uri;
      if (streams.size >= 8 || streams.has(requestId)) {
        throw new McpError(ErrorCode.InvalidRequest, "Subscription limit reached.");
      }
      const ack = blood({
        op: "protocol",
        method: "subscriptions/listen",
        id: requestId,
        uri: key,
        requested: params.notifications.resourceSubscriptions ?? [],
      });
      const { _meta } = ack;
      void send("notifications/subscriptions/acknowledged", ack);
      if (!ack.notifications.resourceSubscriptions) {
        return { _meta };
      }
      return new Promise((resolve) => {
        const close = () => {
          streams.delete(requestId);
          signal.removeEventListener("abort", close);
          resolve({ _meta });
        };
        streams.set(requestId, { uri: key, close });
        signal.addEventListener("abort", close, { once: true });
      });
    });
  }
  return {
    current,
    connect,
    changed: () => {
      for (const update of listeners) {
        update();
      }
    },
  };
}
