import { readFileSync } from "node:fs";
import { z } from "zod";
import { spawn, execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import pino from "pino";
import { createActor, waitFor } from "xstate";
import { denialWait, endedProcess, guestPid, reportPid } from "./denial-wait.mjs";
import { imageData, downloadResult, downloadScript, imageLimit } from "./image-import.mjs";
import { publicAddressRequired } from "./public-destinations.mjs";
import { domainName } from "../out/domains.js";

const nonPublic = (reason) => reason === "policy_dns_no_valid_address";
const webScript = readFileSync(import.meta.dirname + "/sandbox/web-request.cjs", "utf8");
const webResult = z.union([
  z.strictObject({ data: imageData, type: z.string().max(128) }),
  z.strictObject({ location: z.string().min(1).max(2048) }),
  z.strictObject({ status: z.int().min(100).max(599) }),
  z.strictObject({ error: z.enum(["size", "empty"]) }),
]);
const execute = promisify(execFile);
// Never pass provider payloads, errors, raw CLI lines or project data here.
const terminal = pino({ base: null, timestamp: false }, process.stderr);
export function projectLog(session, changed, files) {
  const logger = files?.logger ?? terminal;
  const entries = [];
  // Private text is never serialized by Pino or the ordinary log snapshot.
  const details = new Map();
  // Never merge the CLI stream into structured events. Lines can include
  // private paths, command arguments and network destinations.
  let stream;

  const log = {
    entries,
    // Use a fresh identifier for logging. Never emit a renderer-supplied
    // request ID or prompt in the structured fields.
    request() {
      const requestId = randomUUID();
      return {
        record(source, event, message, fields, level, detail) {
          log.record(source, event, message, { ...fields, requestId }, level, detail);
        },
      };
    },
    startStream(sandbox) {
      const current = { sandbox, live: false, lines: [] };
      stream = current;
      return {
        append(line) {
          files?.sandboxLine(sandbox, line);
          const decision = denial(line);
          current.live = true;
          current.lines.unshift({
            id: randomUUID(),
            line: line.length > 8192 ? line.slice(0, 8192) + "… [truncated]" : line,
            denied: Boolean(decision),
            explanation: nonPublic(decision?.reason) ? publicAddressRequired : undefined,
          });
          if (current.lines.length > 200) {
            current.lines.pop();
          }
          return decision;
        },
        close() {
          current.live = false;
        },
      };
    },
    openShell() {
      return stream;
    },
    detail: (id) => details.get(id),
    clearThrough(latest) {
      // Keep any events that arrived while the confirmation was open.
      const index = entries.indexOf(latest);
      if (index < 0) {
        return;
      }
      for (const entry of entries.splice(index)) {
        details.delete(entry.detailId);
      }
      changed?.();
    },
    snapshot(denials, includeText) {
      return entries
        .values()
        .filter((row) => !denials || row.event.endsWith(".denied"))
        .map((row) =>
          includeText && row.detailId ? { ...row, detail: details.get(row.detailId) } : row,
        )
        .toArray();
    },
    record(source, event, message, fields = {}, level = "info", detail) {
      if (!logger.isLevelEnabled(level)) {
        return;
      }
      const entry = { session, time: Date.now(), source, event, message, ...fields };
      // DNS and TCP decisions may arrive after the turn ends. Only match a
      // check by its unique destination and sandbox, never by arrival time.
      if (event === "policy.denied" && entry.target) {
        const check = entries.find(
          (row) =>
            row.event === "check.started" &&
            row.sandbox === entry.sandbox &&
            row.target === entry.target,
        );
        if (check?.requestId) {
          entry.requestId = check.requestId;
          entry.message =
            "OpenShell blocked the agent’s network check against a reserved test address.";
        }
      }
      if (entry.requestId && event.endsWith(".denied")) {
        const start = entries.find(
          (row) => row.requestId === entry.requestId && row.event === "request.started",
        );
        detail = details.get(start?.detailId);
      }
      if (detail) {
        entry.detailId = randomUUID();
        details.set(entry.detailId, detail);
      }
      entries.unshift(entry);
      if (entries.length > 200) {
        details.delete(entries.pop().detailId);
      }
      logger[level](entry);
      changed?.();
    },
  };
  return log;
}

// OpenShell 0.1.12 emits OCSF decisions through its text CLI. Keep only the
// decision fields, never arbitrary URLs, process arguments or file names.
export function denial(line) {
  const match =
    /^\[(\d{10}\.\d+)\] \[sandbox\] \[OCSF\s*\] \[ocsf\] ((?:NET|HTTP|DNS|FS):[A-Z_]+) \[[A-Z]+\] DENIED (.+)$/.exec(
      line,
    );
  if (!match) {
    return;
  }
  const [, timestamp, operation, detail] = match;
  const target = /(?:^| -> )(clawcut-check-[a-f0-9]{12}\.invalid)(?::443)? /.exec(detail)?.[1];
  const reason =
    /\[reason:(policy_dns_ineligible|policy_dns_no_valid_address|transparent_tcp_policy_denied|network connections not allowed by policy)\]$/.exec(
      detail,
    )?.[1];
  return { operation, occurredAt: Number(timestamp) * 1000, reason, target };
}

// Keep named targets private in structured logs. Correlate only matching
// network events emitted after the check began, including a delayed TCP denial.
export function matchesDomainCheck(line, decision, check) {
  if (
    !check ||
    decision.occurredAt < check.started ||
    decision.occurredAt > check.started + (check.image ? 16_000 : 10_000)
  ) {
    return false;
  }
  const host =
    / NET:(?:OPEN|REFUSE) \[[A-Z]+\] DENIED (?:\/usr\/local\/bin\/node\(\d+\) -> )?([a-z0-9.-]+)(?::443)? /.exec(
      line,
    )?.[1];
  return (
    host === check.domain &&
    (nonPublic(decision.reason) ||
      decision.reason === "policy_dns_ineligible" ||
      decision.reason === "transparent_tcp_policy_denied")
  );
}

// A client error by itself is never proof of policy enforcement.
export function watchDenials(cli, endpoint, sandbox, options, signal, log) {
  let pending, named;
  const args = ["--gateway-endpoint", endpoint, "--color", "never"];
  const stream = log.startStream(sandbox);
  const monitor = spawn(cli, [...args, "logs", sandbox, "--source", "sandbox", "--tail"], options);
  monitor.stdin.end();
  monitor.stderr.resume();
  const lines = createInterface({ input: monitor.stdout });
  lines.on("line", (line) => {
    const decision = stream.append(line);
    if (!decision) {
      const pid = pending && endedProcess(line, pending.started);
      if (pid) {
        pending.wait.send({ type: "LOGGED_END", pid });
      }
      return;
    }
    if (matchesDomainCheck(line, decision, named)) {
      named.events.record(
        "OpenShell",
        "policy.denied",
        nonPublic(decision.reason)
          ? publicAddressRequired
          : named.web
            ? "OpenShell blocked the web request"
            : named.image
              ? "OpenShell blocked the image download"
              : "OpenShell blocked the requested domain check",
        { sandbox, ...decision },
        "warn",
      );
      if (pending?.target === named.domain) {
        pending.wait.send({ type: "DENIED", reason: decision.reason });
      }
      return;
    }
    const check = !!decision.target;
    log.record(
      "OpenShell",
      "policy.denied",
      nonPublic(decision.reason)
        ? publicAddressRequired
        : check
          ? "Network isolation check blocked"
          : "Sandbox access blocked",
      { sandbox, ...decision },
      "warn",
    );
    if (check && pending?.target === decision.target) {
      pending.wait.send({ type: "DENIED" });
    }
  });
  monitor.on("error", () => monitor.kill());
  monitor.once("close", () => {
    stream.close();
    if (!signal.aborted) {
      log.record("OpenShell", "logs.stopped", "Policy log stream unavailable", { sandbox }, "warn");
    }
    pending?.wait.send({ type: "STOP" });
  });
  signal.addEventListener("abort", () => monitor.kill(), { once: true });
  return async (events = log, requested, url, web) => {
    const operation = web ? AbortSignal.any([signal, web.signal]) : signal;
    operation.throwIfAborted();
    if (pending) {
      throw Error("Isolation check already running.");
    }
    const domain = domainName.optional().parse(requested);
    const target =
      domain ?? "clawcut-check-" + randomUUID().replaceAll("-", "").slice(0, 12) + ".invalid";
    const fields = domain ? { sandbox } : { sandbox, target };
    const started = Date.now();
    if (domain) {
      named = { events, domain, web: !!web, image: !!url, started };
    }
    const timeout = url ? 16_000 : 8000;
    const wait = createActor(denialWait, { input: { timeout } }).start();
    pending = { target, started, wait };
    const denied = () =>
      nonPublic(wait.getSnapshot().context.reason) ? { error: "non-public" } : target;
    const cancel = () => wait.send({ type: "STOP" });
    operation.addEventListener("abort", cancel, { once: true });
    try {
      events.record(
        "Clawcut",
        web ? "web.started" : url ? "download.started" : "check.started",
        web
          ? "Requesting web content inside OpenShell"
          : url
            ? "Requesting the image inside OpenShell"
            : events === log
              ? "Manual network isolation check"
              : domain
                ? "Checking HTTPS access to the requested domain"
                : "Agent requested a test of outbound network access",
        fields,
      );
      const execution = execute(
        cli,
        [
          ...args,
          "sandbox",
          "exec",
          "-n",
          sandbox,
          "--no-tty",
          "--no-login-shell",
          "--timeout",
          url ? "14" : "6",
          "--",
          "/usr/local/bin/node",
          "-e",
          ...(url
            ? [reportPid + (web ? webScript : downloadScript)]
            : [
                reportPid +
                  'fetch("https://"+process.argv[1]+"/",{method:"HEAD",redirect:"manual",signal:AbortSignal.timeout(4000)}).then(r=>console.log(r.status)).catch(()=>{})',
                target,
              ]),
        ],
        {
          ...options,
          timeout,
          signal: operation,
          maxBuffer: url ? 4 * Math.ceil(imageLimit / 3) + 1024 : 1024,
        },
      );
      if (url) {
        execution.child.stdin
          .on("error", () => {})
          .end(web ? JSON.stringify({ href: url.href, asset: web.asset }) : url.href);
      }
      const { stdout, stderr } = await execution;
      if (url && stdout.trim()) {
        const result = (web ? webResult : downloadResult).parse(JSON.parse(stdout));
        if (web) {
          events.record(
            "Clawcut",
            "web.response",
            "Web response received inside OpenShell",
            fields,
          );
          return result;
        }
        events.record(
          "Clawcut",
          result.data ? "download.completed" : "download.failed",
          result.data ? "Image received for validation" : "No supported image received",
          fields,
        );
        return result;
      }
      if (domain && /^[1-5]\d{2}$/.test(stdout.trim())) {
        const status = Number(stdout.trim());
        events.record(
          "Clawcut",
          "check.completed",
          "HTTPS response received (HTTP " + status + ")",
          fields,
        );
        return status;
      }
      wait.send({ type: "EXITED", pid: guestPid(stderr) });
      const settled = await waitFor(wait, (snapshot) => snapshot.hasTag("settled"));
      if (settled.matches("denied")) {
        return denied();
      }
    } catch {
      operation.throwIfAborted();
      // A confirmed denial stands even if the command then failed.
      if (wait.getSnapshot().matches("denied")) {
        return denied();
      }
    } finally {
      operation.removeEventListener("abort", cancel);
      pending = undefined;
      wait.stop();
    }
    events.record(
      "Clawcut",
      web ? "web.unverified" : url ? "download.failed" : "check.unverified",
      "No matching OpenShell denial received",
      fields,
      "warn",
    );
    return false;
  };
}
