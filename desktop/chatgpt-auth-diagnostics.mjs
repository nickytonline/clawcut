// Loaded only by the host-side sign-in process. Never print OAuth payloads,
// headers, query strings, or raw error messages.
import { subscribe } from "node:diagnostics_channel";
import { appendFileSync, constants, writeFileSync } from "node:fs";
import { getCACertificates } from "node:tls";
import pino from "pino";

// The launcher sets cwd to the dedicated provider directory. The CLI may
// exit immediately on error, so write the few debug events synchronously.
const logger = pino(
  {
    level: process.env.CLAWCUT_LOG_LEVEL ?? "info",
    base: { source: "Clawcut sign-in" },
  },
  {
    write(line) {
      process.stderr.write(line);
      try {
        appendFileSync("chatgpt-signin.log", line, {
          flag: constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW,
          mode: 0o600,
        });
      } catch {
        // Terminal output remains available if the diagnostic file cannot be written.
      }
    },
  },
);

if (logger.isLevelEnabled("debug")) {
  logger.debug(
    {
      node: process.version,
      openssl: process.versions.openssl,
      trustedCertificates: getCACertificates("default").length,
    },
    "Starting sign-in",
  );

  // Observe the public issuer before Node closes a rejected connection.
  subscribe("net.client.socket", ({ socket }) => {
    if (!socket?.encrypted) {
      return;
    }
    socket.prependOnceListener("secure", () => {
      try {
        if (socket.servername !== "auth.openai.com") {
          return;
        }
        const issuer = socket.getPeerCertificate().issuer?.CN;
        if (typeof issuer === "string" && /^[\w .(),-]{1,100}$/.test(issuer)) {
          logger.debug({ issuer }, "Certificate presented for auth.openai.com");
        }
      } catch {
        // A missing peer certificate must not change the TLS result.
      }
    });
  });
}

function stageFor(request) {
  const url = new URL(request.path, request.origin);
  if (url.origin !== "https://auth.openai.com") {
    return;
  }
  return {
    "/api/accounts/oauth/token": "token exchange",
    "/.well-known/jwks.json": "signing-key retrieval",
  }[url.pathname];
}

if (logger.isLevelEnabled("debug")) {
  for (const [channel, event] of [
    ["undici:request:create", "started"],
    ["undici:request:headers", "received response"],
  ]) {
    subscribe(channel, ({ request }) => {
      try {
        const stage = stageFor(request);
        if (stage) {
          logger.debug({ stage }, event);
        }
      } catch {
        // Diagnostics must never interrupt authentication.
      }
    });
  }
}

subscribe("undici:request:error", ({ request, error }) => {
  try {
    const stage = stageFor(request);
    if (!stage) {
      return;
    }
    const codes = new Set();
    const pending = [error];
    const seen = new Set();
    while (pending.length && seen.size < 20) {
      const item = pending.shift();
      if (!item || typeof item !== "object" || seen.has(item)) {
        continue;
      }
      seen.add(item);
      if (
        typeof item.code === "string" &&
        /^(?:E[A-Z]+|UND_ERR_[A-Z_]+|[A-Z_]*(?:CERT|ISSUER|SELF_SIGNED|UNABLE_TO_VERIFY_LEAF)[A-Z_]*)$/.test(
          item.code,
        ) &&
        item.code.length <= 80
      ) {
        codes.add(item.code);
      }
      pending.push(item.cause);
      if (Array.isArray(item.errors)) {
        pending.push(...item.errors.slice(0, 20));
      }
    }
    logger.debug({ stage, codes: [...codes] }, "Request failed");
    if ([...codes].some((code) => /CERT|ISSUER|SELF_SIGNED|UNABLE_TO_VERIFY_LEAF/.test(code))) {
      writeFileSync("clawcut-signin-result", "certificate", {
        flag: "wx",
        mode: 0o600,
      });
    }
  } catch {
    // Diagnostics must never interrupt authentication.
  }
});
