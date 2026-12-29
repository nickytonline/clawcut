# Clawcut Blood port handoff

Continue on [feat/blood-port](https://github.com/nickytonline/clawcut/tree/feat/blood-port) in [draft PR #124](https://github.com/nickytonline/clawcut/pull/124). The goal is a native Blood editor and MCP server, with no Electron dependency. Keep the existing app available as a behavior reference during the migration. Read the [PRD](PRD.md#native-migration) and use the [native setup and smoke test](desktop.md#blood-editor-preview) with a disposable project. The packaged app and its CI still exercise Electron.

## Resume after the rebase

The branch was rebased onto `origin/main` at `38ebfc2` on December 29, 2026. The conflict in `desktop/editor-mcp.mjs` was resolved by keeping both the Blood timeline snapshot and the new review scope, along with the assembly instructions.

The `review_cuts` contract mismatch is fixed. [Native pause review](../blood/studio/src/pauses.blood) follows the [shared review scope](../src/model.ts) and [reference scan](../desktop/review-cuts.mjs). An explicit `clipId` takes priority. Otherwise the editor scans the selection, or the whole video timeline when nothing is selected. Seeking preserves the selection. `includeEdges` adds quiet starts and ends. See [MCP pause review](editor-mcp.md#review-pauses) for the confirmation protocol.

In the Blood window, choose **Review cuts → Find pauses**. Shift-click videos to change the selection or press Escape to clear it. Check **Play proposal**, **Original** and **Removed only** with nearby cuts, kept pauses and linked sound. Changing a decision or opening the exit confirmation invalidates outstanding approvals. The native dialog supports manual navigation; continuous review and cancelling a scan during media analysis remain open.

## Implementation map

| Area | Implementation | What to check next |
| --- | --- | --- |
| Native UI | [Window loop](../blood/studio/src/window.blood), [actions and history](../blood/studio/src/main.blood), [panels](../blood/studio/src/panels.blood), [menus](../blood/studio/src/menu.blood) | Compare the same project on both builds at the same scale. Check typography, asset actions, menus, keyboard focus, resizing, timeline drag and drop, multiselect and scrubbing. |
| Projects and media | [Project snapshots](../blood/studio/src/project.blood), [preview](../blood/preview/src/main.blood), [broker](../backend/studio.py) | Move launch, file operations, thumbnails, card artwork, audio monitoring and export from Python to Blood. Retain project isolation and FFmpeg. Compare frames, sound, cancellation and save/reopen. |
| External MCP | [Blood server](../blood/studio/src/server.blood), [dispatch](../blood/studio/src/mcp.blood), [events](../blood/studio/src/events.blood), [review](../blood/studio/src/review.blood) | Exercise each tool through a real client. Cover failures, concurrent connections, cancellation, long jobs and idle notifications on Windows. |
| Agent and services | [Panel](../blood/studio/src/agent.blood), [OpenClaw host](../desktop/studio-agent.mjs), [domain services](../desktop/studio-services.mjs) | The native UI is Blood. Node still hosts OpenClaw, transcription scheduling, skills and sandboxed rendering. Keep OpenShell, explicit sharing, review and undo guarantees while migrating. |
| Transcript storage | [Blood SQLite worker](../blood/transcripts/src/main.blood), [host adapter](../desktop/studio-transcripts.mjs), [cache checks](desktop.md#native-transcript-cache) | The native editor uses Blood for timed words and recording hashes. Keep the Electron worker as the compatibility reference. Verify live recognition, permissions and shutdown in the native editor on Windows and Linux before release. |
| Distribution | [Build instructions](desktop.md#blood-editor-preview) | Replace the packaged entry point, then retire Electron, React, preload and legacy adapters. Test native installers on macOS, Windows and Linux. |

## SQLite migration (required follow-up)

Port the host transcript and recording cache to Blood after pause review. The native window currently reaches `clawcut.sqlite` through [studio services](../desktop/studio-services.mjs), the [Node store](../desktop/transcript-store.mjs) and its [SQLite worker](../desktop/transcript-db.mjs). Blood 0.0.25 includes `bsqlite` and the `sql.sqlite` adapter. Keep database work off the UI thread and behind the host broker.

- Open a disposable copy of an existing database and preserve the `speech` and `recordings` schemas, including older caches without `recordings`. Verify reads and writes in both directions with SQLite, restart recovery, transcript reuse after edits and the 10,000-recording limit.
- Preserve private file permissions, bounded lock waits and recovery from corrupt or unavailable caches. Keep names and paths out of SQL and keep transcript sharing opt-in. Test contention and shutdown on macOS, Linux and Windows before replacing the Node worker.
- Use [recording hash tests](../desktop/recording-hashes.test.mjs) and [transcription tests](../desktop/transcription.test.mjs) as compatibility cases. Project manifests remain version 1 JSON.

## What the evidence covers

- On macOS arm64 the native editor opens a real window. UI actions run in process. External clients spawn the same executable in stdio mode and exchange requests with the live window through a private session directory. The native server runs without Electron or a Go relay.
- After building, run `mise exec -- node --test tests/studio-contract.mjs`. This compares all 25 advertised tool definitions against the reference and probes the native binary with an empty PATH. Matching schemas alone do not establish behavioral parity.
- Run `.venv/bin/python -m tests.studio_smoke` from a graphical terminal with the model files built. This exercises real clients, stale writes, history, media, subscriptions, review and project switching. Run `blood --frozen test` inside `blood` for focused behavior. Follow the repository checks before pushing.
- Local spot checks covered a synthetic OpenClaw conversation, seek frames and isolated OpenShell render jobs. Verify full render approval and retry, transcript sharing, web permissions, export, device audio sync and cross-platform behavior before release.
- The SQLite branch and [pause review #131](https://github.com/nickytonline/clawcut/pull/131) both target `feat/blood-port`. On macOS arm64, the combined build passed the native contract and window tests. Development Electron and a temporary combined Blood build read the same cached phrase at frame 36. The test dispatched the native transcript permission action and verified that MCP reads failed before permission and after revocation. The regular window smoke test restores an unused take from an older cache without Whisper and checks that the text stays private.
- Keep the PR in draft. Use short descriptions and synthetic footage with real OpenCode shell input and output. Keep private session paths, account details and user media out of captures.

## Verification after pause review

On macOS arm64 with Blood 0.0.25, `npm run check` and `npm test` passed (40 Blood, 922 Vitest with two skips, 65 Python). The native contract and two-client window smoke test passed, including stale selections, cancellation and replay of forms, linked audio, edge trims and one-step undo. The desktop MCP and conversation suites passed. The native Agent host tests used a simulated planner for the longer requests.

The following were disposable full-window comparisons on macOS arm64. Use [the sample setup](desktop.md#run-a-disposable-sample) with separate settings and a private Global assets directory. The library and local Agent checks used a temporary Blood build that dispatched typed UI actions. The MCP and export checks used the standard native executable and the development Electron window.

- Move and copy media in both directions. Check that a moved source stays `timelineOnly` while in use. Reopen the Blood save in Electron by placing a copy of the saved manifest at `project.json` alongside a copy of the media. Open the Electron save in Blood. Both editors retained the timeline.
- Use a 120-frame recording with quiet frames 0–14, 45–74 and 105–119, then a second take starting at source frame 30. With no selection, **Find pauses** found two interior cuts. With one clip selected, the Agent also handled “Cut out the silent gaps in the selected clips” locally. With `includeEdges: true`, MCP in both editors removed 84 frames across five cuts. The two 1080p, 30 fps exports and a fresh Blood export of the Electron save matched on all 126 decoded frames and decoded PCM audio.
- Open the saved copy in Blood with the configured library offline. The export succeeded, and reopening with the library restored kept the same clips. Still verify disconnects during transfers, device playback sync, live model behavior and Windows and Linux.

## Initial checkpoint

Before the rebase on macOS arm64, the local checks passed with 31 Blood tests, 896 Vitest passes and two skips, 64 Python tests and 139 selected conversation checks. The standalone contract check and two-client native smoke test also passed. OpenCode added a 60-frame title to a synthetic 360-frame timeline and read back 420 frames.

The thumbnail regression is fixed. A disposable run of `origin/main` at `08bb435` created the default Global assets folder, moved one video and kept three clips. The port now keeps the same `timelineOnly` source in project snapshots. The regression test clicks the Blood control in a test scene and verifies undo, redo and reopen. The file broker has separate tests.
