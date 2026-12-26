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

// Only the Python parent stays awake. Its private control pipe closes on
// cancellation or if Electron exits, even when the tool group is stopped.
export function suspension() {
  const children = new Set();
  let held = false;
  const hold = (next) => {
    held = next;
    for (const child of children) {
      child.stdio[3].write(held ? "P" : "R");
    }
  };
  return {
    suspend: () => hold(true),
    resume: () => hold(false),
    add(child) {
      if (!child.pid) {
        return;
      }
      const pipe = child.stdio[3];
      // A hold can race the worker's exit. Closing the pipe also cancels
      // the tool if the control channel itself breaks.
      pipe.on("error", () => pipe.destroy());
      children.add(child);
      if (held) {
        pipe.write("P");
      }
    },
    delete(child) {
      if (children.delete(child)) {
        child.stdio[3].destroy();
      }
    },
  };
}

// Other cancellable jobs use a single process group. Use SIGKILL only when the
// caller removes the scratch files itself.
export function cancelGroup(child, signal = "SIGTERM") {
  if (process.platform !== "win32") {
    signalGroup(child, signal);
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
