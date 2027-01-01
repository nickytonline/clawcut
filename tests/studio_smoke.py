"""Exercise a real window and its stdio client against disposable local media."""
import base64
from contextlib import contextmanager
import json
from hashlib import sha256
import os
from pathlib import Path
from uuid import UUID
import sqlite3
import subprocess
import sys
import tempfile
import time
import wave

from .studio_project import sample


APP = os.environ.get("CLAWCUT_BLOOD_APP")


def call(client, method, **params):
    raw = dict(jsonrpc="2.0", id=1, method=method, params=params)
    client.stdin.write(json.dumps(raw)+"\n")
    client.stdin.flush()
    reply = json.loads(client.stdout.readline())
    return reply["result"]


def tool(client, tool_name, *, error=False, **args):
    response = call(client, "tools/call", name=tool_name, arguments=args)
    assert response["isError"] == error, response
    return response["content"][0]["text"]


def wait_frame(session, key):
    for _ in range(200):
        if (session/f"{key}.rgba").is_file():
            return
        time.sleep(.025)
    raise TimeoutError(key)


def cancel_scan(client, session, command, original):
    # The wire ID is scoped to a connection and distinct from the worker ID.
    def send(to, method, **params):
        to.stdin.write(json.dumps(dict(jsonrpc="2.0", method=method, **params))+"\n")
        to.stdin.flush()

    args = dict(name="review_cuts", arguments=dict(revision=original["revision"]))
    with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as other:
        send(client, "tools/call", id=42, params=args)
        for _ in range(500):
            job = next(session.glob("work-*"), None)
            if job:
                break
            time.sleep(.01)
        assert job and len(json.loads(job.read_bytes())["scans"]) == 8
        send(other, "notifications/cancelled", params=dict(requestId=42))
        assert call(other, "ping") == {}
        send(client, "notifications/cancelled", params=dict(requestId="42"))
        assert call(client, "ping") == {} and job.exists()
        send(client, "notifications/cancelled", params=dict(requestId=42))
        assert call(client, "ping") == {}
        other.stdin.close()

    # No response or form should arrive for the abandoned request. Retry
    # immediately with a different scope and confirm only that take is offered.
    after = json.loads(tool(client, "get_editor_state"))
    assert not after["pendingReview"] and "cutReview" not in after
    assert all(after[k] == original[k] for k in ("revision", "clips", "playhead", "unsaved"))
    return job


def cached_speech(root, config):
    # One unused take, with the original Electron speech schema and no hash
    # table. Restoring it must not require Whisper or expose its words.
    audio = root/"media"/"take.wav"
    with wave.open(str(audio), "wb") as stream:
        stream.setparams((1, 2, 16000, 0, "NONE", ""))
        stream.writeframes(bytes(32000))
    manifest = root/"project.json"
    project = json.loads(manifest.read_bytes())
    project["assets"].append(dict(id="take", path="media/take.wav", name="Take", kind="audio",
                                  audio=True, frames=30, width=0, height=0, peaks=[]))
    manifest.write_text(json.dumps(project))
    key = "whisper-base-a0-v1:3600:30:"+sha256(audio.read_bytes()).hexdigest()
    db = sqlite3.connect(config/"clawcut.sqlite")
    try:
        db.execute("CREATE TABLE speech (source TEXT NOT NULL, first_frame INTEGER NOT NULL, "
                   "words TEXT NOT NULL, PRIMARY KEY(source, first_frame)) WITHOUT ROWID")
        db.execute("INSERT INTO speech VALUES (?, 0, ?)",
                   (key, json.dumps([dict(start=20, end=300, text="Private test phrase")])))
        db.commit()
    finally:
        db.close()


def launch_services(root, config, library):
    # Launch as Finder would, without --connect. Only inspect our own private
    # temporary directory, and quit through the window's normal test hook.
    with tempfile.TemporaryDirectory(dir=root.parent) as tmp:
        args = ["/usr/bin/open", "-n", "-g", "-W", "--env", f"TMPDIR={tmp}",
                "--env", f"HOME={tmp}", "--env", f"CLAWCUT_STUDIO_HOME={config}",
                "--env", "PATH=/usr/bin:/bin:/usr/sbin:/sbin", APP, "--args", root,
                "--global-assets", library, "--import", root/"media/overview.png"]
        with subprocess.Popen(args, cwd=tmp) as app:
            try:
                deadline = time.monotonic()+15
                while time.monotonic() < deadline:
                    frame = next(Path(tmp).glob("clawcut-studio-*/1-0.rgba"), None)
                    if frame:
                        project = json.loads((frame.parent/"input.json").read_bytes())
                        assert project["name"] == "Flight analytics"
                        assert project["assets"][-1]["name"] == "overview.png"
                        assert frame.stat().st_size == 1280*720*4
                        break
                    assert app.poll() is None, "Launch Services exited before preview"
                    time.sleep(.05)
                else:
                    raise TimeoutError("Launch Services preview")
            finally:
                for session in Path(tmp).glob("clawcut-studio-*"):
                    (session/"quit").touch()
                assert app.wait(timeout=10) == 0


@contextmanager
def running_window(root, config, *options):
    binary = ("Clawcut" if sys.platform == "darwin" else
              "clawcut-native.exe" if os.name == "nt" else "clawcut-native")
    launcher = [Path(os.environ.get("CLAWCUT_BLOOD_ROOT", "."), "out", binary).resolve()]
    env = dict(os.environ, CLAWCUT_STUDIO_HOME=str(config))
    if APP:
        launcher = [Path(APP)/"Contents/MacOS/Clawcut Blood"]
        env = dict(HOME=str(root.parent), PATH="/usr/bin:/bin:/usr/sbin:/sbin",
                   SDL_AUDIODRIVER="dummy", CLAWCUT_STUDIO_HOME=str(config))
    # A stale outer window must confer neither its session nor direct access.
    env.update(CLAWCUT_SESSION=str(config), CLAWCUT_DIRECT="1")
    with subprocess.Popen([*launcher, root.name, "--connect", *options], text=True,
                          stdout=subprocess.PIPE, env=env, cwd=root.parent) as window:
        command = json.loads(window.stdout.readline().removeprefix("MCP command "))
        session = Path(command[-1])
        try:
            assert len(command) == 3 and command[1] == "--mcp"
            assert session.is_absolute() and session != config
            if APP:
                assert Path(command[0]) == Path(APP).resolve()/"Contents/Resources/app/out/Clawcut"
            else:
                assert Path(command[0]) == launcher[0]
            if os.name != "nt":
                assert session.stat().st_mode & 0o777 == 0o700
            with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                  text=True, env=env) as client:
                try:
                    yield client, session, command, window.pid
                finally:
                    client.stdin.close()
                    assert client.wait(timeout=5) == 0
        finally:
            if session.exists():
                (session/"quit").touch()
            assert window.wait(timeout=10) == 0
    assert not session.exists()


@contextmanager
def editor(root, config, *options):
    with running_window(root, config, *options) as (client, session, command, _):
        yield client, session, command


def check_windows_menu(probe):
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)/"demo"
        sample(root)
        original = (root/"project.json").read_bytes()
        config = root.parent/"config"
        library = root.parent/"Shared"
        config.mkdir()
        library.mkdir()
        with running_window(root, config, "--global-assets", str(library)) as (client, _, _, pid):
            assert "get_editor_state" in {t["name"] for t in call(client, "tools/list")["tools"]}
            def state():
                return json.loads(tool(client, "get_editor_state"))
            before = state()
            assert before["assetTarget"]["source"] != "exportDialog"
            for action in ("export", "cancel"):
                subprocess.run([probe, str(pid), action], check=True, timeout=10)
                deadline = time.monotonic()+10
                while True:
                    after = state()
                    if (after["assetTarget"]["source"] == "exportDialog") == (action == "export"):
                        break
                    if time.monotonic() > deadline:
                        raise TimeoutError(action)
                assert all(after[k] == before[k] for k in ("clips", "unsaved", "playhead"))
            assert after["assetTarget"] == before["assetTarget"]
        assert (root/"project.json").read_bytes() == original


def check_access(root, config):
    def read(client):
        return json.loads(tool(client, "get_editor_state"))

    def blocked(client):
        state = read(client)
        assert not state["transcript"]["shared"]
        denied = call(client, "tools/call", name="get_transcript", arguments={"revision": state["revision"]})
        assert denied["structuredContent"]["code"] == "transcript_access_required"

    def private_site_blocked(client):
        # Seed an Agent grant in the device store. Neither MCP mode may use
        # it, expose its address or offer an approval on the Agent's behalf.
        sites = config/"project-permissions"/(project_key(root)+".sites.json")
        sites.parent.mkdir(exist_ok=True)
        pin = {"origin": "http://studio.lan:3000", "address": "192.168.1.50"}
        sites.write_text(json.dumps([pin]))
        names = {t["name"] for t in call(client, "tools/list")["tools"]}
        for name in ("fetch_webpage", "discover_web_assets", "import_web_asset"):
            assert name in names
            before = read(client)
            assert pin["address"] not in str(before) and pin["origin"] not in str(before)
            tool(client, name, error=True, revision=before["revision"], url=pin["origin"]+"/demo")
            after = read(client)
            assert not after["pendingReview"] and before["revision"] == after["revision"]
        assert json.loads(sites.read_bytes()) == [pin]
        sites.unlink()

    # Even a direct client can only propose guest code. This must reach
    # review without Node, Docker or OpenShell installed on the host.
    with editor(root, config, "--direct") as (client, session, _):
        private_site_blocked(client)
        before = read(client)
        proposal = tool(client, "propose_composition", revision=before["revision"],
                        scenes=[dict(name="Intro", frames=3)], audio=False,
                        script="def frame(t): return source.copy()")
        assert json.loads(proposal)["status"] == "pending_review"
        after = read(client)
        assert after["pendingReview"] and after["revision"] == before["revision"]
        assert after["clips"] == before["clips"] and not (session/"sandbox").exists()
        # Close as the next preview run starts. The session must be removed
        # even when the decoder is still writing frames (checked by editor).
        wait_frame(session, "1-60")
        assert (session/"1-60.rgba").stat().st_size == 1280*720*4

    with editor(root, config) as (client, _, _):
        assert not read(client)["direct"]
        private_site_blocked(client)
        blocked(client)
        proposal = tool(client, "allow_domain", revision=read(client)["revision"], host="example.org")
        assert json.loads(proposal)["status"] == "pending_review"
        assert read(client)["pendingReview"] and not (root/".clawcut/network.json").exists()

    # Seed the same device choices exercised by the Blood UI tests. There
    # must be no client command for granting access or accepting a proposal.
    override = config/("mcp-speech-"+sha256(str(root.resolve()).encode()).hexdigest())
    override.write_text("allow")
    with editor(root, config, "--direct") as (client, session, command):
        with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as other:
            try:
                for c in (client, other):
                    assert "get_transcript" in {t["name"] for t in call(c, "tools/list")["tools"]}
                    state = read(c)
                    assert state["direct"] and state["transcript"]["shared"]
                    assert str(session) not in str(state) and "Private test phrase" not in str(state)
                    deadline = time.monotonic()+10
                    while state["transcript"]["status"] != "complete" and time.monotonic() < deadline:
                        time.sleep(.05)
                        state = read(c)
                    words = tool(c, "get_transcript", revision=state["revision"], assetId="take")
                    assert "Private test phrase" in words
                    assert json.loads(words)["coverage"] == {"done": 30, "total": 30}
                    assert not json.loads(tool(c, "get_transcript", revision=read(c)["revision"]))["phrases"]
                # A cached sentence on an unused take becomes searchable when
                # placed. A later undo must remove it from the audible cut.
                tool(client, "propose_edits", revision=read(client)["revision"],
                     edits=[dict(op="place", asset="take", track="voice")])
                match = json.loads(tool(client, "seek_to_speech", revision=read(client)["revision"],
                                        search="test pharse"))
                assert match["frame"] == 0 and match["approximate"], match
                tool(client, "request_action", revision=read(client)["revision"], action="undo")
                tool(client, "request_action", revision=read(client)["revision"], action="save")
                before = read(other)
                tool(client, "create_project", revision=read(client)["revision"], path=str(root.parent/"fresh"))
                tool(other, "request_action", revision=before["revision"], action="home", error=True)
                for c in (client, other):
                    assert not read(c)["direct"]
                    blocked(c)
                override.write_text("block")
                tool(other, "open_project", revision=read(other)["revision"], path=str(root))
                for c in (client, other):
                    assert not read(c)["direct"]
                    blocked(c)
                reply = tool(other, "request_action", revision=read(other)["revision"], action="seek", frame=42)
                assert json.loads(reply)["status"] == "pending_review"
                pending = read(client)
                assert pending["pendingReview"] and pending["playhead"] == 0 and not pending["unsaved"]
            finally:
                other.stdin.close()


def project_key(root):
    info = (root/".clawcut").stat()
    data = json.dumps([str(root.resolve()), str(info.st_dev), str(info.st_ino)],
                      ensure_ascii=False, separators=(",", ":"))
    return sha256(data.encode()).hexdigest()


def check_network(client, root, config):
    def request(name, error=False, **args):
        state = json.loads(tool(client, "get_editor_state"))
        return tool(client, name, error=error, revision=state["revision"], **args)

    def grant(host, recursive=False, error=False):
        return request("allow_domain", error, host=host, includeSubdomains=recursive)

    settings = root/".clawcut/network.json"
    approval = config/"project-permissions"/(project_key(root)+".json")
    for host in ("github.io", "co.uk", "test.ck"):
        assert "specific public domain" in grant(host, True, True)
    assert not settings.exists() and not approval.exists()
    assert "HTTPS" in request("fetch_webpage", True, url="http://example.org")
    assert "access is off" in request("web_search", True, query="public sample")
    assert json.loads(grant("example.org"))["status"] == "applied"
    assert "access is off" in request("fetch_webpage", True, url="https://www.example.org/")
    assert json.loads(grant("example.org", True))["status"] == "applied"
    assert json.loads(grant("www.example.org"))["status"] == "already_allowed"
    assert settings.read_bytes() == approval.read_bytes()
    assert json.loads(settings.read_bytes()) == {"allowedDomains": [
        {"host": "example.org", "includeSubdomains": True}]}
    if os.name != "nt":
        assert approval.stat().st_mode & 0o077 == 0
    saved = settings.read_bytes()
    settings.write_text('{"allowedDomains":[]}')
    assert "changed network permissions" in grant("other.org", error=True)
    assert approval.read_bytes() == saved
    settings.write_bytes(saved)
    approval.unlink()
    assert "changed network permissions" in request("fetch_webpage", True, url="https://example.org/")
    assert "changed network permissions" in grant("other.org", error=True)
    assert not approval.exists() and settings.read_bytes() == saved
    settings.unlink()


def check_skills(client, root, config):
    def catalog():
        return {s["frontmatter"]["name"]: s for s in call(client, "skills/list")["skills"]}

    folder = root/"skills"/"review-shot"
    folder.mkdir(parents=True)
    file = folder/"SKILL.md"
    body = "Compare the opening."
    recipe = {"version": 1, "steps": [{"op": "holdOpening", "frames": 2}]}
    compact = lambda value: json.dumps(value, separators=(",", ":"))
    markdown = ("---\nname: review-shot\ndescription: Check opening\nmetadata:\n"
                f"  clawcut-recipe: '{compact(recipe)}'\n---\n{body}\n")
    file.write_text(markdown)
    approvals = config/"project-skills"/(project_key(root)+".json")
    approvals.parent.mkdir(exist_ok=True)
    payload = compact(["review-shot", "Check opening", body, True]) + compact([recipe, None])
    grant = dict(name="review-shot", digest=sha256(payload.encode()).hexdigest(), automatic=False)
    approvals.write_text(json.dumps([grant]))
    assert "review-shot" not in catalog()
    approvals.write_text(json.dumps([dict(grant, shared=True)]))
    entry = catalog()["review-shot"]
    assert "/builtin/" not in entry["uri"]
    args = dict(uri=entry["uri"], digest=entry["resources"][0]["digest"], clipId="clip-overview")
    read = lambda: json.loads(tool(client, "get_editor_state"))
    tool(client, "propose_skill", revision=read()["revision"], **args)
    assert read()["clips"][1]["openingHold"] == 2
    tool(client, "request_action", revision=read()["revision"], action="undo")
    file.write_text(markdown + "Changed")
    assert "review-shot" not in catalog()
    tool(client, "propose_skill", revision=read()["revision"], error=True, **args)
    file.write_text(markdown)
    if os.name != "nt":
        backup = root.parent/"outside.md"
        file.rename(backup)
        file.symlink_to(backup)
        assert "review-shot" not in catalog()
        file.unlink()
        backup.rename(file)
    assert "review-shot" in catalog()
    approvals.unlink()
    assert "review-shot" not in catalog()
    tool(client, "propose_skill", revision=read()["revision"], error=True, **args)
    shadow = root/"skills"/"clean-opening"
    shadow.mkdir()
    (shadow/"SKILL.md").write_text("A project copy with no grant.")
    assert "clean-opening" not in catalog()


def check(client, session, command, root, config):
    hello = call(client, "initialize", protocolVersion="2025-06-18", capabilities={},
                 clientInfo=dict(name="smoke", version="1"))
    assert hello["serverInfo"]["name"] == "clawcut-editor"
    modern = {"io.modelcontextprotocol/protocolVersion": "2026-07-28",
              "io.modelcontextprotocol/clientCapabilities": {"elicitation": {"form": {}}}}
    assert call(client, "server/discover", _meta=modern)["supportedVersions"] == ["2026-07-28"]
    tools = call(client, "tools/list")["tools"]
    names = {t["name"] for t in tools}
    assert {"propose_edits", "propose_sequence", "clear_annotations", "request_action"} <= names
    assert len(names) == len(tools)
    assert all("annotations" in t for t in tools)

    def read():
        return json.loads(tool(client, "get_editor_state"))

    def act(action, **kwargs):
        return json.loads(tool(client, "request_action", revision=read()["revision"],
                               action=action, **kwargs))

    params = dict(name="get_editor_state", arguments={"prepareVideo": {"resolution": "1080p"}}, _meta=modern)
    form = call(client, "tools/call", **params)
    assert form["resultType"] == "input_required" and "format" in form["inputRequests"], form
    answer = dict(requestState=form["requestState"],
                  inputResponses={"format": dict(action="accept", content={"fps": "30"})})
    prepared = call(client, "tools/call", **params, **answer)
    video = json.loads(prepared["content"][0]["text"])
    assert video["assetTarget"]["width"] == 1920 and video["assetTarget"]["fps"] == 30
    assert call(client, "tools/call", **params, **answer)["isError"]
    before = read()
    revision = before["revision"]
    assert UUID(revision).version == 4 and before["duration"] == 360
    assert "path" not in before["assets"][0] and before["direct"] and not before["unsaved"]
    wait_frame(session, "1-0")
    for _ in range(100):
        current = read()
        assert current["revision"] == revision and not current["unsaved"]
        assert "Private test phrase" not in json.dumps(current)
        if current["transcript"]["status"] == "complete":
            break
        time.sleep(.05)
    assert current["transcript"]["ready"] == 1 and not current["transcript"]["shared"]
    new = root.parent/"another"
    assert json.loads(tool(client, "create_project", revision=revision, path=str(new)))["status"] == "opened"
    empty = read()
    assert empty["duration"] == 0 and empty["name"] == new.name and empty["revision"] != revision and empty["direct"]
    (new/"project.json").chmod(0o600)
    tool(client, "propose_edits", revision=empty["revision"], edits=[
        dict(op="card", text="Saved title", position="start", frames=60)])
    pending = read()
    assert pending["unsaved"]
    deadline = time.monotonic()+10
    while read()["unsaved"] and time.monotonic() < deadline:
        time.sleep(.05)
    saved = read()
    assert not saved["unsaved"] and saved["revision"] == pending["revision"]
    if os.name != "nt":
        assert (new/"project.json").stat().st_mode & 0o777 == 0o600
    assert json.loads((new/"project.json").read_bytes())["clips"][0]["card"] == "Saved title"
    destination = new.parent.resolve()/"Saved title.mp4"
    exported = json.loads(tool(client, "export_video", revision=saved["revision"],
                               path=str(destination), fps=30, resolution="1080p",
                               formats=[], source="markers", rememberResolution=True))
    assert exported["status"] == "exported" and exported["version"] == "v001"
    probe = subprocess.check_output([
        "ffprobe", "-v", "error", "-select_streams", "v:0", "-of", "json",
        "-show_entries", "stream=width,height,r_frame_rate,nb_frames", destination])
    stream = json.loads(probe)["streams"][0]
    assert (stream["width"], stream["height"], stream["r_frame_rate"], stream["nb_frames"]) == (
        1920, 1080, "30/1", "60"), stream
    assert read()["revision"] == saved["revision"]
    assert (root.parent/"config/resolution").read_text() == "1080p"
    act("undo")
    if os.name != "nt":
        import fcntl
        with (new/"project.json.lock").open("rb") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            act("save")
            assert read()["unsaved"] and json.loads((new/"project.json").read_bytes())["clips"]
    act("save")
    assert not read()["unsaved"] and not json.loads((new/"project.json").read_bytes())["clips"]
    assert not list(new.glob("project-*.json"))
    # Keep the rest of this fixture dirty so the switch guard, undo, preview
    # and pending approvals can be checked independently of the test runtime.
    (root.parent/"config"/"autosave").write_text("off")
    tool(client, "open_project", revision=read()["revision"], path=str(root))
    before = read()
    assert before["duration"] == 360
    act("play")
    deadline = time.monotonic()+5
    while read()["playhead"] == 0 and time.monotonic() < deadline:
        time.sleep(.05)
    act("pause")
    paused = read()
    assert not paused["playing"] and 0 < paused["playhead"] < 360
    act("home")
    revision = read()["revision"]
    with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as other:
        tool(other, "request_action", revision=revision, action="play", error=True)
        assert json.loads(tool(other, "get_editor_state"))["revision"] == revision
        resources = call(other, "resources/list")["resources"]
        uri = next(r["uri"] for r in resources if r["mimeType"] == "application/json")
        watch = dict(jsonrpc="2.0", id=0, method="subscriptions/listen",
                     params=dict(_meta=modern, notifications={"resourceSubscriptions": [uri]}))
        other.stdin.write(json.dumps(watch)+"\n")
        other.stdin.flush()
        ack = json.loads(other.stdout.readline())
        assert ack["method"] == "notifications/subscriptions/acknowledged", ack
        tool(client, "propose_edits", revision=revision, edits=[
            dict(op="card", text="Weekly results", position="start", frames=60)])
        event = json.loads(other.stdout.readline())
        assert event["method"] == "notifications/resources/updated", event
        assert event["params"] == {"uri": uri, "_meta": {"io.modelcontextprotocol/subscriptionId": 0}}
        other.stdin.write(json.dumps(dict(jsonrpc="2.0", method="notifications/cancelled",
                                          params={"requestId": 0}))+"\n")
        tool(other, "request_action", revision=revision, action="undo", error=True)
        other.stdin.close()
        assert other.wait(timeout=5) == 0
    after = read()
    assert after["revision"] != revision and after["duration"] == 420 and after["unsaved"]
    assert after["clips"][0]["card"] == "Weekly results"
    act("undo")
    assert read()["clips"] == before["clips"]
    act("redo")
    tool(client, "propose_edits", revision=read()["revision"], edits=[
        dict(op="split", at=90, id="clip-overview"), dict(op="comment", at=80, text="Keep this")])
    act("seek", frame=200)
    wait_frame(session, "5-400")
    cut = read()
    assert cut["playhead"] == 200 and cut["notes"][0]["at"] == 80 and len(cut["clips"]) == 5
    assert cut["reviewScope"] == {"kind": "timeline"} and "selected" not in cut
    act("forward")
    tool(client, "request_action", revision=cut["revision"], action="undo", error=True)
    upload = base64.b64encode((root/"media"/"traffic.png").read_bytes()).decode()
    files = set((root/"media").iterdir())
    for name, data in [("broken.png", upload[:48]), ("bad.png", "AA==")]:
        tool(client, "import_image", revision=read()["revision"], name=name, data=data, error=True)
    assert set((root/"media").iterdir()) == files
    installed = json.loads(tool(client, "import_image", revision=read()["revision"], name="Uploaded", data=upload))
    assert read()["assets"][-1]["id"] == installed["assetId"]
    tool(client, "open_project", revision=read()["revision"], path=str(new), error=True)
    params = dict(name="export_video", arguments=dict(revision=read()["revision"]), _meta=modern)
    form = call(client, "tools/call", **params)
    assert form["resultType"] == "input_required" and "destination" in form["inputRequests"]
    answer = dict(requestState=form["requestState"], inputResponses={"destination": {"action": "cancel"}})
    cancelled = call(client, "tools/call", **params, **answer)
    assert json.loads(cancelled["content"][0]["text"])["status"] == "cancelled"
    tool(client, "set_theme", revision=read()["revision"], theme="dark")
    assert read()["theme"] == "dark"
    tool(client, "set_theme", revision=read()["revision"], theme="light")
    denied = call(client, "tools/call", name="get_transcript", arguments={"revision": read()["revision"]})
    assert denied["structuredContent"]["code"] == "transcript_access_required", denied
    resources = call(client, "resources/list")["resources"]
    uri = next(r["uri"] for r in resources if r["mimeType"] == "application/json")
    coverage = call(client, "resources/read", uri=uri)["contents"][0]["text"]
    assert not json.loads(coverage)["shared"] and "phrases" not in coverage and "Private test phrase" not in coverage
    entries = call(client, "skills/list")["skills"]
    assert entries, resources
    entry = next(item for item in entries if item["frontmatter"]["name"] == "clean-opening")
    text = call(client, "resources/read", uri=entry["uri"])["contents"][0]["text"]
    digest = "sha256:" + sha256(text.encode()).hexdigest()
    assert digest == entry["resources"][0]["digest"]
    tool(client, "propose_skill", revision=read()["revision"], uri=entry["uri"],
         digest=digest, clipId="clip-overview")
    assert read()["clips"][1]["openingHold"] == 3
    act("undo")
    check_skills(client, root, config)
    check_network(client, root, config)
    recording = root.parent/"pauses.mov"
    subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-f", "lavfi", "-i",
                    "color=black:s=320x180:r=30:d=4", "-f", "lavfi", "-i", "sine=sample_rate=48000:duration=4",
                    "-af", "asetnsamples=n=1600,volume=0:enable='lt(n,15)+between(n,45,74)+gte(n,105)'",
                    "-c:v", "libx264", "-c:a", "pcm_s16le",
                    recording], check=True)
    imported = tool(client, "import_media", revision=read()["revision"], name=recording.name,
                    data=base64.b64encode(recording.read_bytes()).decode())
    asset = json.loads(imported)["assetId"]
    tool(client, "propose_edits", revision=read()["revision"],
         edits=[dict(op="place", asset=asset, track="video")]*2)
    clip, second = [c["id"] for c in read()["clips"] if c.get("asset") == asset]
    audio = tool(client, "extract_audio", revision=read()["revision"], clipIds=[clip])
    assert json.loads(audio)["status"] == "applied"
    original = read()
    assert original["reviewScope"] == {"kind": "timeline"}
    sound = next(c["id"] for c in original["clips"] if c.get("linkedTo") == clip)

    def prompt(name="review_cuts", *, expected=None, **args):
        request = dict(name=name, arguments=dict(revision=read()["revision"], **args), _meta=modern)
        form = call(client, "tools/call", **request)
        assert "cuts" in form.get("inputRequests", {}), form
        if expected:
            assert expected in json.dumps(form["inputRequests"]["cuts"]), form

        def choose(choice=None, error=False):
            answer = dict(action="accept", content=dict(choice=choice)) if choice else dict(action="cancel")
            result = call(client, "tools/call", **request, requestState=form["requestState"],
                          inputResponses=dict(cuts=answer))
            assert result["isError"] == error, result
            if not error:
                return json.loads(result["content"][0]["text"])
        return choose

    tool(client, "propose_edits", revision=read()["revision"],
         edits=[dict(op="place", asset=asset, track="video")]*6)
    job = cancel_scan(client, session, command, read())
    assert prompt(clipId=second, expected="Apply 1 cut")()["status"] == "cancelled"
    assert not job.exists() and not read()["pendingReview"]
    act("undo")
    assert read()["clips"] == original["clips"]

    # With no form the window owns the review. Each cut is in original timeline frames.
    assert json.loads(tool(client, "review_cuts", revision=read()["revision"]))["status"] == "pending_review"
    batch = read()["cutReview"]
    assert batch["count"] == 2 and batch["removedFrames"] == 48, batch
    inspected = tool(client, "control_cut_review", revision=read()["revision"], batchId=batch["batchId"],
                     action="inspect", cut=2)
    assert json.loads(inspected) == dict(status="inspected", cut=2, start=588, end=612,
                                         decision="undecided", included=True)
    assert read()["cutReview"]["clipId"] == clip
    played = tool(client, "control_cut_review", revision=read()["revision"], batchId=batch["batchId"],
                  action="play", cut=2)
    assert json.loads(played)["status"] == "playing"
    assert read()["cutReview"]["clipId"] == second
    apply = dict(batchId=batch["batchId"], action="apply")
    assert prompt("control_cut_review", **apply)()["status"] == "cancelled"
    assert read()["pendingReview"]
    assert prompt("control_cut_review", **apply)("Apply 2 cuts")["status"] == "applied"
    assert read()["duration"] == original["duration"]-48
    act("undo")
    assert read()["clips"] == original["clips"]

    # The client owns a prepared scan until it answers. A selection change
    # without a project edit must invalidate that answer.
    stale = prompt()
    assert not read()["pendingReview"]
    act("select", clipId=second)
    stale("Apply 2 cuts", error=True)
    act("seek", frame=1)
    assert read()["reviewScope"] == {"kind": "selection", "clipIds": [second]}
    assert prompt()()["status"] == "cancelled"
    assert read()["clips"] == original["clips"] and not read()["pendingReview"]
    opened = prompt()("Review in Clawcut")
    assert opened == dict(status="pending_review", count=1, removedFrames=24)
    selected = read()["cutReview"]
    assert selected["clipId"] == second
    assert prompt("control_cut_review", batchId=selected["batchId"], action="apply")("Apply 1 cut")["status"] == "applied"
    act("undo")
    choose = prompt(clipId=sound, includeEdges=True)
    assert choose("Apply 3 cuts") == dict(status="applied", count=3, removedFrames=48)
    choose("Apply 3 cuts", error=True)
    applied = read()
    assert applied["duration"] == original["duration"]-48
    pictures = [c for c in applied["clips"] if c.get("asset") == asset]
    assert [(c["offset"], c["frames"]) for c in pictures] == [(12, 36), (72, 36), (0, 120)]
    for picture in pictures[:2]:
        linked = next(c for c in applied["clips"] if c.get("linkedTo") == picture["id"])
        assert all(linked[k] == picture[k] for k in ("start", "frames", "offset"))
    act("undo")
    assert read()["clips"] == original["clips"]
    act("select", clipId="clip-overview")
    active = read()
    assert active["selected"] == "clip-overview" and not active["pendingReview"]
    tool(client, "propose_edits", revision=active["revision"], edits=[
        dict(op="portrait", portrait=True), dict(op="remove", id="missing"),
    ], error=True)
    assert read()["clips"] == active["clips"]
    reply = tool(client, "propose_sequence", revision=active["revision"], shots=[
        dict(card="Next", frames=60), dict(assetId="overview", frames=60, beat="Overview"),
    ])
    assert json.loads(reply)["status"] == "pending_review"
    tool(client, "request_action", revision=read()["revision"], action="undo", error=True)
    final = read()
    assert final["pendingReview"] and final["revision"] == active["revision"]
    print("Native MCP passed at revision", cut["revision"])


def main():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)/"demo"
        sample(root)
        config = root.parent/"config"
        config.mkdir()
        cached_speech(root, config)
        original = json.loads((root/"project.json").read_bytes())
        library = root.parent/"Shared"
        library.mkdir()
        (config/"settings.json").write_text(json.dumps({"globalAssetsDirectory": str(library.resolve())}))
        check_access(root, config)
        saved = (root/"project.json").read_bytes()
        assert json.loads(saved) == original
        (config/"mcp-access").write_text("always")
        with editor(root, config) as (client, session, command):
            check(client, session, command, root, config)
        if APP:
            launch_services(root, config, library)
        assert (root/"project.json").read_bytes() == saved


if __name__ == "__main__":
    if os.name == "nt" and sys.argv[1:2] == ["--menu-probe"]:
        check_windows_menu(sys.argv[2])
    else:
        main()
