import { spawn } from "node:child_process";
import path from "node:path";

// Windows has no equivalent of stopping and continuing a process group.
export const canSuspend = process.platform !== "win32";

function signalGroup(child, name) {
  if (child.pid && child.exitCode === null && child.signalCode === null) {
    try {
      process.kill(-child.pid, name);
    } catch {
      /* Already exited. */
    }
  }
}

// Holds the workers of one engine. The transcription machine decides when.
export function suspension() {
  const children = new Set();
  let held = false;
  const hold = (next) => {
    held = next;
    for (const child of children) {
      signalGroup(child, held ? "SIGSTOP" : "SIGCONT");
    }
  };
  return {
    suspend: () => hold(true),
    resume: () => hold(false),
    add(child) {
      children.add(child);
      // Playback can start after the job was accepted but before it spawned.
      if (held) {
        signalGroup(child, "SIGSTOP");
      }
    },
    delete: (child) => children.delete(child),
  };
}

// The analysis worker and FFmpeg or Whisper share a private process group.
export function cancelGroup(child) {
  if (process.platform !== "win32") {
    signalGroup(child, "SIGTERM");
    // A stopped process handles SIGTERM only once it continues.
    signalGroup(child, "SIGCONT");
    return;
  }
  if (!child.pid || child.exitCode !== null) {
    return;
  }
  try {
    const killer = spawn(
      path.join(process.env.SystemRoot, "System32", "taskkill.exe"),
      ["/PID", String(child.pid), "/T", "/F"],
      { windowsHide: true, stdio: "ignore" },
    );
    killer.on("error", () => child.kill());
  } catch {
    /* Already exited. */
  }
}
