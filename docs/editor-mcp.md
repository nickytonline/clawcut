# Editor MCP

Draft · December 20, 2026 · macOS first

## Goal

Let someone use OpenClaw or a local MCP client to work on the cut they see in Clawcut. For example, “Add a three-second opening title that says Demo” should produce an editable title card for review. The person can dismiss it, apply it, or undo it after applying.

## Scope

Clawcut must be running with a saved project open. The live editor owns the cut, including unsaved edits and undo history. Clients cannot list projects, supply a project path, open another project, or approve their own requests.

When the app is closed, the adapter should tell the person to start Clawcut. When no project is open, tools should ask them to open one. A future headless mode could accept an explicit folder, but would need its own rules for exclusive access, review, recovery, and saving.

## How clients connect

- Start the broker endpoint with Electron and close it on quit. Each local client launches `node /absolute/path/to/clawcut/desktop/mcp-stdio.mjs` and speaks MCP over standard input and output. The adapter connects to a private Unix socket owned by the account running Clawcut. No separate sign-in or network listener is needed.
- Treat processes running as that account as trusted readers of project metadata. Keep host paths, media bytes, and credentials out of tool responses. Explain that an external client controls where it sends returned text.
- Automatically expose the same editor operations to OpenClaw through its authenticated OpenShell bridge. Preserve the current turn’s approved context and permissions. Keep the host project and socket outside the sandbox.

## First tools

| Tool               | Expected behavior                                                                                                                                      |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `get_editor_state` | Return the current revision, frame rate, timeline, playhead, selection, asset metadata, notes, and markers within the caller’s scope.                  |
| `propose_edits`    | Validate a batch of edits such as adding a card, placing an asset, splitting a clip, or changing a fade. Apply an approved batch as one undoable edit. |
| `request_action`   | Ask the person to confirm an editor command such as seeking, importing through the native picker, or exporting.                                        |

Expose composable editor operations so agents can combine them into workflows. A title card uses the existing timeline primitive. Generated media becomes a new asset and leaves the source intact.

## Acceptance checks

1. Connect a real stdio client to an existing project. Confirm that unsaved changes appear and no host paths are returned.
2. Propose the opening card. Verify that `pending_review` leaves the cut unchanged. Dismiss, propose again, apply, then undo and compare with the original cut.
3. Edit the cut or switch projects between reading and proposing, and again while review is pending. Reject stale requests and prevent approval against a different cut. Require a fresh read.
4. Verify that a different ordinary macOS account cannot connect. Check the closed-app and no-project messages.
5. Repeat the title request from OpenClaw without manually configuring MCP. Verify review and undo, and confirm that a discussion alone triggers no edit.

## Prototype status

The local stdio prototype has read a live cut and rejected an incorrect revision. The next milestone is to verify the full title-card review cycle and project switching, then connect and test OpenClaw’s tool discovery through the existing broker.
