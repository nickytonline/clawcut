// Domain services shared with the OpenClaw host. Only the window owns
// permissions and issues bounded jobs. There is no JSON-RPC listener here.
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { compile, projectSchema } from "../out/model.js";
import { loadSkills } from "./project-skills.mjs";
import { projectNetwork, saveNetwork } from "./project-network.mjs";
import { projectWeb, WebError } from "./web.mjs";
import { createProjectAgent, resolveOpenShell } from "./openclaw.mjs";
import { makeAnimation } from "./animation.mjs";
import { renderComposition } from "./composition.mjs";
import { renderLimitReply } from "./media-sandbox.mjs";
import { startTranscription } from "./transcription.mjs";
import { studioTranscriptStore } from "./studio-transcripts.mjs";
import { whisperEngine } from "./transcript-engine.mjs";
import { findTimelineSpeech } from "./transcript-access.mjs";
import { transcriptQuery, speechTarget } from "./transcript-view.mjs";
import { python } from "./python.mjs";

const root = process.env.CLAWCUT_PROJECT;
const session = process.env.CLAWCUT_SESSION;
const home = process.env.CLAWCUT_STUDIO_HOME;
const local = (name) => path.join(session, name);
const inside = async (name) => {
  const file = path.join(root, name);
  if (!file.startsWith(root + path.sep) || (await fs.promises.realpath(file)) !== file) {
    throw Error("Unsafe path");
  }
  return file;
};

function publish(name, item) {
  const temporary = local(randomUUID());
  fs.writeFileSync(temporary, JSON.stringify(item), { flag: "wx", mode: 0o600 });
  fs.renameSync(temporary, local(name));
}

function media({ root }, job, signal) {
  return new Promise((resolve, reject) => {
    const file = path.resolve(import.meta.dirname, "../backend/media.py");
    const child = execFile(
      python,
      ["-B", file, root],
      { signal, maxBuffer: 16 << 20 },
      (err, out) => {
        if (err) {
          reject(err);
          return;
        }
        try {
          resolve(JSON.parse(out));
        } catch (error) {
          reject(error);
        }
      },
    );
    child.stdin.on("error", reject);
    child.stdin.end(JSON.stringify(job));
  });
}

const store = studioTranscriptStore(home);
const sessionInfo = { root, network: await projectNetwork(root, home) };
const speech = startTranscription(
  {
    store,
    resolve: inside,
    engine: { ...whisperEngine(sessionInfo, media), suspension: undefined },
    access: { local: true, shared: false },
  },
  ({ revision }) => {
    // SYNC supplies the first revision after the actor starts. Only publish public status.
    if (revision) {
      publish("coverage", speech.status());
    }
  },
);

async function changeNetwork(rule) {
  const current = await projectNetwork(root, home);
  if (!current.approved || JSON.stringify(current) !== JSON.stringify(sessionInfo.network)) {
    throw Error("Project permissions changed");
  }
  if (
    current.domains.some(
      (d) =>
        !d.pathPrefix &&
        (d.host === rule.host
          ? d.includeSubdomains || !rule.includeSubdomains
          : d.includeSubdomains && rule.host.endsWith("." + d.host)),
    )
  ) {
    return { status: "already_allowed" };
  }
  const domains = [...current.domains.filter((d) => d.host !== rule.host || d.pathPrefix), rule];
  sessionInfo.network = await saveNetwork(root, home, domains, []);
  await sessionInfo.agent?.close();
  sessionInfo.agent = undefined;
  return { status: "applied" };
}

const page = projectWeb(
  () => sessionInfo,
  () => home,
  media,
);
const operations = new Map([
  ["document", "fetch_webpage"],
  ["discover", "discover_web_assets"],
  ["download", "import_web_asset"],
  ["search", "web_search"],
]);
async function perform(job, signal) {
  const { op, input, revision } = job;
  if (op === "skills") {
    const items = await loadSkills(root, home);
    return { items: items.filter((item) => item.approved && (item.builtIn || item.shared)) };
  }
  if (op === "phrases") {
    return speech.read(transcriptQuery.parse(input), "shared", revision);
  }
  if (op === "locate") {
    return findTimelineSpeech(speech, revision, "shared", speechTarget.parse(input));
  }
  if (op === "grant") {
    return changeNetwork({ host: input.host, includeSubdomains: input.includeSubdomains ?? false });
  }
  if (operations.has(op)) {
    sessionInfo.agent ??= createProjectAgent(
      root,
      undefined,
      sessionInfo.network.approved ? sessionInfo.network.domains : [],
    );
    return page(sessionInfo, { name: operations.get(op), arguments: input }, signal, {
      record() {},
    });
  }
  if (op === "scene" || op === "effect") {
    const project = projectSchema.parse(job.project);
    const cli = await resolveOpenShell(root);
    const limits = { overrides: job.limits };
    let result, clips;
    if (op === "scene") {
      result = await renderComposition(
        cli,
        project,
        randomUUID(),
        input,
        signal,
        undefined,
        media,
        { resolveAsset: (asset) => inside(asset.path), limits },
      );
      clips = result.assets.map((asset) => ({
        name: asset.name,
        bytes: result.files.get(asset.path),
      }));
    } else {
      const clip = compile(project).clips.find((c) => c.id === input.clipId);
      if (!clip?.asset || clip.frames > 300 || !["video", "image"].includes(clip.kind)) {
        throw Error("Invalid source");
      }
      const audio = project.assets.find((a) => a.id === clip.asset)?.audio;
      result = await makeAnimation(
        cli,
        await inside(clip.path),
        project.portrait,
        { script: input.script },
        signal,
        undefined,
        { ...clip, audio },
        limits,
      );
      clips = [{ name: "Clip edit.mp4", bytes: result.bytes }];
    }
    const files = clips.map(({ name, bytes }) => {
      const id = randomUUID();
      fs.writeFileSync(local(id + ".mp4"), bytes, { flag: "wx" });
      return { id, name };
    });
    const preview = randomUUID();
    fs.writeFileSync(local(preview + ".mp4"), result.bytes, { flag: "wx" });
    return { files, preview };
  }
  throw Error("Unknown service");
}

const lines = createInterface({ input: process.stdin });
try {
  for await (const id of lines) {
    if (!z.uuid().safeParse(id).success) {
      continue;
    }
    const file = local("domain-" + id);
    try {
      const job = JSON.parse(fs.readFileSync(file, "utf8"));
      fs.unlinkSync(file);
      if (job.op === "sync") {
        const project = projectSchema.parse(job.project);
        speech.send({ type: "ACCESS", shared: job.shared === true, local: true });
        speech.send({ type: "SYNC", project, revision: job.revision, busy: false });
        continue;
      }
      publish("done-" + id, await perform(job, AbortSignal.timeout(300_000)));
    } catch (error) {
      let info = {
        error: error instanceof WebError ? error.message : "Local service unavailable.",
      };
      try {
        info = renderLimitReply(error);
      } catch {
        // All other errors stay private.
      }
      publish("done-" + id, info);
    }
  }
} finally {
  speech.stop();
  await store.close();
  await sessionInfo.agent?.close();
}
