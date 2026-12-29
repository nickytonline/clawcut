"""Exercise a real window and its stdio client against disposable local media."""
import json
from pathlib import Path
from uuid import UUID
import subprocess
import sys
import tempfile
import time

from .studio_project import sample


def call(client, method, **params):
    raw = dict(jsonrpc="2.0", id=1, method=method, params=params)
    client.stdin.write(json.dumps(raw)+"\n")
    client.stdin.flush()
    reply = json.loads(client.stdout.readline())
    return reply["result"]


def tool(client, name, *, error=False, **args):
    response = call(client, "tools/call", name=name, arguments=args)
    assert response["isError"] == error, response
    return response["content"][0]["text"]


def wait_frame(session, key):
    for _ in range(200):
        if (session/f"{key}.rgba").is_file():
            return
        time.sleep(.025)
    raise TimeoutError(key)


def check(client, session, command):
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
    with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as other:
        tool(other, "request_action", revision=revision, action="play", error=True)
        assert json.loads(tool(other, "get_editor_state"))["revision"] == revision
        tool(client, "propose_edits", revision=revision, edits=[
            dict(op="card", text="Weekly results", position="start", frames=60)])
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
    wait_frame(session, "5-200")
    cut = read()
    assert cut["playhead"] == 200 and cut["notes"][0]["at"] == 80 and len(cut["clips"]) == 5
    act("select", clipId="clip-overview")
    tool(client, "request_action", revision=cut["revision"], action="undo", error=True)
    active = read()
    assert active["selected"] == "clip-overview" and not active["pendingReview"]
    tool(client, "propose_edits", revision=active["revision"], edits=[
        dict(op="portrait", portrait=True), dict(op="remove", id="missing"),
    ], error=True)
    assert read() == active
    reply = tool(client, "propose_sequence", revision=active["revision"], shots=[
        dict(card="Next", frames=60), dict(assetId="overview", frames=60, beat="Overview"),
    ])
    assert json.loads(reply)["status"] == "pending_review"
    tool(client, "request_action", revision=read()["revision"], action="undo", error=True)
    assert read() == {**active, "pendingReview": True}
    print("Native MCP passed at revision", cut["revision"])


def main():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)/"demo"
        sample(root)
        original = (root/"project.json").read_bytes()
        with subprocess.Popen([sys.executable, "-m", "backend.studio", root, "--connect", "--direct"],
                              text=True, stdout=subprocess.PIPE) as window:
            command = json.loads(window.stdout.readline().removeprefix("MCP command "))
            session = Path(command[-1])
            try:
                with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                      text=True) as client:
                    check(client, session, command)
                    client.stdin.close()
                    assert client.wait(timeout=5) == 0
            finally:
                if session.exists():
                    (session/"quit").touch()
                assert window.wait(timeout=10) == 0
        assert (root/"project.json").read_bytes() == original


if __name__ == "__main__":
    main()
