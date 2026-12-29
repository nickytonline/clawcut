# Clawcut Blood port handoff

Continue on [feat/blood-port](https://github.com/nickytonline/clawcut/tree/feat/blood-port) in [draft PR #124](https://github.com/nickytonline/clawcut/pull/124). The goal is a native Blood editor and MCP server, with no Electron dependency. Keep the existing app available as a behavior reference during the migration. Read the [PRD](PRD.md#native-migration) and use the [native setup and smoke test](desktop.md#blood-editor-preview) with a disposable project. The packaged app and its CI still exercise Electron.

## Resume after the rebase

The branch was rebased onto `origin/main` at `38ebfc2` on December 29, 2026. The conflict in `desktop/editor-mcp.mjs` was resolved by keeping both the Blood timeline snapshot and the new review scope, along with the assembly instructions. The desktop build passed. The focused desktop MCP suite passed 51 tests with one skip.

At the rebase checkpoint, the native contract check failed on `review_cuts`: the reference accepted an omitted `clipId` and optional `includeEdges`, while the native server required one clip. The initial recording and full-suite results predate this change. [Rebuild the native window](desktop.md#run-a-disposable-sample) before running `mise exec -- node --test tests/studio-contract.mjs` to check the current checkout.

Verify pause review even when the contract passes. Compare [the reference scan](../desktop/review-cuts.mjs) and [shared review scope](../src/model.ts) with [native pause review](../blood/studio/src/pauses.blood). Respect explicit targets, otherwise review the selection or the whole timeline when nothing is selected. Seeking alone should not select a clip. Check absolute timeline positions, linked sound, optional edge trims and single-step undo. After code changes, rerun both MCP suites, the native smoke test and full checks.

## Implementation map

| Area | Implementation | What to check next |
| --- | --- | --- |
| Native UI | [Window loop](../blood/studio/src/window.blood), [actions and history](../blood/studio/src/main.blood), [panels](../blood/studio/src/panels.blood), [menus](../blood/studio/src/menu.blood) | Compare the same project on both builds at the same scale. Check typography, asset actions, menus, keyboard focus, resizing, timeline drag and drop, multiselect and scrubbing. |
| Projects and media | [Project snapshots](../blood/studio/src/project.blood), [preview](../blood/preview/src/main.blood), [broker](../backend/studio.py) | Move launch, file operations, thumbnails, card artwork, audio monitoring and export from Python to Blood. Retain project isolation and FFmpeg. Compare frames, sound, cancellation and save/reopen. |
| External MCP | [Blood server](../blood/studio/src/server.blood), [dispatch](../blood/studio/src/mcp.blood), [events](../blood/studio/src/events.blood), [review](../blood/studio/src/review.blood) | Exercise each tool through a real client. Cover failures, concurrent connections, cancellation, long jobs and idle notifications on Windows. |
| Agent and services | [Panel](../blood/studio/src/agent.blood), [OpenClaw host](../desktop/studio-agent.mjs), [domain services](../desktop/studio-services.mjs) | The native UI is Blood. Node still hosts OpenClaw, transcription scheduling, skills and sandboxed rendering. Keep OpenShell, explicit sharing, review and undo guarantees while migrating. |
| Transcript storage | [Blood SQLite worker](../blood/transcripts/src/main.blood), [host adapter](../desktop/studio-transcripts.mjs), [cache checks](desktop.md#native-transcript-cache) | The native editor uses Blood for timed words and recording hashes. Keep the Electron worker as the compatibility reference. Verify live recognition, permissions and shutdown in the native editor on Windows and Linux before release. |
| Distribution | [Build instructions](desktop.md#blood-editor-preview) | Replace the packaged entry point, then retire Electron, React, preload and legacy adapters. Test native installers on macOS, Windows and Linux. |

## What the evidence covers

- On macOS arm64 the native editor opens a real window. UI actions run in process. External clients spawn the same executable in stdio mode and exchange requests with the live window through a private session directory. The native server runs without Electron or a Go relay.
- After building, run `mise exec -- node --test tests/studio-contract.mjs`. This compares all 25 advertised tool definitions against the reference and probes the native binary with an empty PATH. Matching schemas alone do not establish behavioral parity.
- Run `.venv/bin/python -m tests.studio_smoke` from a graphical terminal with the model files built. This exercises real clients, stale writes, history, media, subscriptions, review and project switching. Run `blood --frozen test` inside `blood` for focused behavior. Follow the repository checks before pushing.
- Local spot checks covered a synthetic OpenClaw conversation, seek frames and isolated OpenShell render jobs. Verify full render approval and retry, transcript sharing, web permissions, export, device audio sync and cross-platform behavior before release.
- The SQLite branch and [pause review #131](https://github.com/nickytonline/clawcut/pull/131) both target `feat/blood-port`. On macOS arm64, the combined build passed the native contract and window tests. Development Electron and a temporary combined Blood build read the same cached phrase at frame 36. The test dispatched the native transcript permission action and verified that MCP reads failed before permission and after revocation. The regular window smoke test restores an unused take from an older cache without Whisper and checks that the text stays private.
- Keep the PR in draft. Use short descriptions and synthetic footage with real OpenCode shell input and output. Keep private session paths, account details and user media out of captures.

## Initial checkpoint

Before the rebase on macOS arm64, the local checks passed with 31 Blood tests, 896 Vitest passes and two skips, 64 Python tests and 139 selected conversation checks. The standalone contract check and two-client native smoke test also passed. OpenCode added a 60-frame title to a synthetic 360-frame timeline and read back 420 frames.

The thumbnail regression is fixed. A disposable run of `origin/main` at `08bb435` created the default Global assets folder, moved one video and kept three clips. The port now keeps the same `timelineOnly` source in project snapshots. The regression test clicks the Blood control in a test scene and verifies undo, redo and reopen. The file broker has separate tests.

After pause review, run a full-window round trip. Use the same disposable project in both editors, move and copy in both directions, reopen the saved copy, then compare the exported frames. Verify failure recovery with an offline library. Keep the app and MCP on the same editing path throughout the migration.
