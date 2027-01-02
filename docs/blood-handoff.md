# Clawcut Blood port handoff

The current trial is [#165](https://github.com/nickytonline/clawcut/pull/165) on `feat/blood-integration`. Keep it in draft for hands-on testing. The [migration requirements](PRD.md#native-migration) call for a standalone native editor. Electron remains the default package and the compatibility reference. Keep both available until a separate decision after the trial.

## Where to resume

1. Check the working tree and the actual head of #165. Branch from the latest trial head and target the trial branch for reviewed fixes. The original port PRs through #134 already landed in `main`.
2. Choose a [trial build](desktop.md#choose-a-trial-build) or start `mise run dev:blood` and `mise run dev:electron` after [desktop setup](../README.md#desktop-setup). Use separate copies of the same disposable version 1 project. Keep profile data, client session commands and private media out of reports.
3. Compare both editors at the same display scale and theme. Check drop positions, text selection, focus return, disabled controls, playback and scrubbing around cuts. Reproduce smaller control issues in a Blood scene before reporting a framework gap. Follow the [Blood UI skill](../.agents/skills/blood-ui/SKILL.md).
4. Exercise the [native client](desktop.md#verify-the-native-client) and [built-in Agent](desktop.md#ask-openclaw-from-the-native-panel). Check review, decline, undo, cancellation, failed requests and project switching. The built-in Agent supports reviewed Media assembly, read-only local clip inspection, [single-clip picture edits](../blood/studio/src/agent_visual.blood), [still animation into Media](../blood/studio/src/agent_animation.blood), [generated scenes](../blood/studio/src/agent_scenes.blood) and [web requests](../blood/studio/src/agent_web.blood) with scoped permissions and reviewed imports. Check [model-assisted web requests](../blood/studio/src/agent_research.blood) with a literal command, an informational question, a storyboard and a direct video request.
5. Check [private sites](desktop.md#private-sites-in-blood) with a disposable server. Verify no GET before approval, a fresh decision for a one-shot redirect, revocation and isolation in both MCP modes. The [address checks](../blood/studio/src/site_check.blood), [device permissions](../blood/studio/src/site_grants.blood) and [OpenShell policy](../blood/studio/src/site_policy.blood) are separate from public domain rules. See the [scene tests](../blood/studio/src/agent_site_test.blood) and [worker contracts](../tests/studio-contract.mjs).
6. Verify [project diagnostics](#project-diagnostics), [connectivity checks](desktop.md#check-network-access-in-blood) and [skill drafting](desktop.md#draft-a-project-skill) with a disposable project. Provider testing and Metal camera rendering still need parity work.

### Comparing the workspace

Use the [migration criteria](PRD.md#native-migration) for each workflow. Record the Electron `main` revision, Blood build, platform, project, state and test method. Keep evidence from simulated input, assistive technology, packaged builds and hands-on use separate. Recheck the same state after cancel, undo, reopening and a project switch where applicable.

The January 1 comparison used Electron `57d69aa` and a native development build on macOS arm64. The disposable version 1 project had a 45-frame still, a 30-frame title and three notes, including a range and a clip link. The initial 1400 × 900 captures exposed differences in the Assets footer and the initial Agent composer. The native capture included a 32-point title bar, used a 2× surface and still showed **Preparing preview**. Use it for control discovery only. For a visual comparison, wait for the same picture and thumbnails, exclude system chrome and match the content area at the same scale.

- Preserve the host window controls. Count missing commands, incorrect active states and extra navigation as defects even when the same edit is possible elsewhere.
- Project views use checked radio semantics because Blood 0.0.30 lacks tab roles. Verify the selected view, open-note count, arrow navigation and focus return. Keep the role difference open for screen-reader testing.
- Check **Transcript** from Assets and the project menu, search and jump, loading timestamped text, marker editing, preview captions and caption export independently. Successful speech indexing or MCP search covers only part of this workflow.
- Compare the initial Agent view with the same model and connection state. Check typing, history, context, prompts, attachments, suggestions and the model picker without a preliminary navigation step.

At 1050 × 700, Electron `dfd94e2` on macOS arm64 and Blood on Linux arm64 (Xvfb) allowed an Agent width of 264 to 428 points with Project at 272. Expanding Project to 370 limited Agent to 330; resetting Project restored 428. In all three docks the tallest visible timeline was 336 points. The [workspace](../blood/studio/src/workspace.blood) keeps the preferred height (240 to 470) while limiting the visible timeline to 48% of the content height.

For the shortest Agent panel, dock it above the timeline and maximize timeline height. Check the discussion and the message area separately with the wheel and keyboard. With **Send without asking** off, attach an asset and include media names for one request. Verify the destination, Tab from **Cancel** to **Send once**, then press Escape. The draft, attachment and sharing choice should survive. The Linux check used a simulated subscription catalog with a 128-character model name and no external network.

### OpenAI API and ChatGPT

Electron `dfd94e2` on macOS arm64 exposed **OpenAI API · gpt-4.1-mini** in the composer with no connected account. Selecting it saved `@openai`, displayed **OpenAI (API billing)** and opened the OpenAI tab on **Manage models**. Blood on Linux arm64 (Xvfb) matched those interactions. Check the [API choice and disclosure](../blood/studio/src/openai_test.blood), separate transcript permission, missing key, cancellation and return to Ollama with the same draft.

The Linux transport check used a simulated Gateway and an isolated HTTPS server with curl 8.14.1. It covered a second turn, a changed device choice, a redirect, a stalled request and retry. No paid request ran. Live API billing, signed-in subscriptions, Windows transport and macOS transport still need verification. The native composer currently lists the active catalog and the fixed API choice. Compare simultaneous access to all connected catalogs with Electron.

### Earlier checkpoints through #137

The base `feat/blood-port` includes `origin/main` through `38ebfc2`, [pause review #131](https://github.com/nickytonline/clawcut/pull/131) and the [SQLite cache #132](https://github.com/nickytonline/clawcut/pull/132). The following PRs build on each other in order. The last row includes all five changes.

| PR                                                       | Branch                        | Change                                                                                                        |
| -------------------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------- |
| [#133](https://github.com/nickytonline/clawcut/pull/133) | `fix/blood-cancel-pause-scan` | Cancel a pause scan from the window or its initiating MCP connection.                                         |
| [#134](https://github.com/nickytonline/clawcut/pull/134) | `feat/blood-play-next`        | Play proposed cuts in sequence and stop between cuts.                                                         |
| [#135](https://github.com/nickytonline/clawcut/pull/135) | `feat/blood-projects`         | New, Open, Save, Save a copy, unsaved changes, two-second autosave and device preferences.                    |
| [#136](https://github.com/nickytonline/clawcut/pull/136) | `feat/blood-workspace`        | Resize panels, move the Agent panel, revisit chats and preview or undo the restoration of a cut.              |
| [#137](https://github.com/nickytonline/clawcut/pull/137) | `feat/blood-media`            | Configure MP4 exports and captions, mix up to 500 preview cues and check the native executable in desktop CI. |

### Native MCP setup and access

[Connect an agent](desktop.md#verify-the-native-client) now has [client guides](../blood/studio/src/guides.blood), **Tools** and **Access**. The [settings actions](../blood/studio/src/setup.blood) keep the private command, device choices and project paths out of project snapshots and client state. The window skips settings during diagnostic capture.

Before the fix, `--direct` reapplied the grant on every project switch. A second client could edit the new project immediately. **This session** and `--direct` now expire on switch. **Always allow** persists on this device. Transcript sharing has its own default and folder overrides. See the [scene tests](../blood/studio/src/setup_test.blood) and [two-client checks](../tests/studio_smoke.py).

On macOS arm64, development Electron and Blood opened the same Flight analytics project. Electron showed the client guides and switched between **This session** and **Review**. The standard Blood smoke test used disposable preferences and cached speech. A separate temporary Blood build dispatched UI actions while two live clients verified grants, revocation and reopening a folder. It checked the generated Codex arguments without writing the private command to the system clipboard. No live model was used.

Local checks passed: `npm run check`, `npm test` (74 Blood, 932 Vitest with two skipped, 73 Python), `npm run test:conversation`, `npm run test:mcp`, the Electron stdio client test, the isolated native 25-tool contract and the graphical smoke test with dummy audio. Windows and Linux still need verification on this branch.

### Verification at `9e36649`

On macOS arm64, `npm run check`, `npm test` (69 Blood, 932 Vitest with two skipped, 73 Python), `npm run test:conversation`, the isolated 25-tool contract and the live two-client window test passed. The window test exported a synthetic title. FFprobe reported 60 frames at 1920×1080 and 30 fps.

Blood autosaved a marker, development Electron reopened the same project and autosaved another, and Blood reopened both markers on the original 360-frame timeline. Both saves took about two seconds. The same sample exposed the three Agent dock positions and 1080p, 1440p and 4K exports at 30 or 60 fps. Audio tests used a dummy output. This round did not exercise a live model.

### Pause review checks

The `review_cuts` contract mismatch is fixed. [Native pause review](../blood/studio/src/pauses.blood) follows the [shared review scope](../src/model.ts) and [reference scan](../desktop/review-cuts.mjs). An explicit `clipId` takes priority. Otherwise the editor scans the selection, or the whole video timeline when nothing is selected. Seeking preserves the selection. `includeEdges` adds quiet starts and ends. See [MCP pause review](editor-mcp.md#review-pauses) for the confirmation protocol.

In the Blood window, choose **Review cuts → Find pauses**. Shift-click videos to change the selection or press Escape to clear it. Check **Play proposal**, **Original** and **Removed only** with nearby cuts, kept pauses and linked sound. Changing a decision or opening the exit confirmation invalidates outstanding approvals.

**Cancel a running scan** is fixed. The [stdio connection](../blood/studio/src/events.blood) reads cancellation while waiting for `review_cuts`. The [window](../blood/studio/src/jobs.blood) also accepts **Cancel scan** and Escape for timeline, Agent and MCP scans. The [media broker](../backend/studio.py) stops the active probe or decode. Retry uses a new job ID.

The [native smoke test](../tests/studio_smoke.py) cancels a scan with eight eligible recordings. Check that a mismatched ID or a second connection cannot cancel it, `ping` stays responsive, the timeline and revision stay unchanged, and an immediate retry offers the requested take. The [Blood tests](../blood/studio/src/jobs.blood) also exercise a late result.

**Play next** is off when a review opens. **Play all from start** enables it and starts with the first proposal. The [transport](../blood/studio/src/monitor.blood) holds the last frame for 700 ms before playing the next proposal or removed passage. **Original** and explicit MCP play requests stop after one example. Compare the [reference transitions](../src/cut-review.ts) and [tests](../src/cut-review.test.ts).

To check the [native dialog](../blood/studio/src/review.blood), switch **Play next** off while **Next cut** is visible. Check that the same cut stays selected. Try **Stop**, a changed decision, closing the review, and a missing source or audio device. Playback should stop without applying the draft. Verify device sync and playback recovery on Windows and Linux.

## Blood UI support

The [editor](../blood/workspace.blood), [development watcher](../desktop/watcher/workspace.blood) and [Electron MCP adapter](../cmd/blood-mcp/package.blood) pin Blood 0.0.30. Recheck the [UI platform notes](https://github.com/anomalyco/blood/blob/v0.0.30/pkg/ui/README.md) and current host behavior before relying on the earlier findings below.

| Platform and feature       | What works today                                                                                 | What still needs a framework change or verification                                                                                                                                                                                                                                                                                                         |
| -------------------------- | ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Application menus          | [AppKit](../blood/studio/menu.m) and [Win32](../blood/studio/menu_win.c) use Blood’s window handles. The [Linux menu bar](../blood/studio/src/linux_menu.blood) uses the editor scene. All three share [editor actions and availability checks](../blood/studio/src/application_menu.blood) and keep the project menu. | [Blood #4132](https://github.com/anomalyco/blood/issues/4132) tracks framework support. Check remapped shortcuts and focus changes on a real desktop. |
| Folder and file selection  | Native helpers use AppKit, GTK 3 or Windows Forms. Opening by path and MCP switching skip the picker. | [Linux #171](https://github.com/anomalyco/blood/issues/171): `ui.desktop` returns `Unsupported` on the pin. [Windows #214](https://github.com/anomalyco/blood/issues/214): inline assembly in the `desktop_win.c` header chain blocked the Windows build. Verify [the 0.0.30 fix](https://github.com/anomalyco/blood/pull/13413) on a Windows runner before changing helpers. |
| Linux horizontal scrolling | The [timeline](../blood/studio/src/timeline_view.blood) accepts `Wheel.dx`, Shift+wheel and Page Up/Down on the focused ruler. Shift+wheel and both page keys work under Xvfb on 0.0.30. | [#687](https://github.com/anomalyco/blood/issues/687): 0.0.30 drops X11 buttons 6/7 and the Wayland horizontal axis. A disposable Linux build with [#14407](https://github.com/anomalyco/blood/pull/14407) also panned with X11 button 7. Check direction, fractional deltas, modifiers and vertical scroll on a trackpad. |
| Linux accessibility        | Set `CLAWCUT_LINUX_ACCESSIBILITY=1` to use the optional [AT-SPI package](../blood/pkg/atspi/README.md). | [#173](https://github.com/anomalyco/blood/issues/173): the stock host disables AT-SPI. Verify Orca navigation and custom timeline controls on a physical desktop. Blood also tracks [tab roles](https://github.com/anomalyco/blood/issues/352) and [focus on unavailable controls](https://github.com/anomalyco/blood/issues/15230). |
| Wayland text input         | Ordinary keyboard entry works in fields. | [#174](https://github.com/anomalyco/blood/issues/174): 0.0.30 lacks text-input-v3 bindings. [#14269](https://github.com/anomalyco/blood/pull/14269) and [#14535](https://github.com/anomalyco/blood/pull/14535) added IME support and failure handling after 0.0.30. Test composition, candidate selection and focus loss with Fcitx5 or IBus. |

### Experimental Blood patches

The local `out/blood-ui-proposals/` bundle contains three independent patches against [Blood `c62c3ca2`](https://github.com/anomalyco/blood/commit/c62c3ca2f03f6e3f3863a8bc4bb906ecd0abfc32), a separate menu backport and a Clawcut integration example. Its `README.md` has reproduction steps. The bundle is ignored by Git and absent from fresh clones. The PRs use the released packages. Keep the pinned dependency hashes intact.

- **macOS:** The 0.0.25 backport passed 67 focused tests. A disposable Clawcut build passed its File menu action test, isolated MCP contract and live two-client smoke test on arm64. Verify clicks, keyboard shortcuts and focus changes in the integrated AppKit menu.
- **Linux:** On Ubuntu 24.04 arm64, real GTK dialogs under Xvfb passed cancellation, folder selection, file selection and a UTF-8 save destination. The Wayland and X11 handlers passed an injected event test with the Linux libraries. Verify desktop portals and physical trackpad input separately.
- **Upstream:** No submission has been made. Blood [asks contributors to use issues](https://github.com/anomalyco/blood/blob/c62c3ca2f03f6e3f3863a8bc4bb906ecd0abfc32/.github/PULL_REQUEST_TEMPLATE.md). Check [the wheel changes in #12326](https://github.com/anomalyco/blood/pull/12326) and the proposals on #173, #174 and #214 before starting overlapping work.

### Platform checks

With stock Blood 0.0.30 on Ubuntu 24.04 arm64, the Linux menu opened and cancelled Export under Xvfb and Sway (Wayland with virtual input). The checks used Alt+F, F10, arrows, Home, End, Enter, Escape and pointer selection. The live MCP client checked the playhead, clips and save state. Project bytes stayed unchanged. X11 also dismissed the menu on window blur. The [scene tests](../blood/studio/src/linux_menu_test.blood) cover both themes, focus, disabled items, outside clicks and stale project revisions.

The [AppKit test](../tests/studio-menu.m) exercises menu selection and key equivalents with simulated window focus. The [Win32 test](../tests/studio-menu-win.c) checks that Alt+F and Up highlight the last command before pressing Enter. It also covers cancellation and cleanup. The [Windows probe](../tests/studio-menu-probe.c) checks that the relocated editor is active and owns the menu opened by Alt+F before sending Up and Enter. The [stdio client](../tests/studio_smoke.py) checks that Export opens, Escape closes it and the project stays unchanged.

On a desktop, open the sample, choose **File → Export video**, cancel, then make an edit with autosave off. Press ⌘O or Ctrl+O and cancel the unsaved changes prompt. Check that the edit and undo history survive, and that reopening a project leaves a single View menu. On macOS it should retain Full Screen alongside Project logs. On Windows check F10, AltGr text entry, Shift+F10 on a clip, moving between displays and returning from another application.

For target builds use a native toolchain with the target SDK and renderer dependencies from the [desktop workflow](../.github/workflows/desktop.yml). On macOS, `--target` alone leaves Linux `pthread.h` and Windows `windows.h` unavailable. Blood can report only a missing verifiable depfile when clang fails in an external package. Ubuntu 24.04 arm64 with clang-19 and wgpu-native v29 built the same frozen workspace. The Linux host checks above used injected events on 0.0.28, 0.0.30, [dev](https://github.com/anomalyco/blood/commit/3330ac3bd) and [the scroll patch](https://github.com/anomalyco/blood/commit/faabbd896). AT-SPI was disabled in all four.

At `9e36649`, the [desktop workflow](../.github/workflows/desktop.yml) built `studio.main` and passed the isolated MCP contract on [macOS arm64](https://github.com/nickytonline/clawcut/actions/runs/52654377500/job/162947124733), [Windows x64](https://github.com/nickytonline/clawcut/actions/runs/52654377500/job/162947124881) and [Ubuntu 24.04 x64](https://github.com/nickytonline/clawcut/actions/runs/52654377500/job/162947124348). Ubuntu also passed the live two-client window test with Xvfb, software Vulkan, wgpu-native v29 and dummy audio. The Windows window still needs a graphical run. Check Wayland input, physical audio, screen readers and GPU performance on real desktops.

### Clawcut work remaining

- Compare the [resizable workspace](../blood/studio/src/workspace.blood) across display scales, narrow windows and keyboard-only navigation. [Agent panel layout](../blood/studio/src/dock_menu.blood) offers three choices and remembers the dock on this device. Panel sizes last for the window. Check the radio names and checked state with a screen reader. Verify focus restoration after closing dialogs and keyboard access to each timeline command.
- Complete the remaining [Agent settings](PRD.md#project-folder-and-agent-boundary) and built-in provider permissions. [Chat history](../blood/studio/src/agent.blood) keeps up to 20 turns per chat and five previous chats in the current window. Check the bounded discussion and outcome context in the send preview. History stays out of project snapshots and MCP state.
- Check [existing cut restoration](../blood/studio/src/joins.blood), [export settings](../blood/studio/src/export.blood), [autosave](../blood/studio/src/preferences.blood) and [local audio monitoring](../blood/studio/src/mixer.blood) with long projects. Verify timing across FFmpeg passes on real devices. Closing during encoding offers a confirmed stop and quit. Check shutdown while busy, concurrent saves and disconnects during folder switches. A comparison before atomic replacement cannot prevent an external writer from racing the replacement.
- Keep the Electron package runnable until native packaging, project isolation, visual comparisons and actual window tests pass on each supported OS.

Compare [export checks](../blood/studio/src/export_checks.blood) with `inspect` in [Electron’s media backend](../backend/media.py) on the same MP4. Test both 30 and 60 fps: a one-frame flash on the timeline can span two output frames. Blood reads FFmpeg’s frame levels and integrated loudness incrementally before publishing the version. Check that cancellation removes staging files, including when the analyzer has closed its output but is still running.

## Implementation map

| Area               | Implementation                                                                                                                                                                              | What to check next                                                                                                                                                                                                                      |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Native UI          | [Window loop](../blood/studio/src/window.blood), [actions and history](../blood/studio/src/main.blood), [panels](../blood/studio/src/panels.blood), [menus](../blood/studio/src/menu.blood) | Compare the same project on both builds at the same scale. Check typography, asset actions, menus, keyboard focus, resizing, timeline drag and drop, multiselect and scrubbing.                                                         |
| Projects and media | [Project snapshots](../blood/studio/src/project.blood), [preview](../blood/preview/src/main.blood), [broker](../blood/studio/src/broker.blood)                                                          | Check Blood launch, file operations, thumbnails, native card artwork, audio monitoring and FFmpeg export. Compare frames, sound, cancellation and save/reopen.                                     |
| External MCP       | [Blood server](../blood/studio/src/server.blood), [dispatch](../blood/studio/src/mcp.blood), [events](../blood/studio/src/events.blood), [review](../blood/studio/src/review.blood)         | Exercise each tool through a real client. Cover failures, concurrent connections, cancellation, long jobs and idle notifications on Windows.                                                                                            |
| Agent and services | [Panel](../blood/studio/src/agent.blood), [OpenClaw host](../blood/studio/src/agent_host.blood), [gateway](../blood/studio/src/gateway.blood)                                                   | Check native scheduling, sandboxed tools and provider adapters. Preserve OpenShell, explicit sharing, review and undo.                                              |
| Transcript storage | [Blood SQLite worker](../blood/transcripts/src/main.blood), [host adapter](../desktop/studio-transcripts.mjs), [cache checks](desktop.md#native-transcript-cache)                           | The native editor uses Blood for timed words and recording hashes. Keep the Electron worker as the compatibility reference. Verify live recognition, permissions and shutdown in the native editor on Windows and Linux before release. |
| Distribution       | [Build instructions](desktop.md#blood-editor-preview)                                                                                                                                       | Check the separate Blood and Electron downloads. Test installation, preferences, media tools and display support on macOS, Windows and Linux.                                                                                         |

### Drafting a project skill

Use the [review tests](../blood/studio/src/skill_draft_test.blood) to check both themes, cancellation and a retry after the skill list changes. The [draft and approval](../blood/studio/src/skill_draft.blood) belong to one turn. Compare the reviewed steps with `skills/<name>/SKILL.md` after saving. Run the [broker contracts](../tests/studio-contract.mjs) to check copied projects, stale approvals, duplicate names and separate MCP sharing.

### Project diagnostics

[Project logs](desktop.md#project-logs-in-blood) uses two tabs in the native settings dialog. The [window](../blood/studio/src/window.blood) starts and retires the [log reader](../blood/studio/src/sandbox_log.blood) with the verified Agent sandbox. Check cancellation and replacement with the [manual isolation check](../blood/studio/src/isolation.blood). A matching denial needs a complete policy record from the current sandbox, for the generated host and within the check interval.

Use a synthetic prompt to exercise [export and cancellation](../blood/studio/src/log_actions.blood). Confirm it appears only in a reviewed private export. Ordinary event copies and JSONL archives must omit private text. Check both [the rendered dialog](../blood/studio/src/raw_log_test.blood) and the [web worker contract](../tests/studio-contract.mjs), including the separation between private Agent replies and MCP errors.

For [model-requested checks](../blood/studio/src/connectivity.blood), compare an ordinary answer, an isolation check and a named site. Verify the [Gateway](../blood/studio/src/gateway.blood) accepts a single authorized call without arguments. Test denial, cancellation and a new question while the first check is pending. Verify that the [worker](../blood/studio/src/web_task.blood) restricts the request to `HEAD /` on the original public host. Use [scene tests](../blood/studio/src/connectivity_test.blood) for stale turns and late replies.

## SQLite cache

The [Blood scheduler](../blood/studio/src/scheduler.blood) schedules transcription. Check sharing permissions before reading cached text. The Blood worker opens `clawcut.sqlite` with `bsqlite` and closes it after each request so other editors can read and write. Electron retains its [Node worker](../desktop/transcript-db.mjs). Project manifests remain version 1 JSON.

Use the [worker tests](../desktop/studio-transcripts.test.mjs), [recording hash tests](../desktop/recording-hashes.test.mjs) and [transcription tests](../desktop/transcription.test.mjs) to check both stores against disposable databases. They cover older caches without `recordings`, concurrent writers, lock timeouts, damage, shutdown, transcript reuse and the 10,000-recording limit. All eight worker tests passed on [Windows and Ubuntu CI](https://github.com/nickytonline/clawcut/actions/runs/52618487901). The [Ubuntu window check](#platform-checks) restores a cached transcript. Live recognition and permission changes still need desktop testing on both platforms.

### Multi-pass export

On macOS and Linux the [encoder](../blood/studio/src/encoder.blood) connects successive FFmpeg picture batches to one FFmpeg encoder with a pipe. The serial worker keeps the writer open between batches. Only the encoder inherits the reader. Windows uses Blood’s managed stdio handles. The [native contract](../tests/studio-contract.mjs) checks the 25th and 26th pictures across the batch boundary with the software encoder.

For performance comparisons, use separate copies of the same project, encoder and FFmpeg build. Time encoding and output inspection separately. Compare decoded frames and audio samples alongside container metadata. Exercise cancellation with a blocked writer and retry in the same project. Confirm that no child process, staging directory or extra export version survives a failed run.

## What the evidence covers

- On macOS arm64 the native editor opens a real window. UI actions run in process. External clients spawn the same executable in stdio mode and exchange requests with the live window through a private session directory. The native server runs without Electron or a Go relay.
- After building, run `mise exec -- node --test tests/studio-contract.mjs`. This compares all 25 advertised tool definitions against the reference and probes the native binary with an empty PATH. Matching schemas alone do not establish behavioral parity.
- Run `.venv/bin/python -m tests.studio_smoke` from a graphical terminal with the model files built. This exercises real clients, stale writes, history, media, subscriptions, review and project switching. Run `blood --frozen test` inside `blood` for focused behavior. Follow the repository checks before pushing.
- Local spot checks covered a synthetic OpenClaw conversation, seek frames and isolated OpenShell render jobs. Verify full render approval and retry, transcript sharing, web permissions, export, device audio sync and cross-platform behavior before release.
- On macOS arm64 the combined build passed `npm run check`, `npm test` (41 Blood, 932 Vitest with two skips, 65 Python), the native contract and the two-client window test. Development Electron and a temporary Blood build read the same cached phrase at frame 36. The test dispatched the native transcript permission action and verified that MCP reads failed before permission and after revocation.
- In a standard macOS arm64 Blood window, local Whisper transcribed a four-second synthetic recording. All ten words were restored after restarting without the checkpoint. The saved project and revision stayed unchanged. The regular smoke test restores an unused take from an older cache and checks that the text stays private.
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
