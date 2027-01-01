// Copied to a private test directory by studio-contract.mjs. No guest execution.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const dir = import.meta.dirname;
const { scenario, approval } = JSON.parse(fs.readFileSync(path.join(dir, "scenario")));
const record = (op) => fs.appendFileSync(path.join(dir, "calls"), op + " ");
const emit = (data) => process.stdout.write(JSON.stringify(data));
const args = process.argv.slice(2);
const revokeSite = () => fs.writeFileSync(approval.replace(/\.json$/, ".sites.json"), "[]");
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
switch (args[0] === "logs" ? "logs" : args[1]) {
  case "logs": {
    assert.match(args[1], /^clawcut-[a-f0-9]{8}$/);
    assert.deepEqual(args.slice(2), ["--source", "sandbox", "--tail"]);
    record("logs");
    const host = ["agent-denied", "head-denied"].includes(scenario) ? "example.org" : demo.hostname;
    const decision = (name, at) =>
      `[${at.toFixed(3)}] [sandbox] [OCSF  ] [ocsf] NET:OPEN [LOW] DENIED /usr/local/bin/node(42) -> ${name}:443 [reason:policy_dns_ineligible]\n`;
    const now = Date.now() / 1000;
    process.stdout.write(decision(host, now - 120));
    process.stdout.write(decision("other.example.org", now));
    if (scenario === "partial") {
      process.stdout.write(decision(host, now).trimEnd());
      setTimeout(() => process.stdout.write(" invalid suffix\n"), 120);
    } else if (scenario !== "unrelated") process.stdout.write(decision(host, now));
    break;
  }
  case "create":
    assert.ok(args.includes("--no-auto-providers") && args.includes("--no-keep"));
    assert.equal(args[args.indexOf("--policy") + 1], policyFile);
    record("create");
    break;
  case "get": {
    record("verify");
    const text = fs.readFileSync(policyFile, "utf8");
    const network = JSON.parse(text.split("network_policies: ")[1]);
    const [exact, wildcard] = (network.project_assets ?? network.approved_site).endpoints;
    if (scenario.startsWith("site")) {
      assert.deepEqual(Object.keys(network), ["approved_site"]);
      assert.equal(network.approved_site.endpoints.length, 1);
      assert.equal(exact.host, "192.168.171.41");
      assert.equal(exact.port, 3000);
      assert.deepEqual(exact.allowed_ips, ["192.168.171.41/32"]);
      assert.deepEqual(exact.rules, [{ allow: { method: "GET", path: "/demo" } }]);
      assert.ok(!text.includes("token=1"));
      if (scenario === "site-widened") exact.allowed_ips = ["192.168.171.0/24"];
    } else if (scenario.startsWith("head")) {
      assert.deepEqual(Object.keys(network), ["project_assets"]);
      assert.equal(network.project_assets.endpoints.length, 1);
      assert.equal(exact.host, "example.org");
      assert.equal(exact.port, 443);
      assert.deepEqual(exact.rules, [{ allow: { method: "HEAD", path: "/" } }]);
      if (scenario === "head-widened") exact.rules[0].allow.method = "GET";
    } else if (scenario === "agent" || scenario === "agent-denied") {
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
    if (!scenario.startsWith("site")) assert.ok(exact.allowed_ips.length > 100);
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
      if (scenario === "site-before") revokeSite();
      process.stdout.write(scenario === "unverified" ? "readable" : "denied");
      break;
    }
    if (scenario.startsWith("head")) {
      // Only the sandbox name varies. The destination must arrive over stdin.
      assert.match(args[3], /^clawcut-[a-f0-9]{8}$/);
      assert.deepEqual(args, [
        "sandbox",
        "exec",
        "-n",
        args[3],
        "--no-tty",
        "--no-login-shell",
        "--timeout",
        "6",
        "--",
        "/usr/local/bin/node",
        "-e",
        "const href=require('node:fs').readFileSync(0,'utf8');fetch(href,{method:'HEAD',redirect:'manual',signal:AbortSignal.timeout(4000)}).then(r=>console.log(r.status)).catch(()=>{})",
      ]);
      assert.equal(fs.readFileSync(0, "utf8"), "https://example.org/");
      record("head");
      if (scenario === "head") process.stdout.write("302\n");
      if (scenario === "head-bad") process.stdout.write("200\n302\n");
      break;
    }
    record("get");
    const input = JSON.parse(fs.readFileSync(0, "utf8"));
    assert.equal(input.asset, false);
    if (["denied", "agent-denied", "unrelated", "partial"].includes(scenario)) break;
    if (scenario.startsWith("site")) {
      assert.equal(input.href, "http://192.168.171.41:3000/demo?token=1");
      assert.equal(input.site, input.href);
      if (scenario === "site-during") revokeSite();
      emit({ location: scenario === "site-other" ? "http://192.168.171.42:3000/next" : "/next" });
      break;
    }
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
