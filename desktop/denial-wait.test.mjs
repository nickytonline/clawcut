import { createActor, SimulatedClock } from "xstate";
import { expect, it } from "vite-plus/test";
import { denialWait, endedProcess, guestPid } from "./denial-wait.mjs";

const header = "[1797738771.637] [sandbox] [OCSF ] [ocsf] ";
const logged = (pid) => ({ type: "LOGGED_END", pid });
const exited = (pid) => ({ type: "EXITED", pid });

function start() {
  const clock = new SimulatedClock();
  const actor = createActor(denialWait, { clock, input: { timeout: 16_000 } }).start();
  const send = (...events) => {
    for (const event of events) {
      actor.send(event);
    }
    const { value } = actor.getSnapshot();
    return typeof value === "string" ? value : value.waiting;
  };
  return { clock, send };
}

it("settles once the log reports the end of the same process, in either order", () => {
  expect(start().send(exited("88"))).toBe("draining");
  expect(start().send(exited("88"), logged("88"))).toBe("unverified");
  expect(start().send(logged("88"))).toBe("running");
  expect(start().send(logged("88"), exited("88"))).toBe("unverified");
});

it("keeps a denial that arrives before or after the process exits", () => {
  const denied = { type: "DENIED" };
  expect(start().send(denied, logged("88"), exited("88"))).toBe("denied");
  expect(start().send(exited("88"), denied, logged("88"))).toBe("denied");
  expect(start().send(exited("88"), logged("88"), denied)).toBe("unverified");
});

it.each([
  ["another process ends", ["88", "73"]],
  ["the PID is unknown", [undefined, "73"]],
])("waits for the full deadline when %s", (_name, [pid, other]) => {
  const { clock, send } = start();
  expect(send(logged(other), exited(pid), logged(other))).toBe("draining");
  clock.increment(15_999);
  expect(send()).toBe("draining");
  clock.increment(1);
  expect(send()).toBe("unverified");
  expect(send({ type: "DENIED" })).toBe("unverified");
});

it("stops in either phase", () => {
  expect(start().send({ type: "STOP" })).toBe("unverified");
  expect(start().send(exited("88"), { type: "STOP" }, { type: "DENIED" })).toBe("unverified");
});

it("keeps a bounded log window and waits for the deadline if the end line was evicted", () => {
  const { clock, send } = start();
  const lines = Array.from({ length: 200 }, (_, i) => logged(String(i + 1)));
  expect(send(logged("300"), ...lines, exited("300"))).toBe("draining");
  clock.increment(16_000);
  expect(send()).toBe("unverified");
});

it("does not mistake a numeric warning for the PID", () => {
  expect(guestPid("128\n")).toBe("128");
  expect(guestPid("128\r\nwarning")).toBe("128");
  expect(guestPid("128 ms elapsed")).toBeUndefined();
  expect(guestPid("")).toBeUndefined();
});

it("reads only the supervisor's process end events since the request started", () => {
  const started = 1_797_738_771_637;
  const end = "PROC:TERMINATE [INFO] /usr/bin/bash(128) [exit:0]";
  expect(endedProcess(header + end, started)).toBe("128");
  expect(endedProcess(header + end, started + 1)).toBeUndefined();
  expect(endedProcess("model output " + header + end, started)).toBeUndefined();
  expect(endedProcess(header + "PROC:LAUNCH [INFO] /usr/bin/bash(128)", started)).toBeUndefined();
  expect(
    endedProcess(
      header + "NET:OPEN [MED] DENIED /usr/local/bin/node(128) -> example.org:443 [exit:0]",
      started,
    ),
  ).toBeUndefined();
});
