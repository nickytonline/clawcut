// Stand in for the two CLIs. Never run the proposed script. The real Blood
// worker still has to send and receive the exact pixels and encode the MP4.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { inflateSync } from "node:zlib";

const dir = process.env.HOME;
const scenario = fs.readFileSync(path.join(dir, "scenario"), "utf8");
const record = (step) => fs.appendFileSync(path.join(dir, "calls"), step + " ");
const args = process.argv.slice(2);
const container = "a".repeat(64);
const id = "74939262-bc31-45ad-80ac-3a35c76893aa";
const rgb = 720 * 1280 * 3;

if (path.basename(process.argv[1]) === "docker") {
  if (args[0] === "ps" && args.includes("--all")) {
    record("clean");
  } else if (args[0] === "ps") {
    assert.ok(args.includes("label=openshell.ai/sandbox-id=" + id));
    assert.ok(args.includes("label=openshell.ai/isolation-role=sandbox"));
    record("identify");
    console.log(container);
  } else if (args[0] === "inspect") {
    assert.equal(args.at(-1), container);
    console.log("32");
  } else if (args[0] === "update") {
    assert.deepEqual(args, [
      "update",
      "--memory-swap",
      "2147483648",
      "--pids-limit",
      "32",
      container,
    ]);
    record("restrict");
  } else {
    assert.equal(args[0], "cp");
    assert.equal(args[2], container + ":/clip.z");
    assert.equal(fs.statSync(args[1]).mode & 0o777, 0o444);
    let data = fs.readFileSync(args[1]);
    for (let i = 0; i < 2; i++) {
      const start = data.indexOf(10) + 1;
      const end = start + Number(data.subarray(0, start - 1));
      assert.equal(inflateSync(data.subarray(start, end)).length, rgb);
      data = data.subarray(end);
    }
    assert.equal(data.length, 0);
    record("copy");
  }
} else {
  args.splice(0, 4);
  if (args[1] === "create") {
    assert.ok(args.includes("--no-auto-providers") && args.includes("--no-keep"));
    assert.match(
      fs.readFileSync(args[args.indexOf("--policy") + 1], "utf8"),
      /network_policies: \{\}/,
    );
    record("create");
  } else if (args[0] === "policy") {
    record("verify");
    console.log(
      JSON.stringify({
        status: "effective",
        policy_source: "sandbox",
        scope: "sandbox",
        policy: {
          network_policies: {},
          landlock: { compatibility: "hard_requirement" },
          process: { run_as_user: "1000", run_as_group: "1000" },
          filesystem_policy: {
            include_workdir: false,
            read_only: ["/usr", "/clip.z"],
            read_write: ["/sandbox"],
          },
        },
      }),
    );
  } else if (args[1] === "get") {
    console.log(JSON.stringify({ id, name: args[2] }));
  } else if (args[1] === "delete") {
    record("delete");
  } else {
    assert.equal(args[1], "exec");
    const op = args.indexOf("/usr/local/lib/render.py") + 1;
    assert.ok(op);
    record(args[op]);
    switch (args[op]) {
      case "probe":
        assert.deepEqual(args.slice(op + 1), ["67108864", "2147483648", "64"]);
        console.log(scenario === "unverified" ? "67108865 268435456" : "67108864 268435456");
        break;
      case "render": {
        const input = fs.readFileSync(0);
        const start = input.indexOf(10) + 1;
        const spec = JSON.parse(input.subarray(0, start));
        assert.equal(input.length - start, rgb);
        assert.equal(spec.frames, 2);
        assert.equal(spec.audio, false);
        assert.ok(!spec.script.includes(dir));
        assert.equal(spec.script.includes("/clip.z"), scenario === "effect");
        if (scenario === "sequence") {
          const second = spec.script.includes('caption = "Circle"');
          assert.ok(
            spec.script.startsWith(
              second
                ? 'scene = 1\nstart_frame = 2\ncaption = "Circle"'
                : 'scene = 0\nstart_frame = 0\ncaption = "Square"',
            ),
          );
          assert.ok(input.subarray(start).equals(Buffer.alloc(rgb)));
        }
        if (scenario === "animation") {
          assert.equal(spec.mode, "pixels");
          assert.match(spec.script, /def camera\(t\)/);
          assert.match(spec.script, /def frame\(t\)/);
          assert.ok(!spec.script.includes("Private.png"));
          const center = start + (640 * 720 + 360) * 3;
          assert.ok(input[center] > 240 && input[center + 1] < 16 && input[center + 2] < 16);
        }
        if (scenario === "cancel") await new Promise((resolve) => setTimeout(resolve, 15000));
        if (scenario !== "short")
          process.stdout.write(Buffer.alloc(rgb * 2 + Number(scenario === "excess")));
        break;
      }
      case "events":
        console.log(scenario === "limit" ? "71" : "0");
        break;
      default:
        assert.fail("Unexpected guest command");
    }
  }
}
