// Runs only during migration. Launch the native process with a private
// working directory and no executables on PATH. Only the test reads the
// compatibility reference. The server cannot start Electron or a relay.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { text } from "node:stream/consumers";
import { finished } from "node:stream/promises";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { catalog } from "../desktop/editor-mcp.mjs";
import { saveNetwork } from "../desktop/project-network.mjs";
import { projectIdentity } from "../desktop/project-files.mjs";

const app = process.env.CLAWCUT_BLOOD_APP;
const executable = path.resolve(
  app
    ? path.join(app, "Contents/Resources/app/out")
    : path.join(process.env.CLAWCUT_BLOOD_ROOT ?? ".", "out"),
  process.platform === "darwin"
    ? "Clawcut"
    : process.platform === "win32"
      ? "clawcut-native.exe"
      : "clawcut-native",
);
const byName = (a, b) => a.name.localeCompare(b.name);

test("the native editor ships visible settings and prompt icons for both themes", async () => {
  const out = path.dirname(executable);
  const names = JSON.parse(await fs.readFile(path.join(out, "icons.json"), "utf8"));
  const atlas = await fs.readFile(path.join(out, "icons.rgba"));
  const size = 64 * 64 * 4;
  for (const glyph of [
    "Cpu",
    "Globe",
    "BookOpen",
    "FolderLock",
    "Plug",
    "Wrench",
    "ShieldCheck",
    "TextQuote",
    "ScanSearch",
    "MessageSquareText",
    "Clock",
    "ArrowDown",
  ]) {
    for (const name of [glyph, `${glyph}-white`]) {
      const index = names.indexOf(name);
      assert.ok(index >= 0, `Missing icon ${name}`);
      const pixels = atlas.subarray(index * size, (index + 1) * size);
      assert.ok(
        pixels.some((value, i) => i % 4 === 3 && value > 0),
        `Empty icon ${name}`,
      );
    }
  }
});

test("platform title artwork works without a display or interpreter on PATH", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "Blood panels "));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const helper = path.join(
    path.dirname(executable),
    process.platform === "win32" ? "clawcut-panels.exe" : "clawcut-panels",
  );
  const request = path.join(dir, "panel.json");
  for (const [width, height] of [
    [720, 1280],
    [1280, 720],
  ]) {
    const dest = path.join(dir, `Résumé ${width}.png`);
    await fs.writeFile(
      request,
      JSON.stringify({
        op: "card",
        width,
        height,
        path: dest,
        clip: {
          card: 'A long heading with quotes " & symbols',
          subtitle: "Flight analytics",
          cardStyle: {
            family: "System",
            size: 128,
            subtitleSize: 70,
            weight: "Bold",
            italic: true,
            color: "#ffffff",
            subtitleColor: "#00ffff",
            background: "#151824",
          },
        },
      }),
    );
    const run = spawnSync(helper, [request], {
      cwd: dir,
      env: { ...process.env, PATH: "", DISPLAY: "" },
      timeout: 10000,
    });
    assert.equal(run.status, 0, run.error?.message);
    const png = await fs.readFile(dest);
    assert.equal(png.readUInt32BE(16), width);
    assert.equal(png.readUInt32BE(20), height);
    const decoded = spawnSync(
      app ? path.join(app, "Contents/Resources/bin/ffmpeg") : "ffmpeg",
      ["-v", "error", "-i", dest, "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"],
      { maxBuffer: 4 << 20 },
    );
    assert.equal(decoded.status, 0, decoded.error?.message ?? decoded.stderr?.toString());
    const rgb = decoded.stdout;
    assert.deepEqual([...rgb.subarray(0, 3)], [21, 24, 36]);
    assert.ok(
      rgb.includes(Buffer.from([255, 255, 255])) && rgb.includes(Buffer.from([0, 255, 255])),
    );
  }
});

test(
  "native OpenAI API requires an explicit device choice and a key before Gateway discovery",
  { skip: process.platform === "win32" || /\s/.test(process.execPath), timeout: 30000 },
  async (t) => {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "Blood API ")));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const project = path.join(dir, "project");
    await fs.mkdir(project);
    const shell = path.join(dir, "openshell.mjs");
    await fs.writeFile(
      shell,
      `#!${process.execPath}\n` +
        (await fs.readFile(new URL("./studio-agent-fixture.mjs", import.meta.url), "utf8")),
      { mode: 0o700 },
    );
    // Incomplete tool discovery terminates the synthetic Gateway. No question
    // is queued and the fixture cannot issue an upstream provider request.
    await fs.writeFile(path.join(dir, "mode"), "missing");
    const calls = path.join(dir, "calls");
    for (const [saved, key, expected] of [
      ["@chatgpt/gpt-4.1-mini", "fixture", 3],
      ["@openai", "", 8],
      ["@openai", "bad\nheader", 8],
      ["@openai", "fixture", 7],
    ]) {
      await fs.writeFile(path.join(dir, "model-choice"), saved);
      const worker = spawn(executable, ["--agent-host"], {
        cwd: dir,
        env: {
          HOME: dir,
          PATH: path.dirname(process.execPath),
          OPENAI_API_KEY: key,
          CLAWCUT_OPENSHELL: shell,
          CLAWCUT_SESSION: await fs.mkdtemp(path.join(dir, "host-")),
          CLAWCUT_STUDIO_HOME: dir,
          CLAWCUT_PROJECT: project,
          CLAWCUT_AGENT_MODEL: "@openai",
        },
        timeout: 6500,
      });
      const [status] = await once(worker, "close");
      assert.equal(status, expected);
      if (expected === 7) {
        assert.equal(await fs.readFile(calls, "utf8"), "create get exec setup delete ");
      } else {
        await assert.rejects(fs.stat(calls), { code: "ENOENT" });
      }
    }
    assert.deepEqual(await fs.readdir(project), []);
  },
);

test(
  "native subscription requests require a matching device choice, profile and authenticated Gateway",
  { skip: process.platform === "win32" || /\s/.test(process.execPath), timeout: 30000 },
  async (t) => {
    const { run, project, home } = await settingsBroker(t, 30000);
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "Blood subscriptions ")));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const shell = path.join(dir, "openshell.mjs");
    await fs.writeFile(
      shell,
      `#!${process.execPath}\n` +
        (await fs.readFile(new URL("./studio-agent-fixture.mjs", import.meta.url), "utf8")),
      { mode: 0o700 },
    );
    const cli = path.join(dir, "openclaw.mjs");
    await fs.copyFile(new URL("./studio-provider-fixture.mjs", import.meta.url), cli);
    const skillStamp = (await run({ op: "skillSettings" })).stamp;
    const identity = await projectIdentity(project);
    for (const key of ["chatgpt", "copilot"]) {
      const profile = path.join(dir, ".clawcut", key);
      await fs.mkdir(path.join(profile, "state"), { recursive: true, mode: 0o700 });
      const provider = key === "chatgpt" ? "openai" : "github-copilot";
      await fs.writeFile(
        path.join(profile, "openclaw.json"),
        JSON.stringify({
          plugins: { allow: [provider] },
          auth: {
            order: { [provider]: [key === "chatgpt" ? "openai:clawcut" : "github-copilot:github"] },
          },
        }),
      );
      await fs.writeFile(path.join(profile, "clawcut-models.json"), '["gpt-5.6"]');
      const choice = "@" + key + "/gpt-5.6";
      const env = {
        HOME: dir,
        PATH: path.dirname(process.execPath),
        OPENAI_API_KEY: "fixture",
        GITHUB_TOKEN: "fixture",
        CLAWCUT_OPENCLAW_PROVIDER_CLI: cli,
        CLAWCUT_OPENSHELL: shell,
        CLAWCUT_PROJECT: project,
        CLAWCUT_STUDIO_HOME: home,
        CLAWCUT_AGENT_MODEL: choice,
      };
      async function catalog(root) {
        const child = spawn(executable, ["--subscription-models", key], {
          cwd: dir,
          env: { ...env, CLAWCUT_PROJECT: root },
          timeout: 5000,
        });
        let text = "";
        child.stdout.on("data", (chunk) => (text += chunk));
        const [status] = await once(child, "close");
        return status === 0 ? JSON.parse(text) : null;
      }
      assert.deepEqual(await catalog(project), [choice]);
      assert.equal(await catalog(profile), null);
      await fs.writeFile(path.join(profile, "wrong"), "");
      assert.equal(await catalog(project), null);
      await fs.unlink(path.join(profile, "wrong"));
      const record = path.join(profile, "requests");
      for (const mode of ["unselected", "missing", "subscription"]) {
        const session = await fs.mkdtemp(path.join(dir, "host-"));
        await fs.writeFile(path.join(dir, "mode"), mode);
        await fs.writeFile(
          path.join(home, "model-choice"),
          mode === "unselected" ? "local:1" : choice,
        );
        const worker = spawn(executable, ["--agent-host"], {
          cwd: dir,
          env: { ...env, CLAWCUT_SESSION: session },
          stdio: ["pipe", "ignore", "inherit"],
          timeout: mode === "subscription" ? 12000 : 6500,
        });
        const exit = once(worker, "exit");
        try {
          if (mode === "subscription") {
            const question = {
              project: {
                version: 1,
                name: "Private name",
                portrait: false,
                assets: [
                  {
                    id: "traffic",
                    kind: "image",
                    name: "Private label",
                    path: "media/private.png",
                    frames: 120,
                    width: 1280,
                    height: 720,
                    audio: false,
                  },
                ],
                clips: [{ id: "referral", asset: "traffic", frames: 60, fade: false }],
                notes: [],
                markers: [],
              },
              referenceId: "traffic",
              question: "Switch this cut to portrait",
              memory: {
                previousActions: [
                  { turn: 1, outcome: "undone", changes: [{ description: "Switch to portrait" }] },
                ],
                conversation: [{ turn: 2, user: "Which layout?", assistant: "Landscape." }],
                earlierOutcomes: [],
              },
              skillStamp,
              revision: 1,
              frame: 0,
              batch: [],
            };
            let id = 0;
            async function ask(input) {
              id++;
              await fs.writeFile(path.join(session, "ask-" + id), JSON.stringify(input));
              await fs.writeFile(path.join(session, "next"), JSON.stringify({ id, end: 9e18 }));
              await fs.rename(path.join(session, "next"), path.join(session, "ask"));
              const file = path.join(session, "reply-" + id);
              while (
                !(await fs.stat(file).catch(() => null)) &&
                worker.exitCode === null &&
                !worker.signalCode
              )
                await delay(20);
              return JSON.parse(await fs.readFile(file, "utf8"));
            }
            const reply = await ask(question);
            assert.deepEqual(reply.edits, [{ op: "portrait", portrait: true }]);
            const media = {
              revision: 1,
              frame: 0,
              batch: [],
              skillStamp,
              question: "What is in Media?",
              project: {
                ...question.project,
                clips: [],
                assets: [
                  {
                    id: "a",
                    kind: "video",
                    name: "Overview",
                    frames: 120,
                    audio: true,
                    path: "media/private.mp4",
                  },
                ],
              },
            };
            const names = { key: identity.key, remembered: false, names: ["Overview"] };
            assert.equal((await ask(media)).answer, "No labels");
            assert.equal((await ask({ ...media, names })).answer, "Overview");
            assert.equal((await ask(media)).answer, "No labels");
            for (const invalid of [
              { ...names, names: ["Outdated"] },
              { ...names, key: "another folder" },
              { ...names, remembered: true },
            ]) {
              assert.match((await ask({ ...media, names: invalid })).error, /sharing changed/);
            }
            await run({ op: "sharing", project: true });
            const remembered = { ...media, names: { ...names, remembered: true } };
            assert.equal((await ask(remembered)).answer, "Overview");
            await run({ op: "sharing", project: false });
            assert.match((await ask(remembered)).error, /sharing changed/);
            worker.stdin.end();
          }
          const [status] = await exit;
          if (mode === "subscription") {
            assert.equal(status, 0);
            assert.equal(await fs.readFile(record, "utf8"), provider + "\n");
          } else {
            assert.ok(status > 0);
            await assert.rejects(fs.stat(record), { code: "ENOENT" });
          }
        } finally {
          worker.stdin.end();
          await exit;
        }
      }
    }
  },
);

test(
  "native Agent verifies OpenShell before discovery, reuses a Gateway and retires on hangup",
  {
    skip: process.platform === "win32" || /\s/.test(process.execPath),
    timeout: 30000,
  },
  async (t) => {
    const requests = [];
    const tags = { models: [{ name: "fixture:local" }] };
    const server = createServer(async (req, res) => {
      if (req.url === "/api/tags") return res.end(JSON.stringify(tags));
      let data = "";
      for await (const chunk of req) data += chunk;
      requests.push({ path: req.url, body: JSON.parse(data) });
      if (requests.length === 3) return; // Cancellation must interrupt the socket read.
      const content = JSON.stringify({
        answer: "Review",
        edits: [{ op: "portrait", portrait: true }],
      });
      res.end(JSON.stringify({ choices: [{ message: { content } }] }));
    });
    server.listen(11434, "127.0.0.1");
    try {
      await once(server, "listening");
    } catch (e) {
      if (e.code === "EADDRINUSE") return t.skip("Local Ollama already running");
      throw e;
    }
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "Blood Agent ")));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const { project: root, home, run } = await settingsBroker(t, 30000);
    const folder = path.join(root, "skills", "framing");
    await fs.mkdir(folder, { recursive: true });
    const skill = path.join(folder, "SKILL.md");
    const text = "# Framing\nKeep the chart visible.";
    await fs.writeFile(skill, text);
    const read = () => run({ op: "skillSettings" });
    const approved = await run({
      op: "skillSettings",
      stamp: (await read()).stamp,
      action: "approve",
      name: "framing",
    });
    assert.equal(approved.items[0].approved, true);
    const cli = path.join(dir, "openshell.mjs");
    await fs.writeFile(
      cli,
      `#!${process.execPath}\n` +
        (await fs.readFile(new URL("./studio-agent-fixture.mjs", import.meta.url), "utf8")),
      { mode: 0o700 },
    );
    for (const mode of ["open", "probe", "missing", "ok"]) {
      await fs.writeFile(path.join(dir, "mode"), mode);
      await fs.writeFile(path.join(dir, "calls"), "");
      const worker = spawn(executable, ["--agent-host"], {
        cwd: dir,
        stdio: ["pipe", "ignore", "inherit"],
        timeout: 6500,
        env: {
          HOME: dir,
          PATH: "",
          CLAWCUT_OPENSHELL: cli,
          CLAWCUT_SESSION: dir,
          CLAWCUT_PROJECT: root,
          CLAWCUT_STUDIO_HOME: home,
          CLAWCUT_AGENT_MODEL: "fixture:local",
        },
      });
      const exit = once(worker, "exit");
      try {
        if (mode === "ok") {
          for (const id of [1, 2, 3]) {
            const project = {
              version: 1,
              name: "Private name",
              portrait: false,
              assets: [],
              clips: [],
              notes: [],
              markers: [],
            };
            const question =
              id === 3 ? "What if I switch to portrait?" : "/framing Switch to portrait";
            const skillStamp = id === 3 ? (await read()).stamp : approved.stamp;
            await fs.writeFile(
              path.join(dir, `ask-${id}`),
              JSON.stringify({ project, question, skillStamp, revision: 1, batch: [], frame: 0 }),
            );
            await fs.writeFile(path.join(dir, "next"), `{"id":${id},"end":9000000000000000000}`);
            await fs.rename(path.join(dir, "next"), path.join(dir, "ask"));
            if (id === 3) break;
            const file = path.join(dir, `reply-${id}`);
            while (
              !(await fs.stat(file).catch(() => null)) &&
              worker.exitCode === null &&
              !worker.signalCode
            )
              await delay(20);
            const result = JSON.parse(await fs.readFile(file));
            if (id === 2) {
              assert.match(result.error, /Skills changed/);
              assert.equal(requests.length, 1);
              continue;
            }
            assert.deepEqual(result.edits, [{ op: "portrait", portrait: true }]);
            assert.doesNotMatch(JSON.stringify(result), /untrusted/);
            const context = JSON.parse(requests[0].body.messages[1].content);
            assert.equal(context.skill, text);
            assert.equal(context.question, "Switch to portrait");
            await fs.appendFile(skill, "Changed instructions");
          }
          while (requests.length < 3 && worker.exitCode === null && !worker.signalCode)
            await delay(20);
          worker.stdin.end();
        }
        const [status] = await exit;
        const calls = await fs.readFile(path.join(dir, "calls"), "utf8");
        assert.equal(
          calls,
          mode === "open"
            ? "create get delete "
            : mode === "probe"
              ? "create get exec delete "
              : "create get exec setup delete ",
        );
        if (mode !== "ok") {
          assert.ok(status > 0);
          assert.equal(requests.length, 0);
        } else {
          assert.equal(requests.length, 3);
          assert.doesNotMatch(
            JSON.stringify(requests.slice(1)),
            /Keep the chart|Changed instructions/,
          );
          assert.equal(requests[0].path, "/v1/chat/completions");
          assert.doesNotMatch(JSON.stringify(requests), /Private name|untrusted guest text/);
          assert.equal((await fs.readdir(dir)).includes("reply-3"), false);
        }
      } finally {
        worker.stdin.end();
      }
    }
  },
);

test("native media worker validates project scope and exits when the owner closes stdin", async (t) => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "Blood worker ")));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const session = path.join(dir, "session");
  const project = path.join(dir, "project");
  const library = path.join(dir, "library");
  await Promise.all([session, library, project].map((p) => fs.mkdir(p, { mode: 0o700 })));
  const open = { project, library, create: true };
  const run = (input) =>
    spawnSync(executable, ["--media-worker"], {
      cwd: dir,
      timeout: 5000,
      env: { HOME: dir, PATH: "", CLAWCUT_PYTHON: path.join(dir, "absent") },
      encoding: "utf8",
      input: `${JSON.stringify(input)}\n`,
    });
  assert.equal(run({}).status, 2);
  const first = run({ session, open });
  assert.equal(first.status, 0, first.error?.message ?? first.stderr);
  const manifest = path.join(project, "project.json");
  assert.deepEqual(JSON.parse(first.stdout), { manifest, library });
  const doc = JSON.parse(await fs.readFile(manifest));
  const signed = `\uFEFF${JSON.stringify(doc)}`;
  await fs.writeFile(manifest, signed);
  open.create = false;
  assert.equal(run({ session, open }).status, 0);
  assert.equal(await fs.readFile(path.join(session, "baseline"), "utf8"), signed);
  doc.assets.push({ id: "escape", path: "../outside.wav", kind: "audio", audio: true, frames: 30 });
  await fs.writeFile(path.join(dir, "outside.wav"), "outside");
  await fs.writeFile(manifest, JSON.stringify(doc));
  assert.equal(run({ session, open }).status, 1);
  if (process.platform !== "win32") {
    await fs.mkdir(path.join(project, "media"));
    doc.assets[0].path = "media/escape.wav";
    await fs.symlink(path.join(dir, "outside.wav"), path.join(project, doc.assets[0].path));
    await fs.writeFile(manifest, JSON.stringify(doc));
    assert.equal(run({ session, open }).status, 1);
  }
});

test(
  "native speech reuses stable hashes and rejects replaced recordings",
  {
    skip: process.platform === "win32",
  },
  async (t) => {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "Blood speech ")));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const file = path.join(dir, "recording");
    const bytes = Buffer.alloc(16 * 1024 * 1024);
    await fs.writeFile(file, bytes);
    const stat = () => fs.stat(file, { bigint: true });
    const stamp = (s) => [s.dev, 0, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(":");
    const lookup = async (s, status = 0) => {
      const task = { path: file, stamp: stamp(s), frames: 3600, at: 0, key: "" };
      await fs.writeFile(path.join(dir, "task"), JSON.stringify(task));
      const run = spawnSync(executable, ["--speech-task", dir], {
        cwd: dir,
        env: { HOME: dir, PATH: "", CLAWCUT_STUDIO_HOME: dir },
        timeout: 10000,
      });
      assert.equal(run.status, status, run.error?.message ?? run.stderr.toString());
      const result = path.join(dir, "result");
      if (status) return assert.rejects(fs.access(result), { code: "ENOENT" });
      const key = `whisper-base-a0-v1:3600:3600:${createHash("sha256").update(bytes).digest("hex")}`;
      assert.deepEqual(JSON.parse(await fs.readFile(result)), { key, chunks: [] });
      await fs.unlink(result);
    };
    const original = await stat();
    if (original.ctimeNs % 100n !== 0n && original.dev && original.ino) {
      // Wait only until the real file crosses the two-second reuse threshold.
      await delay(Math.max(0, Number(original.ctimeNs / 1000000n) + 2001 - Date.now()));
      await lookup(original);
      const fingerprint = stamp(original).replace(":0:", ":");
      const row = () => {
        const db = new DatabaseSync(path.join(dir, "clawcut.sqlite"), { readOnly: true });
        try {
          return db.prepare("SELECT rowid FROM recordings WHERE fingerprint=?").get(fingerprint)
            .rowid;
        } finally {
          db.close();
        }
      };
      const first = row();
      await lookup(original);
      // A second Remember would replace the row, changing its rowid.
      assert.equal(row(), first);
    } else {
      await lookup(original);
    }
    bytes[0] = 1;
    await fs.writeFile(file + ".new", bytes);
    await fs.rename(file + ".new", file);
    await lookup(original, 2);
    await lookup(await stat());
  },
);

test("native web extraction is offline, bounded and independent of the current directory", async () => {
  // The boundary cases exceed the pipe buffer. Drain both outputs while
  // Node writes the request and closes stdin.
  const run = async (data, expected) => {
    const child = spawn(executable, ["--web-document"], {
      cwd: os.tmpdir(),
      env: { PATH: "" },
      timeout: 5000,
    });
    const streams = Promise.all([
      once(child, "close"),
      text(child.stdout),
      text(child.stderr),
      finished(child.stdin),
    ]);
    child.stdin.end(JSON.stringify({ op: "web-document", plain: false, data }));
    const [[status, signal], stdout, stderr] = await streams;
    assert.equal(signal, null, `Web extraction stopped by ${signal}: ${stderr}`);
    assert.equal(status, expected, stderr);
    return stdout;
  };
  const html =
    '<title>Q&amp;A</title><script>secret</script><a class="result__a" href="/video">Watch &copy;</a>';
  const parsed = await run(Buffer.from(html).toString("base64"), 0);
  assert.deepEqual(JSON.parse(parsed), {
    title: "Q&A",
    text: "Watch ©",
    base: "",
    assets: [],
    links: [{ href: "/video", label: "Watch ©", result: true }],
  });
  await run("invalid!", 2);
  const page = Buffer.alloc(1048577, 32);
  page.write(html);
  // Both payloads have the same base64 length. Only the decoded size differs.
  const limit = await run(page.subarray(0, 1048576).toString("base64"), 0);
  assert.deepEqual(JSON.parse(limit), JSON.parse(parsed));
  await run(page.toString("base64"), 2);
});

async function settingsBroker(t, timeout = 15000, source, media = false) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "Blood policy ")));
  const [session, project, library, localHome] = ["session", "project", "library", "user"].map(
    (p) => path.join(dir, p),
  );
  await Promise.all(
    [session, project, library, localHome].map((p) => fs.mkdir(p, { mode: 0o700 })),
  );
  const home = source?.home ?? localHome;
  if (source) await fs.cp(source.project, project, { recursive: true });
  const child = spawn(executable, ["--media-worker"], {
    cwd: media ? path.dirname(path.dirname(executable)) : dir,
    env: {
      ...process.env,
      HOME: dir,
      PATH: media ? (app ? path.join(app, "Contents/Resources/bin") : process.env.PATH) : "",
      CLAWCUT_STUDIO_HOME: home,
      CLAWCUT_VIDEO_ENCODER: "software",
    },
    stdio: ["pipe", "pipe", "inherit"],
    timeout,
  });
  const exit = once(child, "exit");
  t.after(async () => {
    child.stdin.end();
    await exit;
    await fs.rm(dir, { recursive: true, force: true });
  });
  child.stdin.write(
    JSON.stringify({ session, open: { project, library, create: !source } }) + "\n",
  );
  await Promise.race([once(child.stdout, "data"), exit.then(() => assert.fail("Worker exited"))]);
  async function run(job, onStart) {
    const id = randomUUID();
    const temp = path.join(session, "new");
    await fs.writeFile(temp, JSON.stringify(job));
    await fs.rename(temp, path.join(session, `work-${id}`));
    await onStart?.(id);
    const file = path.join(session, `done-${id}`);
    while (child.exitCode === null && child.signalCode === null) {
      try {
        return JSON.parse(await fs.readFile(file));
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        await delay(15);
      }
    }
    assert.fail("No settings response");
  }
  return { run, project, home, session };
}

test("local clip inspection samples the edited range without leaking text or touching the project", async (t) => {
  const source = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "Blood picture ")));
  t.after(() => fs.rm(source, { recursive: true, force: true }));
  await fs.mkdir(path.join(source, "media"));
  const asset = {
    id: "source",
    name: "Private title",
    path: "media/source.mov",
    kind: "video",
    frames: 30,
    audio: false,
  };
  const clip = { id: "shot", asset: asset.id, offset: 15, frames: 15, fade: false };
  const doc = JSON.stringify({
    version: 1,
    name: "Trial",
    assets: [asset],
    clips: [clip],
    portrait: false,
    notes: [],
    markers: [],
  });
  await fs.writeFile(path.join(source, "project.json"), doc);
  const make = spawnSync(
    app ? path.join(app, "Contents/Resources/bin/ffmpeg") : "ffmpeg",
    [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=black:s=320x180:r=30:d=1",
      "-vf",
      "drawbox=x=220:y=100:w=100:h=80:color=white:t=fill:enable='gte(n,22)'",
      "-c:v",
      "mpeg4",
      path.join(source, asset.path),
    ],
    { timeout: 10000 },
  );
  assert.equal(make.status, 0, make.error?.message ?? make.stderr.toString());
  const { project, session } = await settingsBroker(t, 30000, { project: source }, true);
  async function inspect(id, target, question = "Inspect this clip.") {
    const request = {
      id,
      question,
      frame: 0,
      selected: clip.id,
      sources: [
        { id: asset.id, name: asset.name, kind: asset.kind, frames: asset.frames, audio: false },
      ],
      cut: { clips: [target], portrait: false, notes: [], markers: [] },
    };
    await fs.writeFile(path.join(session, "inspect-" + id), JSON.stringify(request));
    await fs.writeFile(path.join(session, "new"), String(id));
    await fs.rename(path.join(session, "new"), path.join(session, "inspection"));
    const end = Date.now() + 12000;
    while (Date.now() < end) {
      const reply = await fs.readFile(path.join(session, "reply-" + id), "utf8").catch((e) => {
        if (e.code !== "ENOENT") throw e;
      });
      if (reply) return JSON.parse(reply);
      await delay(20);
    }
    assert.fail("Missing local inspection reply");
  }
  const result = await inspect(1, clip);
  assert.deepEqual(Object.keys(result).sort(), ["boxes", "count", "motion", "ocr"]);
  assert.equal(result.count, 6);
  assert.ok(result.motion[5] > 100);
  assert.ok(result.motion.slice(0, 5).every((n) => n < 4));
  assert.deepEqual(result.boxes, []);
  assert.deepEqual(
    await inspect(2, { ...clip, offset: 0 }, "Scan this clip for text.").then((r) => r.motion),
    [0, 0, 0, 0, 0, 0],
  );
  assert.deepEqual(await inspect(3, { ...clip, asset: "other" }), {});
  assert.deepEqual(await inspect(4, { ...clip, frames: 301 }), {});
  assert.equal(await fs.readFile(path.join(project, "project.json"), "utf8"), doc);
});

test("multi-pass export keeps the exact frame at the join and closes the picture pipe", async (t) => {
  const source = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "Blood join ")));
  t.after(() => fs.rm(source, { recursive: true, force: true }));
  await fs.mkdir(path.join(source, "media"));
  const ffmpeg = app ? path.join(app, "Contents/Resources/bin/ffmpeg") : "ffmpeg";
  const input = path.join(source, "media", "two.mov");
  const make = spawnSync(
    ffmpeg,
    [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=black:s=1920x1080:r=30",
      "-vf",
      "drawbox=color=white:t=fill:enable='eq(n,1)'",
      "-frames:v",
      "2",
      "-c:v",
      "mpeg4",
      input,
    ],
    { timeout: 10000 },
  );
  assert.equal(make.status, 0, make.error?.message ?? make.stderr.toString());
  // Each pass takes up to 25 pictures. Only the second pass contains white.
  const asset = { id: "two", name: "Two", kind: "video", frames: 2, audio: false };
  const clips = Array.from({ length: 26 }, (_, i) => ({
    id: `c${i}`,
    asset: asset.id,
    offset: i === 25 ? 1 : 0,
    frames: 1,
    fade: false,
  }));
  const cut = { clips, portrait: false, notes: [], markers: [] };
  const doc = JSON.stringify({
    version: 1,
    name: "Join",
    assets: [{ ...asset, path: "media/two.mov" }],
    ...cut,
  });
  await fs.writeFile(path.join(source, "project.json"), doc);
  const { project, run } = await settingsBroker(t, 45000, { project: source }, true);
  const destination = path.join(path.dirname(project), "join.mp4");
  const result = await run({
    op: "export",
    rev: 1,
    frame: 0,
    assets: [asset],
    cut,
    plan: { fps: 30, duration: 26, clips: [] },
    options: { resolution: "1080p", fps: 30, formats: [], source: "markers", path: destination },
  });
  assert.equal(result.status, "exported");
  const decoded = spawnSync(
    ffmpeg,
    ["-v", "error", "-i", destination, "-vf", "scale=1:1,format=gray", "-f", "rawvideo", "-"],
    { timeout: 10000 },
  );
  assert.equal(decoded.status, 0, decoded.error?.message ?? decoded.stderr.toString());
  assert.equal(decoded.stdout.length, clips.length);
  assert.ok(decoded.stdout.subarray(0, 25).every((y) => y < 32));
  assert.ok(decoded.stdout[25] > 220);
  assert.deepEqual(await fs.readdir(path.join(project, "exports")), ["v001"]);
  assert.equal(await fs.readFile(path.join(project, "project.json"), "utf8"), doc);
});

test("stopping an active encode cleans the stage before acknowledgement and permits retry", async (t) => {
  const { project, session, run } = await settingsBroker(t, 30000, undefined, true);
  const exports = path.join(project, "exports");
  const destination = path.join(path.dirname(project), "movie.mp4");
  const render = (frames, onStart) =>
    run(
      {
        op: "export",
        rev: 1,
        frame: 0,
        assets: [],
        cut: {
          clips: [{ id: "intro", card: "Intro", frames, fade: false }],
          portrait: false,
          notes: [],
          markers: [],
        },
        plan: { fps: 30, duration: frames, clips: [] },
        options: {
          resolution: "1080p",
          fps: 30,
          formats: [],
          source: "markers",
          path: destination,
        },
      },
      onStart,
    );
  const cancelled = await render(3600, async (id) => {
    // Wait for a real open output, not a timing assumption about FFmpeg startup.
    const end = Date.now() + 15000;
    while (Date.now() < end) {
      const files = await fs.readdir(exports).catch(() => []);
      const stage = files.find((file) => file.startsWith(".render-"));
      if (
        stage &&
        (await fs.stat(path.join(exports, stage, "version", "video.mp4")).catch(() => null))
      ) {
        await fs.writeFile(path.join(session, "stop-" + id), "");
        return;
      }
      const done = await fs.readFile(path.join(session, "done-" + id), "utf8").catch(() => null);
      assert.equal(done, null, "export ended before encoding");
      await delay(15);
    }
    assert.fail("No active encoder output");
  });
  assert.deepEqual(cancelled, { status: "cancelled" });
  assert.deepEqual(await fs.readdir(exports), []);
  await assert.rejects(fs.stat(destination), { code: "ENOENT" });
  const retry = await render(12);
  assert.equal(retry.status, "exported");
  assert.equal(retry.version, "v001");
  assert.ok((await fs.stat(destination)).size > 0);
  assert.deepEqual(await fs.readdir(exports), ["v001"]);
});

test("Media name grants stay on this device and never follow copied or replaced projects", async (t) => {
  const first = await settingsBroker(t);
  const { project, home, run } = first;
  const { key } = await projectIdentity(project);
  assert.deepEqual(await run({ op: "sharing" }), { key, direct: true, project: false });
  assert.ok((await run({ op: "sharing", project: "yes" })).error);
  assert.ok((await run({ op: "sharing", project: true, direct: false })).error);
  assert.equal((await run({ op: "sharing", direct: false })).direct, false);
  assert.deepEqual(await run({ op: "sharing", project: true }), {
    key,
    direct: false,
    project: true,
  });
  const file = path.join(home, "media-name-sharing", key + ".json");
  assert.equal(JSON.parse(await fs.readFile(file, "utf8")), true);
  const copy = await settingsBroker(t, 15000, first);
  const copied = await copy.run({ op: "sharing" });
  assert.notEqual(copied.key, key);
  assert.equal(copied.project, false);
  assert.equal(copied.direct, false);
  await fs.writeFile(file, "null");
  assert.ok((await run({ op: "sharing" })).error);
  await fs.writeFile(file, "false\n");
  assert.equal((await run({ op: "sharing" })).project, false);
  const cache = path.join(project, ".clawcut");
  await fs.rename(cache, cache + "-old");
  await fs.mkdir(cache);
  assert.ok((await run({ op: "sharing", project: true })).error);
  assert.equal(JSON.parse(await fs.readFile(file, "utf8")), false);
});

test("Agent Skills binds approval and sharing to reviewed content and the original project", async (t) => {
  const { run, project, home } = await settingsBroker(t);
  const folder = path.join(project, "skills", "pacing");
  await fs.mkdir(folder, { recursive: true });
  const file = path.join(folder, "SKILL.md");
  await fs.writeFile(file, "# Pacing\nFind pauses.");
  const read = () => run({ op: "skillSettings" });
  const change = ({ stamp }, action, name = "pacing") =>
    run({ op: "skillSettings", action, name, stamp });
  const shared = async () =>
    (await run({ op: "skills" })).items.some((item) => item.name === "pacing");
  const first = await read();
  assert.equal(first.items[0].approved, false);
  assert.equal(await shared(), false);
  assert.ok((await change(first, "shared")).error);
  assert.ok((await change(first, "remove", "assemble-video")).error);
  assert.ok((await change(first, "automatic", "clean-opening")).error);
  assert.ok(
    (await run({ op: "skillSettings", action: "add", name: "", stamp: first.stamp, path: file }))
      .error,
  );
  await fs.appendFile(file, " Check titles.");
  assert.ok((await change(first, "approve")).error);
  const approved = await change(await read(), "approve");
  assert.equal(approved.items[0].approved, true);
  assert.equal(await shared(), false);
  const automatic = await change(approved, "automatic");
  assert.equal(automatic.items[0].automatic, true);
  assert.ok((await change(approved, "shared")).error);
  const enabled = await change(automatic, "shared");
  assert.equal(await shared(), true);
  const { key } = await projectIdentity(project);
  const grants = JSON.parse(
    await fs.readFile(path.join(home, "project-skills", key + ".json"), "utf8"),
  );
  assert.deepEqual(grants[0], {
    name: "pacing",
    automatic: true,
    shared: true,
    digest: createHash("sha256")
      .update(JSON.stringify(["pacing", "Pacing", "# Pacing\nFind pauses. Check titles.", false]))
      .digest("hex"),
  });
  const disabled = await change(enabled, "shared");
  assert.equal(await shared(), false);
  await fs.rename(path.join(project, ".clawcut"), path.join(project, "old"));
  await fs.mkdir(path.join(project, ".clawcut"));
  assert.ok((await change(disabled, "shared")).error);
  assert.equal((await read()).items[0].approved, false);
});

test("Agent saves only reviewed manual Markdown and keeps MCP sharing separate", async (t) => {
  const { run, project, home } = await settingsBroker(t);
  const read = () => run({ op: "skillSettings" });
  const name = "short-stinger";
  const draft = {
    name,
    description: 'Review a short intro: "Keep it brief".',
    instructions: "1. Choose a still.\n2. Ask for timing.\n3. Preview before adding it.",
  };
  const save = ({ stamp }, changes = {}) =>
    run({ op: "skillSettings", action: "saveDraft", name, stamp, draft, ...changes });
  const first = await read();
  for (const changes of [
    { name: "other" },
    { name: "../other" },
    { stamp: "stale" },
    { path: project },
    { draft: { ...draft, recipe: {} } },
    { draft: { ...draft, instructions: "```python\nprint(1)\n```" } },
    { draft: { ...draft, description: "x".repeat(513) } },
    { draft: { ...draft, instructions: "x".repeat(6001) } },
    { name: "clean-opening", draft: { ...draft, name: "clean-opening" } },
  ]) {
    assert.ok((await save(first, changes)).error);
  }
  assert.equal((await read()).stamp, first.stamp);
  const saved = await save(first);
  const item = saved.items.find((row) => row.name === name);
  assert.deepEqual(item, {
    ...draft,
    approved: true,
    automatic: false,
    manualOnly: true,
    shared: false,
  });
  const folder = path.join(project, "skills", name);
  const file = path.join(folder, "SKILL.md");
  assert.deepEqual(await fs.readdir(folder), ["SKILL.md"]);
  const bytes = await fs.readFile(file, "utf8");
  assert.ok(bytes.includes("disable-model-invocation: true\n---\n" + draft.instructions));
  assert.ok((await save(first)).error);
  assert.ok((await save(saved, { draft: { ...draft, instructions: "Other" } })).error);
  assert.equal(await fs.readFile(file, "utf8"), bytes);
  const change = (action) => run({ op: "skillSettings", action, name, stamp: saved.stamp });
  assert.ok((await change("automatic")).error);
  const shared = async () => (await run({ op: "skills" })).items.some((row) => row.name === name);
  assert.equal(await shared(), false);
  const copy = await settingsBroker(t, 15000, { project, home });
  const copied = await copy.run({ op: "skillSettings" });
  assert.equal(copied.items.find((row) => row.name === name).approved, false);
  await change("shared");
  assert.equal(await shared(), true);
  await fs.appendFile(file, "Changed instructions");
  assert.equal(await shared(), false);
  assert.equal((await read()).items.find((row) => row.name === name).approved, false);
});

test("Agent Network reviews the exact project and device files before granting access", async (t) => {
  const { run, project, home } = await settingsBroker(t);
  const read = () => run({ op: "network" });
  const save = ({ stamp }, allowedDomains) =>
    run({ op: "network", stamp, policy: { allowedDomains } });
  const grant = () => run({ op: "grant", input: { host: "cdn.example.org" } });
  const settings = path.join(project, ".clawcut/network.json");
  const rules = [{ host: "example.org", includeSubdomains: true, pathPrefix: "/shots" }];
  const initial = await read();
  assert.equal(initial.approved, true);
  assert.deepEqual(initial.rules, []);
  for (const rule of [
    { host: "github.io", includeSubdomains: true },
    { ...rules[0], pathPrefix: "/shots/**" },
    { ...rules[0], host: "127.0.0.1" },
    { ...rules[0], extra: true },
  ]) {
    assert.ok((await save(initial, [rule])).error);
  }
  await assert.rejects(fs.stat(settings), { code: "ENOENT" });
  // Simulate a list copied with a shared project. Neither a stale Save nor a
  // direct MCP grant may approve it, even after opening the Network tab.
  const shared = JSON.stringify({ allowedDomains: rules });
  await fs.writeFile(settings, shared);
  assert.ok((await save(initial, [])).error);
  const review = await read();
  assert.equal(review.approved, false);
  assert.deepEqual(review.rules, rules);
  assert.ok((await grant()).error);
  assert.equal(await fs.readFile(settings, "utf8"), shared);
  const saved = await save(review, rules);
  assert.equal(saved.approved, true);
  assert.deepEqual(await read(), saved);
  const { key } = await projectIdentity(project);
  const approval = path.join(home, "project-permissions", key + ".json");
  assert.deepEqual(await fs.readFile(settings), await fs.readFile(approval));
  await fs.unlink(approval);
  assert.ok((await save(saved, rules)).error);
  assert.ok((await grant()).error);
  const cleared = await save(await read(), []);
  assert.deepEqual(cleared.rules, []);
  assert.equal(cleared.approved, true);
  assert.deepEqual(JSON.parse(await fs.readFile(approval)), { allowedDomains: [] });
  assert.equal((await grant()).status, "applied");
  assert.deepEqual((await read()).rules, [{ host: "cdn.example.org", includeSubdomains: false }]);
});

test("Agent web project approvals bind the current files, host and prefix", async (t) => {
  const { run } = await settingsBroker(t);
  const read = () => run({ op: "network" });
  const { stamp } = await read();
  const rule = { host: "example.org", includeSubdomains: false, pathPrefix: "/shots" };
  const grant = (rule) =>
    run({ op: "agent-grant", stamp, url: "https://example.org/shots/index", rule });
  assert.ok((await grant({ ...rule, includeSubdomains: true })).error);
  assert.ok((await grant({ ...rule, host: "cdn.example.org" })).error);
  assert.ok((await grant({ ...rule, pathPrefix: "/other" })).error);
  assert.deepEqual((await read()).rules, []);
  assert.equal((await grant(rule)).status, "applied");
  assert.ok((await grant({ ...rule, pathPrefix: undefined })).error);
  assert.deepEqual((await read()).rules, [rule]);
});

test("private sites are bound to the original project and stored only on this device", async (t) => {
  const first = await settingsBroker(t);
  const { run, project, home } = first;
  const read = () => run({ op: "network" });
  const { sites } = await read();
  assert.deepEqual(sites.pins, []);
  const pin = { origin: "http://studio.lan:3000", address: "192.168.1.50" };
  const url = pin.origin + "/demo";
  const save = (target) => run({ op: "agent-site", stamp: sites.stamp, pin: target, url });
  assert.ok((await save({ ...pin, origin: pin.origin + "1" })).error);
  assert.ok((await save({ ...pin, address: "127.0.0.1" })).error);
  assert.equal((await save(pin)).status, "applied");
  assert.ok((await save(pin)).error);
  const saved = await read();
  assert.deepEqual(saved.sites.pins, [pin]);
  assert.deepEqual(saved.rules, []);
  const { key } = await projectIdentity(project);
  const file = path.join(home, "project-permissions", key + ".sites.json");
  assert.deepEqual(JSON.parse(await fs.readFile(file)), [pin]);
  await assert.rejects(fs.stat(path.join(project, ".clawcut", "network.json")), { code: "ENOENT" });
  const copy = await settingsBroker(t, 15000, first);
  assert.deepEqual((await copy.run({ op: "network" })).sites.pins, []);
  const revoke = (siteStamp) => run({ op: "network", stamp: saved.stamp, siteStamp, revoke: pin });
  assert.ok((await revoke(sites.stamp)).error);
  assert.deepEqual((await revoke(saved.sites.stamp)).sites.pins, []);
  assert.deepEqual(JSON.parse(await fs.readFile(file)), []);
  await fs.writeFile(file, JSON.stringify([pin, { ...pin, address: "127.0.0.1" }]));
  const damaged = await read();
  assert.deepEqual(damaged.sites.pins, []);
  assert.ok((await save(pin)).error);
  const repair = await run({ op: "agent-site", stamp: damaged.sites.stamp, pin, url });
  assert.deepEqual(repair, { status: "applied", pin });
  const latest = await read();
  const change = {
    op: "network",
    stamp: latest.stamp,
    siteStamp: latest.sites.stamp,
    approve: { ...pin, address: "192.168.1.51" },
  };
  assert.deepEqual((await run(change)).sites.pins, [change.approve]);
  assert.ok((await run(change)).error);
  assert.deepEqual((await read()).rules, []);
  await fs.writeFile(file, "x".repeat(32769));
  const unavailable = await read();
  assert.deepEqual(unavailable.sites, { stamp: "", pins: [] });
  assert.ok((await run({ ...change, siteStamp: "" })).error);
  assert.equal((await fs.stat(file)).size, 32769);
  await fs.writeFile(file, "");
  const empty = await read();
  assert.match(empty.sites.stamp, /^[0-9a-f]{64}$/);
  assert.deepEqual((await run({ ...change, siteStamp: empty.sites.stamp })).sites.pins, [
    change.approve,
  ]);
});

test(
  "native web jobs verify isolation, recheck redirects and discard revoked results",
  {
    skip: process.platform === "win32" || /\s/.test(process.execPath),
    timeout: 30000,
  },
  async (t) => {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "Blood web ")));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const root = path.join(dir, "project");
    const home = path.join(dir, "user");
    const cli = path.join(dir, "openshell.mjs");
    const calls = path.join(dir, "calls");
    await fs.mkdir(path.join(root, ".clawcut"), { recursive: true });
    await saveNetwork(root, home, [
      { host: "example.org", includeSubdomains: true, pathPrefix: "/shots" },
    ]);
    const { key } = await projectIdentity(root);
    const settings = await fs.readFile(path.join(root, ".clawcut/network.json"), "utf8");
    const approval = path.join(home, "project-permissions", `${key}.json`);
    const files = { key, settings, approval: await fs.readFile(approval, "utf8") };
    // A CLI protocol fixture. Never execute guest code or make a network request.
    await fs.writeFile(
      cli,
      `#!${process.execPath}\n` +
        (await fs.readFile(new URL("./studio-shell-fixture.mjs", import.meta.url), "utf8")),
      { mode: 0o700 },
    );
    await fs.writeFile(
      path.join(dir, "docker"),
      `#!${process.execPath}
const fs = require("node:fs");
const { scenario } = JSON.parse(fs.readFileSync("scenario"));
const args = process.argv.slice(2);
if (args.join(" ") === "network ls --filter driver=bridge --quiet") {
  console.log("abcdef012345");
} else if (args.join(" ") === "network inspect --format {{json .IPAM.Config}} abcdef012345") {
  console.log(JSON.stringify([{ Gateway: scenario === "site-gateway" ? "192.168.171.41" : "172.17.0.1" }]));
} else process.exit(1);
`,
      { mode: 0o700 },
    );
    async function run(
      scenario,
      url = "https://cdn.example.org/shots/index",
      agent,
      op = "document",
    ) {
      await fs.writeFile(calls, "");
      await fs.writeFile(path.join(dir, "scenario"), JSON.stringify({ scenario, approval }));
      await fs.writeFile(
        path.join(dir, "task"),
        JSON.stringify({ root, files, op, input: { url }, agent }),
      );
      const child = spawn(executable, ["--web-task", dir], {
        cwd: dir,
        env: { HOME: dir, PATH: dir, CLAWCUT_STUDIO_HOME: home, CLAWCUT_OPENSHELL: cli },
        timeout: 8000,
        stdio: ["pipe", "ignore", "inherit"],
      });
      const [status] = await once(child, "exit");
      assert.equal(status, 0);
      const result = JSON.parse(await fs.readFile(path.join(dir, "result")));
      await fs.unlink(path.join(dir, "result"));
      assert.equal((await fs.readdir(dir)).includes("policy.yaml"), false);
      return { result, calls: await fs.readFile(calls, "utf8") };
    }
    const blocked = await run("ok", "https://example.org/shots2");
    assert.match(blocked.result.error, /access is off/);
    assert.equal(blocked.calls, "");
    for (const failure of ["widened", "unverified"]) {
      const { result, calls } = await run(failure);
      assert.match(result.error, /policy|isolation/);
      assert.equal(
        calls,
        failure === "widened" ? "create verify delete " : "create verify probe delete ",
      );
    }
    const ok = await run("ok");
    assert.equal(ok.calls, "create verify probe get get delete ");
    assert.equal(ok.result.untrusted, true);
    assert.equal(ok.result.text, "Demo");
    assert.equal(ok.result.links[0].allowed, false);
    const redirect = await run("redirect");
    assert.match(redirect.result.error, /access is off/);
    assert.equal(redirect.calls, "create verify probe get delete ");
    const address = "https://example.org/preview?clip=2";
    const grantOnce = { url: address, approved: true };
    const pending = await run("agent", address, { ...grantOnce, approved: false });
    assert.equal(pending.calls, "");
    assert.equal(pending.result.approval, address);
    assert.match(pending.result.stamp, /^[a-f0-9]{64}$/);
    const mismatch = await run("agent", address + "0", grantOnce);
    assert.ok(mismatch.result.error);
    assert.equal(mismatch.calls, "");
    const permitted = await run("agent", address, grantOnce);
    assert.equal(permitted.calls, "create verify probe get delete ");
    assert.deepEqual(permitted.result, { redirect: "https://example.org/preview?clip=3" });
    const linked = await run("agent-denied", address, grantOnce);
    assert.equal(linked.calls, "create verify probe get logs delete ");
    assert.match(linked.result.error, /OpenShell blocked access/);
    assert.match(linked.result.denial, /node\(42\) -> example\.org:443 /);
    assert.ok(linked.result.started > 0);
    const host = "https://example.org/";
    const check = { url: host, approved: true };
    for (const [url, agent] of [
      [host, undefined],
      [host, { ...check, named: host }],
      [host + "other", check],
      [address, grantOnce],
      [host + "?private", { ...check, url: host + "?private" }],
      ["https://127.0.0.1/", { ...check, url: "https://127.0.0.1/" }],
    ]) {
      const rejected = await run("head", url, agent, "agent-head");
      assert.ok(rejected.result.error);
      assert.equal(rejected.calls, "");
    }
    const ask = await run("head", host, { ...check, approved: false }, "agent-head");
    assert.equal(ask.result.approval, host);
    assert.equal(ask.calls, "");
    const head = (scenario) => run(scenario, host, check, "agent-head");
    const status = await head("head");
    assert.deepEqual(status.result, { url: host, httpStatus: 302 });
    assert.equal(status.calls, "create verify probe head delete ");
    const broader = await head("head-widened");
    assert.match(broader.result.error, /policy/);
    assert.equal(broader.calls, "create verify delete ");
    assert.match((await head("head-bad")).result.error, /verify/);
    const denial = await head("head-denied");
    assert.match(denial.result.denial, /node\(42\) -> example\.org:443 /);
    assert.equal(denial.calls, "create verify probe head logs delete ");
    const uncertain = await head("head-unrelated");
    assert.match(uncertain.result.error, /No matching policy denial/);
    assert.equal(uncertain.result.denial, undefined);
    const external = await run("denied");
    assert.equal(external.calls, "create verify probe get logs delete ");
    assert.deepEqual(external.result, { error: "OpenShell blocked access to cdn.example.org." });
    const unrelated = await run("unrelated");
    assert.deepEqual(unrelated.result, {
      error: "Could not reach cdn.example.org. No matching policy denial was recorded.",
    });
    assert.deepEqual((await run("partial")).result, unrelated.result);
    const after = await run("ok", address);
    assert.match(after.result.error, /access is off/);
    assert.equal(after.calls, "");
    const named = "http://192.168.171.41:3000/demo?token=1";
    const request = { url: named, named, approved: false };
    const privateReview = await run("site", named, request);
    const pin = { origin: "http://192.168.171.41:3000", address: "192.168.171.41" };
    const site = pin.origin + "/";
    const lookup = () =>
      run("site", site, { url: site, named: site, approved: false }, "site-review");
    const review = await lookup();
    assert.deepEqual(review.result.site, pin);
    assert.equal(review.calls, "");
    assert.ok((await run("site", named, request, "site-review")).result.error);
    assert.equal(privateReview.calls, "");
    assert.deepEqual(privateReview.result.site, pin);
    const allowed = { ...request, pin };
    for (const grant of [
      undefined,
      { url: named, approved: true },
      { ...allowed, named: "http://192.168.171.42:3000/" },
    ]) {
      const denied = await run("site", named, grant);
      assert.ok(denied.result.error);
      assert.equal(denied.calls, "");
    }
    assert.match((await run("site-gateway", named, allowed)).result.error, /blocked/);
    const widened = await run("site-widened", named, allowed);
    assert.equal(widened.calls, "create verify delete ");
    assert.match(widened.result.error, /policy/);
    const one = await run("site", named, allowed);
    assert.deepEqual(one.result, { redirect: "http://192.168.171.41:3000/next" });
    assert.equal(one.calls, "create verify probe get delete ");
    assert.deepEqual((await run("site", named, request)).result.site, pin);
    assert.match((await run("site-other", named, allowed)).result.error, /redirect stopped/);
    const privateFile = path.join(home, "project-permissions", `${key}.sites.json`);
    await fs.writeFile(privateFile, JSON.stringify([pin]));
    const duplicate = await lookup();
    assert.match(duplicate.result.error, /already approved/);
    assert.equal(duplicate.calls, "");
    assert.equal((await run("site", named)).calls, "");
    assert.equal((await run("site", named, request)).calls, one.calls);
    const beforeGet = await run("site-before", named, request);
    assert.match(beforeGet.result.error, /changed network permissions/);
    assert.equal(beforeGet.calls, "create verify probe delete ");
    await fs.writeFile(privateFile, JSON.stringify([pin]));
    const duringGet = await run("site-during", named, request);
    assert.match(duringGet.result.error, /changed network permissions/);
    assert.equal(duringGet.calls, one.calls);
    const revoked = await run("revoke");
    assert.match(revoked.result.error, /changed network permissions/);
    assert.equal(revoked.calls, "create verify probe get delete ");
    assert.equal((await run("ok")).calls, "");
  },
);

test(
  "native offline jobs verify limits, cancel, stage for review and install only on approval",
  { skip: process.platform === "win32" || /\s/.test(process.execPath), timeout: 45000 },
  async (t) => {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "Blood render ")));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const session = path.join(dir, "session");
    const project = path.join(dir, "project");
    const library = path.join(dir, "library");
    await Promise.all([session, project, library].map((p) => fs.mkdir(p, { mode: 0o700 })));
    const cli = path.join(dir, "openshell.mjs");
    const fixture = await fs.readFile(new URL("./studio-render-fixture.mjs", import.meta.url));
    for (const file of [cli, path.join(dir, "docker-tools.mjs")]) {
      await fs.writeFile(file, `#!${process.execPath}\n${fixture}`, { mode: 0o700 });
    }
    // OrbStack routes by the invoked name. Resolving this link before
    // spawning the CLI would invoke docker-tools without selecting Docker.
    await fs.symlink("docker-tools.mjs", path.join(dir, "docker"));
    for (const tool of ["ffprobe", "ffmpeg"]) {
      const source = app
        ? path.join(app, "Contents/Resources/bin", tool)
        : spawnSync("which", [tool], { encoding: "utf8" }).stdout.trim();
      await fs.symlink(source, path.join(dir, tool));
    }
    const child = spawn(executable, ["--media-worker"], {
      cwd: dir,
      env: { HOME: dir, PATH: dir, CLAWCUT_OPENSHELL: cli },
      stdio: ["pipe", "pipe", "inherit"],
    });
    t.after(() => child.kill());
    child.stdin.write(JSON.stringify({ session, open: { project, library, create: true } }) + "\n");
    const [ready] = await once(child.stdout, "data");
    const doc = JSON.parse(await fs.readFile(JSON.parse(ready).manifest));
    const calls = path.join(dir, "calls");
    const scene = {
      op: "scene",
      revision: randomUUID(),
      project: doc,
      limits: { memoryMiB: 2048, fileMiB: 64 },
      input: {
        scenes: [{ name: "Intro", frames: 2 }],
        audio: false,
        script: "def frame(t): return source",
      },
    };
    async function run(scenario, task = scene) {
      await fs.writeFile(calls, "");
      await fs.writeFile(path.join(dir, "scenario"), scenario);
      const id = randomUUID();
      await fs.writeFile(path.join(session, "tmp-job"), JSON.stringify(task));
      await fs.rename(path.join(session, "tmp-job"), path.join(session, `work-${id}`));
      const deadline = Date.now() + 10000;
      let cancelled = false;
      while (Date.now() < deadline) {
        const log = await fs.readFile(calls, "utf8");
        if (scenario === "cancel" && log.includes("render ") && !cancelled) {
          await fs.writeFile(path.join(session, `stop-${id}`), "");
          cancelled = true;
        }
        if ((await fs.readdir(session)).includes(`done-${id}`)) {
          const reply = JSON.parse(await fs.readFile(path.join(session, `done-${id}`)));
          assert.ok(!(await fs.readdir(session)).includes("sandbox"));
          if (task.op !== "rendered")
            assert.match(await fs.readFile(calls, "utf8"), /delete clean $/);
          return reply;
        }
        await delay(25);
      }
      assert.fail(`${scenario}: ${await fs.readFile(calls, "utf8")}`);
    }
    assert.ok((await run("unverified")).error);
    assert.equal(
      await fs.readFile(calls, "utf8"),
      "create verify identify restrict probe delete clean ",
    );
    for (const failure of ["short", "excess"]) assert.ok((await run(failure)).error);
    assert.equal((await run("limit")).renderLimit, "memory");
    assert.equal((await run("cancel")).status, "cancelled");
    assert.ok(!(await fs.readdir(session)).includes("draft"));
    const { files, preview } = await run("ok");
    assert.equal(files[0].name, "Intro.mp4");
    assert.ok((await fs.stat(path.join(session, "draft", preview + ".mp4"))).size > 0);
    assert.ok(!(await fs.readdir(project)).includes("media"));
    const { assets } = await run("apply", { op: "rendered", files });
    assert.equal(assets[0].frames, 2);
    assert.ok(!(await fs.readdir(session)).includes("draft"));
    const effect = await run("effect", {
      ...scene,
      op: "effect",
      project: {
        ...doc,
        assets,
        clips: [{ id: "c", asset: assets[0].id, frames: 2, fade: false }],
      },
      input: { clipId: "c", description: "Flip", script: "def edit(source, i): return source" },
    });
    assert.match(await fs.readFile(calls, "utf8"), /probe copy render events delete clean/);
    assert.equal(effect.files[0].name, "Clip edit.mp4");
    assert.equal(effect.files.length, 1);
    assert.equal(effect.preview, effect.files[0].id);
    const draft = path.join(session, "draft");
    for (const file of [effect.preview, "original"]) {
      const probe = spawnSync(
        path.join(dir, "ffprobe"),
        [
          "-v",
          "error",
          "-select_streams",
          "v:0",
          "-show_entries",
          "stream=width,height,nb_frames,avg_frame_rate",
          "-of",
          "json",
          path.join(draft, file + ".mp4"),
        ],
        { encoding: "utf8" },
      );
      assert.equal(probe.status, 0, probe.stderr);
      assert.deepEqual(JSON.parse(probe.stdout).streams, [
        { width: 1280, height: 720, nb_frames: "2", avg_frame_rate: "30/1" },
      ]);
    }
    assert.equal((await fs.readdir(path.join(project, "media"))).length, 1);
    const reviewed = await fs.readFile(path.join(draft, effect.preview + ".mp4"));
    const installed = await run("apply", { op: "rendered", files: effect.files });
    assert.equal(installed.assets.length, 1);
    assert.deepEqual(await fs.readFile(path.join(project, installed.assets[0].path)), reviewed);
    assert.equal((await fs.readdir(path.join(project, "media"))).length, 2);
    assert.ok(!(await fs.readdir(session)).includes("draft"));

    const still = {
      id: "still",
      path: "media/still.png",
      name: "Private.png",
      kind: "image",
      frames: 150,
      width: 64,
      height: 64,
      audio: false,
      peaks: [],
    };
    const source = path.join(project, still.path);
    const picture = spawnSync(path.join(dir, "ffmpeg"), [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=red:s=64x64",
      "-frames:v",
      "1",
      source,
    ]);
    assert.equal(picture.status, 0, picture.stderr.toString());
    const original = await fs.readFile(source);
    const animation = await run("animation", {
      ...scene,
      op: "animation",
      project: { ...doc, portrait: true, assets: [still] },
      input: {
        stillId: still.id,
        program: {
          mode: "camera",
          script: "def camera(t): return (t, 0, 0, 0)",
          frames: 2,
          audio: false,
        },
      },
    });
    assert.deepEqual(animation.files, [{ id: animation.preview, name: "Animation.mp4" }]);
    assert.deepEqual(await fs.readdir(draft), [animation.preview + ".mp4"]);
    const video = await fs.readFile(path.join(draft, animation.preview + ".mp4"));
    assert.equal((await fs.readdir(path.join(project, "media"))).length, 3);
    const added = await run("apply", { op: "rendered", files: animation.files });
    const [asset] = added.assets;
    assert.deepEqual([asset.width, asset.height, asset.frames, asset.audio], [720, 1280, 2, false]);
    assert.deepEqual(await fs.readFile(path.join(project, asset.path)), video);
    assert.deepEqual(await fs.readFile(source), original);
    assert.ok(!(await fs.readdir(session)).includes("draft"));

    const shots = ["Square", "Circle"].map((name) => ({ name, frames: 2 }));
    const sequence = await run("sequence", {
      ...scene,
      input: { ...scene.input, scenes: shots },
    });
    assert.deepEqual(
      sequence.files.map((file) => file.name),
      ["Square.mp4", "Circle.mp4"],
    );
    assert.equal(new Set([sequence.preview, ...sequence.files.map((f) => f.id)]).size, 3);
    assert.equal((await fs.readFile(calls, "utf8")).match(/delete clean/g).length, 2);
    const before = await fs.readdir(path.join(project, "media"));
    // Losing a later shot must roll back even the first import.
    await fs.unlink(path.join(draft, sequence.files[1].id + ".mp4"));
    assert.ok((await run("apply", { op: "rendered", files: sequence.files })).error);
    assert.deepEqual(await fs.readdir(path.join(project, "media")), before);
    assert.ok(!(await fs.readdir(session)).includes("draft"));
    child.stdin.end();
    assert.equal((await once(child, "exit"))[0], 0);
  },
);

test("native startup isolates its worker and removes a failed session before advertising MCP", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "Blood startup "));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const launcher = app ? path.join(app, "Contents/MacOS/Clawcut Blood") : executable;
  const run = (...args) =>
    spawnSync(launcher, args, {
      cwd: dir,
      encoding: "utf8",
      timeout: 15_000,
      env: {
        ...process.env,
        HOME: dir,
        TMPDIR: dir,
        TMP: dir,
        TEMP: dir,
        CLAWCUT_STUDIO_HOME: path.join(dir, "settings"),
        CLAWCUT_SESSION: dir,
        PYTHONPATH: dir,
      },
    });
  await fs.writeFile(path.join(dir, "backend.py"), 'raise RuntimeError("wrong backend")');
  assert.match(run("--help").stdout, /--connect/);
  assert.equal(run("--import", "--connect").status, 2);
  // Creation succeeds before the missing local import fails. No display needed.
  const failed = run("New project", "--new", "--connect", "--import", "missing.png");
  assert.equal(failed.status, 1, failed.error?.message);
  assert.equal(failed.stdout, "");
  const manifest = path.join(dir, "New project/project.json");
  assert.equal(JSON.parse(await fs.readFile(manifest, "utf8")).version, 1);
  assert.ok(!(await fs.readdir(dir)).some((name) => name.startsWith("clawcut-studio-")));
  assert.ok((await fs.stat(path.join(dir, "backend.py"))).isFile());
});

test("native stdio matches the complete editor tool contract in isolation", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "clawcut-contract-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.writeFile(path.join(dir, "input.json"), "{}");
  const metadata = "io.modelcontextprotocol/protocolVersion";
  const revision = "65e6c44e-1da9-4e31-a53b-1e257aa9e479";
  const tools = catalog(true);
  const requests = [
    ["initialize", { protocolVersion: "2025-06-18", capabilities: {} }],
    ["server/discover", { _meta: { [metadata]: "2026-07-28" } }],
    ["tools/list", {}],
    ["ping", { _meta: { [metadata]: "2000-01-01" } }],
    ["tools/call", { name: "request_action", arguments: { revision, action: "play" } }],
    [
      "tools/call",
      {
        name: "propose_edits",
        arguments: { revision, edits: [{ op: "remove", id: "c", fresh: "x" }] },
      },
    ],
    ["tools/call", { name: "request_action", arguments: { revision, action: "approve" } }],
    ["tools/call", { name: "check_network_access", arguments: {} }],
    ["tools/call", { name: "agent-head", arguments: { url: "https://example.org/" } }],
    ...tools.map(({ name }) => [
      "tools/call",
      { name, arguments: { revision, privateField: "denied" } },
    ]),
  ];
  const input =
    requests
      .map(([method, params], id) => JSON.stringify({ jsonrpc: "2.0", id, method, params }))
      .join("\n") + "\n";
  const run = spawnSync(executable, ["--mcp", dir], {
    input,
    encoding: "utf8",
    cwd: dir,
    env: { PATH: dir, HOME: dir },
    timeout: 10_000,
  });
  assert.equal(run.status, 0, run.error?.message ?? run.stderr);
  const results = run.stdout
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    results.map((r) => r.id),
    requests.map((_, i) => i),
  );
  assert.equal(results[0].result.serverInfo.name, "clawcut-editor");
  assert.equal(results[0].result.protocolVersion, "2025-06-18");
  assert.equal(results[1].result.resultType, "complete");
  assert.equal(results[1].result.cacheScope, "private");
  assert.deepEqual(results[1].result.supportedVersions, ["2026-07-28"]);
  assert.deepEqual(results[2].result.tools.sort(byName), tools.sort(byName));
  assert(!tools.some(({ name }) => name === "agent-head" || name === "check_network_access"));
  assert.equal(results[3].error.code, -32_022);
  assert.equal(results[4].result.isError, true);
  assert.match(results[4].result.content[0].text, /Read the current editor state/);
  for (const entry of results.slice(5)) {
    assert.equal(entry.error?.code, -32_602, JSON.stringify(entry));
  }
  assert.deepEqual(await fs.readdir(dir), ["input.json"]);
});
