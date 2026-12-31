// Copied to a private test directory by studio-contract.mjs. No guest execution.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const dir = import.meta.dirname;
const { scenario, approval } = JSON.parse(fs.readFileSync(path.join(dir, "scenario")));
const record = (op) => fs.appendFileSync(path.join(dir, "calls"), op + " ");
const emit = (data) => process.stdout.write(JSON.stringify(data));
const args = process.argv.slice(2);
assert.deepEqual(args.splice(0, 4), [
  "--gateway-endpoint",
  "https://localhost:17670",
  "--color",
  "never",
]);
// The requested host must travel over stdin, never in the process list.
const demo = new URL("https://cdn.example.org/shots/demo");
for (const arg of args) assert.equal(arg.includes(demo.hostname), false);
const policyFile = path.join(dir, "policy.yaml");
switch (args[1]) {
  case "create":
    assert.ok(args.includes("--no-auto-providers") && args.includes("--no-keep"));
    assert.equal(args[args.indexOf("--policy") + 1], policyFile);
    record("create");
    break;
  case "get": {
    record("verify");
    const text = fs.readFileSync(policyFile, "utf8");
    const network = JSON.parse(text.split("network_policies: ")[1]);
    const [exact, wildcard] = network.project_assets.endpoints;
    if (scenario === "agent") {
      assert.equal(network.project_assets.endpoints.length, 1);
      assert.equal(exact.host, "example.org");
      assert.deepEqual(exact.rules, [{ allow: { method: "GET", path: "/preview" } }]);
    } else {
      assert.equal(exact.host, "example.org");
      assert.equal(wildcard.host, "**.example.org");
      assert.deepEqual(
        wildcard.rules,
        ["/shots", "/shots/**"].map((path) => ({ allow: { method: "GET", path } })),
      );
    }
    assert.ok(exact.allowed_ips.length > 100);
    if (scenario === "widened") delete exact.allowed_ips;
    emit({
      scope: "sandbox",
      status: "effective",
      policy_source: "sandbox",
      policy: {
        network_policies: network,
        landlock: { compatibility: "hard_requirement" },
        process: { run_as_user: "1000", run_as_group: "1000" },
        filesystem_policy: {
          include_workdir: false,
          read_only: ["/usr"],
          read_write: ["/sandbox"],
        },
      },
    });
    break;
  }
  case "exec": {
    assert.deepEqual(args.slice(-3, -1), ["/usr/local/bin/node", "-e"]);
    if (args.at(-1).includes("/clawcut-denied.txt")) {
      record("probe");
      process.stdout.write(scenario === "unverified" ? "readable" : "denied");
      break;
    }
    record("get");
    const input = JSON.parse(fs.readFileSync(0, "utf8"));
    assert.equal(input.asset, false);
    if (scenario === "agent") {
      assert.equal(input.href, "https://example.org/preview?clip=2");
      emit({ location: "/preview?clip=3" });
      break;
    }
    if (scenario === "revoke") fs.unlinkSync(approval);
    if (scenario === "redirect") emit({ location: "https://elsewhere.org/video" });
    else if (input.href.endsWith("/index")) emit({ location: "demo#fragment" });
    else {
      assert.equal(input.href, demo.href);
      emit({
        type: "text/html",
        data: Buffer.from('<a href="/unapproved">Demo</a>').toString("base64"),
      });
    }
    break;
  }
  case "delete":
    record("delete");
    break;
  default:
    assert.fail("Unexpected sandbox command");
}
