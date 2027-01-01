import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { characterEntities } from "character-entities";
import { parse } from "yaml";
import { getDomain } from "tldts";
import trie from "tldts/dist/cjs/src/data/trie.js";
import { createHash } from "node:crypto";
import { blockedIPv4, publicIPv6 } from "../src/network-ranges.ts";
import { publicCidrs } from "./public-cidrs.mjs";
import { agentImage, mediaImage } from "./openshell-config.mjs";

const root = path.resolve(import.meta.dirname, "..");
const out = path.join(root, "out");
mkdirSync(out, { recursive: true });

function wasmLinker() {
  if (process.env.BLOOD_WASM_LD) {
    return process.env.BLOOD_WASM_LD;
  }
  if (spawnSync("wasm-ld", ["--version"]).status === 0) {
    return "wasm-ld";
  }
  // Rust also distributes LLVM's WebAssembly linker under its target sysroot.
  const result = spawnSync("rustc", ["--print", "target-libdir"], { encoding: "utf8" });
  if (result.status === 0) {
    const linker = path.resolve(
      result.stdout.trim(),
      "../bin/gcc-ld",
      process.platform === "win32" ? "wasm-ld.exe" : "wasm-ld",
    );
    if (existsSync(linker)) {
      return linker;
    }
  }
  throw Error("Install LLVM lld or set BLOOD_WASM_LD to the absolute path of wasm-ld.");
}

const env = { ...process.env, BLOOD_WASM_LD: wasmLinker() };
const options = { cwd: path.join(root, "blood"), stdio: "inherit", env };
const wasm = path.join(out, "clawcut.wasm");
execFileSync(
  "blood",
  ["build", "clawcut", "--emit", "cdylib", "--target", "wasm32-unknown-unknown", "-o", wasm],
  options,
);
// Both the sandboxed renderer and the desktop model need a synchronous module
// at startup, including file:// builds running without a server.
const bytes = readFileSync(wasm);
if (!WebAssembly.validate(bytes)) {
  throw Error("Invalid Blood module");
}
writeFileSync(
  path.join(out, "blood-bytes.js"),
  'export default "' + bytes.toString("base64") + '";\n',
);
writeFileSync(
  path.join(out, "blood-bytes.d.ts"),
  "declare const bytes: string; export default bytes;\n",
);

const suffix = { darwin: "dylib", win32: "dll", linux: "so" }[process.platform];
execFileSync(
  "blood",
  ["build", "clawcut", "--emit", "cdylib", "-o", path.join(out, "clawcut." + suffix)],
  options,
);

for (const worker of ["preview", "transcripts"]) {
  const binary = `clawcut-${worker}${process.platform === "win32" ? ".exe" : ""}`;
  execFileSync(
    "blood",
    [
      "--frozen",
      "build",
      `${worker}.main`,
      "--release",
      "--opt",
      "s",
      "-o",
      path.join(out, binary),
    ],
    options,
  );
}

// Only jobs that never build or run the native editor may omit its resources.
if (process.env.CLAWCUT_SKIP_STUDIO_RESOURCES === "1") {
  process.exit(0);
}

if (process.platform === "darwin") {
  copyFileSync(path.join(root, "desktop/icons/icon.png"), path.join(out, "icon.png"));
}

// Expand the icon atlas once at build time. The helper stays out of the app.
const artwork = path.join(
  out,
  process.platform === "win32" ? "clawcut-artwork.exe" : "clawcut-artwork",
);
execFileSync(
  "blood",
  ["--frozen", "build", "artwork.main", "--release", "--opt", "s", "-o", artwork],
  options,
);
execFileSync(artwork, ["blood/studio/icons.png", "blood/studio/icons.json", out], { cwd: root });

// HTML accepts these 106 legacy references without the usual semicolon.
const legacy = new Set(
  `AElig AMP Aacute Acirc Agrave Aring Atilde Auml COPY Ccedil ETH Eacute Ecirc Egrave Euml GT
   Iacute Icirc Igrave Iuml LT Ntilde Oacute Ocirc Ograve Oslash Otilde Ouml QUOT REG THORN
   Uacute Ucirc Ugrave Uuml Yacute aacute acirc acute aelig agrave amp aring atilde auml brvbar
   ccedil cedil cent copy curren deg divide eacute ecirc egrave eth euml frac12 frac14 frac34
   gt iacute icirc iexcl igrave iquest iuml laquo lt macr micro middot nbsp not ntilde oacute
   ocirc ograve ordf ordm oslash otilde ouml para plusmn pound quot raquo reg sect shy sup1
   sup2 sup3 szlig thorn times uacute ucirc ugrave uml uuml yacute yen yuml`.split(/\s+/),
);
const entities = Object.entries(characterEntities).map(([name, value]) => [name + ";", value]);
for (const name of legacy) {
  if (!Object.hasOwn(characterEntities, name)) {
    throw Error(`Unknown HTML entity: ${name}`);
  }
  entities.push([name, characterEntities[name]]);
}
writeFileSync(path.join(out, "entities.json"), JSON.stringify(entities));
// Only these trusted build inputs can confer built-in status. Project skills
// still require a device-specific digest and explicit sharing.
const items = ["assemble-video", "clean-opening", "extract-audio"].map((name) => {
  const markdown = readFileSync(path.join(root, `desktop/sandbox/skills/${name}/SKILL.md`), "utf8");
  const [, front, body] = markdown.replaceAll("\r\n", "\n").split(/^---\s*$/m);
  const fields = parse(front);
  if (fields.name !== name || !body.trim()) {
    throw Error(`Invalid bundled skill: ${name}`);
  }
  const recipe = fields.metadata?.["clawcut-recipe"];
  return {
    name,
    description: fields.description,
    compatibility: fields.compatibility,
    instructions: body.trim(),
    manualOnly: !!recipe || fields["disable-model-invocation"] === true,
    recipe: recipe && JSON.parse(recipe),
    automatic: false,
    approved: true,
    builtIn: true,
  };
});
writeFileSync(path.join(out, "skills.json"), JSON.stringify({ items }));

// The pinned tldts trie contains ICANN and private suffixes. Blood only
// needs to know whether the whole host is a suffix when granting recursive
// access. Expand the multi-label rules once, including wildcard exceptions.
let offset = 0;
const labels = Array.from(trie.edgeLength, (length) => {
  const start = offset;
  offset += length;
  return trie.labelText.slice(start, offset);
});
const suffixes = new Set();
function collect(node, name, exception) {
  if (trie.nodeFlags[node] && name.includes(".")) {
    suffixes.add((exception ? "!" : "") + name);
  }
  for (let i = trie.edgeStart[node]; i < trie.edgeStart[node + 1]; i++) {
    collect(trie.edgeChild[i], name ? `${labels[i]}.${name}` : labels[i], exception);
  }
}
collect(trie.rulesRoot, "", false);
collect(trie.exceptionsRoot, "", true);
for (const rule of suffixes) {
  const host = rule.replace(/^!/, "").replace(/^\*\./, "test.");
  if (Boolean(getDomain(host, { allowPrivateDomains: true })) !== rule.startsWith("!")) {
    throw Error(`Unexpected suffix: ${rule}`);
  }
}
if (!suffixes.has("co.uk") || !suffixes.has("github.io") || !suffixes.has("!www.ck")) {
  throw Error("Incomplete public suffix data");
}
const table = [...suffixes].join("\n") + "\n";
writeFileSync(path.join(out, "suffixes.txt"), table);
writeFileSync(
  path.join(out, "render.json"),
  JSON.stringify({
    image: mediaImage,
    policy: readFileSync(path.join(root, "desktop/media-sandbox/policy.yaml"), "utf8"),
  }),
);
writeFileSync(
  path.join(out, "web.json"),
  JSON.stringify({
    suffixHash: createHash("sha256").update(table).digest("hex"),
    image: agentImage,
    destinations: publicCidrs(blockedIPv4, publicIPv6),
    restrictions: [
      ...Object.entries(blockedIPv4).map(([label, ranges]) => `${label}: ${ranges.join(", ")}`),
      `Only these IPv6 ranges are public: ${publicIPv6.join(", ")}`,
    ],
    policy: readFileSync(path.join(root, "desktop/sandbox/policy.yaml"), "utf8"),
    request: readFileSync(path.join(root, "desktop/sandbox/web-request.cjs"), "utf8"),
  }),
);
await import("./build-panels.mjs");
