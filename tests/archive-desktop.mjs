import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { product } from "../desktop/product.mjs";

const sha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const name = path.basename(product) + "-" + sha;
const archive = name + ".tar.gz";
await mkdir("artifacts", { recursive: true });
const file = path.join("artifacts", archive);
execFileSync("tar", ["-czf", file, "-C", path.dirname(product), path.basename(product)], {
  stdio: "inherit",
});
const hash = createHash("sha256");
for await (const chunk of createReadStream(file)) hash.update(chunk);
const digest = hash.digest("hex");
await writeFile(file + ".sha256", digest + "  " + archive + "\n");
const metadata = {
  sha,
  platform: process.platform,
  arch: process.arch,
  archive,
  sha256: digest,
  run: process.env.GITHUB_RUN_ID,
  attempt: process.env.GITHUB_RUN_ATTEMPT,
};
await writeFile(path.join("artifacts", name + ".json"), JSON.stringify(metadata, null, 2) + "\n");
console.log(metadata);
if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, "name=" + name + "\n");
