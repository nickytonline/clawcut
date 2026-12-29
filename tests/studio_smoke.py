"""Exercise a real window and its stdio client against disposable local media."""
import json
from pathlib import Path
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


def check(client, session):
    hello = call(client, "initialize", protocolVersion="2025-06-18", capabilities={},
                 clientInfo=dict(name="smoke", version="1"))
    assert hello["serverInfo"]["name"] == "clawcut-native"
    tools = call(client, "tools/list")["tools"]
    names = {t["name"] for t in tools}
    assert {"propose_edits", "propose_sequence", "clear_annotations", "request_action"} <= names
    assert len(names) == len(tools)
    before = json.loads(tool(client, "get_editor_state"))
    assert before["revision"] == 1 and before["duration"] == 360
    assert "path" not in before["assets"][0]
    wait_frame(session, "1-0")
    tool(client, "add_title_card", revision=1, text="Weekly results", frames=60)
    wait_frame(session, "2-15")
    tool(client, "undo", revision=1, error=True)
    after = json.loads(tool(client, "get_editor_state"))
    assert after["revision"] == 2 and after["duration"] == 420
    assert after["clips"][0]["card"] == "Weekly results"
    tool(client, "undo", revision=2)
    assert json.loads(tool(client, "get_editor_state"))["clips"] == before["clips"]
    tool(client, "redo", revision=3)
    tool(client, "split_clip", revision=4, frame=90, clip="clip-overview")
    tool(client, "add_note", revision=5, frame=80, text="Keep this")
    tool(client, "seek", revision=6, frame=200)
    wait_frame(session, "6-200")
    cut = json.loads(tool(client, "get_editor_state"))
    assert cut["frame"] == 200 and cut["notes"][0]["at"] == 80 and len(cut["clips"]) == 5
    tool(client, "request_action", revision=6, action="select", clipId="clip-overview")
    active = json.loads(tool(client, "get_editor_state"))
    assert active["selected"] == "clip-overview" and not active["pendingReview"]
    tool(client, "propose_edits", revision=6, edits=[
        dict(op="portrait", portrait=True), dict(op="remove", id="missing"),
    ], error=True)
    assert json.loads(tool(client, "get_editor_state")) == active
    reply = tool(client, "propose_sequence", revision=6, shots=[
        dict(card="Next", frames=60), dict(assetId="overview", frames=60, beat="Overview"),
    ])
    assert json.loads(reply)["status"] == "pending_review"
    tool(client, "request_action", revision=6, action="approve", error=True)
    tool(client, "undo", revision=6, error=True)
    assert json.loads(tool(client, "get_editor_state")) == {**active, "pendingReview": True}
    print("Native MCP passed at revision", cut["revision"])


def main():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)/"demo"
        sample(root)
        original = (root/"project.json").read_bytes()
        with subprocess.Popen([sys.executable, "-m", "backend.studio", root, "--connect"],
                              text=True, stdout=subprocess.PIPE) as window:
            command = json.loads(window.stdout.readline().removeprefix("MCP command "))
            session = Path(command[-1])
            try:
                with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                      text=True) as client:
                    check(client, session)
                    client.stdin.close()
                    assert client.wait(timeout=5) == 0
            finally:
                if session.exists():
                    (session/"quit").touch()
                assert window.wait(timeout=10) == 0
        assert (root/"project.json").read_bytes() == original


if __name__ == "__main__":
    main()
