# Contributing to Clawcut

For the Blood port, start with the [handoff](docs/blood-handoff.md) and
[native build](docs/desktop.md#blood-editor-preview). Read the
[working agreements](AGENTS.md) and [product requirements](docs/PRD.md#native-migration)
before changing editor behavior. Keep each contribution focused. Include
a reproduction or example, the tests you ran and any checks you skipped.
Use synthetic media for tests and screenshots.

## Development

Activate mise in your shell
(`eval "$(mise activate zsh)"` for zsh) or prefix npm commands with
`mise exec --`. Clawcut and its tests use the repository's `.venv`.

### Blood port

Follow [the sample build](docs/desktop.md#run-a-disposable-sample) to open
Flight analytics with a disposable Global assets folder. Rebuild `studio.main`
after native window or MCP changes. Use [the verification commands](docs/desktop.md#verify-the-native-client)
to compare the MCP schema and exercise the live window. The graphical smoke
test and contract check run separately from `npm test`.

For a behavior change, start with identical copies of the sample in Blood
and Electron. Compare the same selection and playhead, the action, any pending
review, and the result after apply, undo and reopen. Record differences and
the OS and architecture for each run. The packaged CI artifacts still run Electron.

### Electron reference

Follow [desktop setup](README.md#desktop-setup). Run `./setup --dev` on macOS or Linux or `.\setup.ps1 -Dev` in PowerShell. See [desktop checks and artifact retention](docs/desktop.md#native-verification).

The Vite+ pre-commit hook checks staged files in `src/` and `desktop/` for
lint and formatting errors without rewriting them. `npm install` and `npm ci`
set it up automatically. Run `npm run prepare` in an existing checkout.

React Doctor reports staged findings without blocking local commits.
App checks fail on new warnings or errors compared with the base commit
of a pull request or push to main. Manual runs and runs without a usable
base check the full project and fail on any warning or error. Both npm
scripts disable telemetry and remote supply-chain checks. Review changes
to the pinned React Doctor version with a full scan.

When reviewing React Doctor findings, check who owns the data and when
the next operation may start.

- Project edits live in Zustand. Saving, dirty notifications, file pickers
  and clipboard writes often have no query to refresh. Sign-in and reload
  refresh their queries when the workflow completes.
- MCP edits and folder switches must install the new revision or listener
  before acknowledging the request. Test consecutive tool calls before
  changing synchronous updates.
- Media jobs run in order to limit worker load and allow cancellation and
  cleanup. Independent metadata reads can run concurrently. OpenShell
  validates its policy before creating a temporary folder, and its HTTP
  bridge forwards the original status and response body, including errors.

## Commands

| Command                  | Purpose                                                                  |
| ------------------------ | ------------------------------------------------------------------------ |
| `blood --frozen test` in `blood/` | Run the Blood workspace tests against the lockfile. |
| `npm run build:model` | Build the shared Blood libraries, preview worker and TypeScript model. Build `studio.main` separately for the native window. |
| `npm run dev`            | Start Electron with Vite+ hot module replacement and React Fast Refresh. |
| `npm run build:mcp`      | Rebuild the Electron MCP adapter (Blood on macOS/Linux, Go on Windows). Add `-- --production` for the staged helper. |
| `mise run mcp:check`     | Check the Go module, formatting, vet, race tests, lint and GoReleaser configuration. |
| `mise run mcp:vuln`      | Run govulncheck against the public Go vulnerability database. |
| `mise run mcp:snapshot`  | Build x64 and arm64 snapshots for all three platforms in `out/goreleaser`. Nothing is published. |
| `npm run dev:web`        | Run the browser demo with synthetic media.                               |
| `npm run build` | Package Electron and its MCP adapter under `release/`. |
| `npm start`              | Launch the packaged Electron editor without rebuilding. |
| `npm test`               | Run Blood, Vitest and Python tests with locally generated media. |
| `npm run test:tla`       | Model-check [agent review](#agent-review-model) with TLA-TS. |
| `npm run test:mcp` | Build and exercise Electron MCP, skills and subscriptions. Quit other editors first. |
| `npm run test:editor-mcp` | Test the [Electron editor MCP](docs/editor-mcp.md) with OpenShell and Ollama. |
| `npm run lint`           | Run Oxlint with the Cloudflare preset.                                   |
| `npm run check`          | Check TypeScript, lint and formatting.                                   |
| `npm run doctor -- --scope full` | Review all React Doctor findings locally. |
| `npm run doctor -- --staged` | Review only staged changes. |
| `npm run doctor:ci -- --scope changed --base origin/main` | Check for new warnings and errors against main. |
| `npm run doctor:ci -- --scope full` | Run the full blocking check locally. |
| `npm run format`         | Format the renderer and desktop sources.                                 |
| `npm run setup:openclaw` | Set up OpenShell, rebuild both images and verify sandbox startup.         |
| `npm run test:openshell` | Run the [live sandbox tests](#openshell-integration-tests).              |

## Large export checks

App checks export 498 short clips with embedded audio at 320 × 180 on Linux,
macOS and Windows when the media worker, its requirements, the large export
test or the workflow changes. Each clip starts late enough to seek. The test
runs separately from the parallel Python suite and checks FFmpeg input counts,
frame count, audio duration and cleanup. Two additional 498-clip timelines
exercise gaps and overlaps in extracted audio. The test decodes the output
to check silence and the level of overlapping tones. Timings are informational.

To run the 1080p30 version on Linux, open **Actions → App checks → Run workflow**
and select the branch. The manual run includes the usual app checks and a
separate **498-clip export (1080p30)** job. To run the tests locally, wait for
other exports and test suites to finish, then run one command at a time.

```sh
mise exec -- node desktop/python.mjs -m unittest -v tests.large_export.LargeExport.test_small
mise exec -- node desktop/python.mjs -m unittest -v tests.large_export.LargeExport.test_audio
mise exec -- node desktop/python.mjs -m unittest -v tests.large_export.LargeExport.test_1080p
```

## Transcript timing checks

`npm test` generates a short video with a tone at a known frame. It checks the
transcript and caption times against decoded export audio after a trim, a
move and a muted repeat. No model is needed for this check.

App checks run the Blood, Vitest and Python suites on Windows, Ubuntu and macOS.
On Windows, Vitest runs one file at a time because MCP tests share the account's
private pipe. Close other Clawcut instances first. Tests that create symlinks
need permission to do so (for example, Windows Developer Mode).

The separate **whisper** jobs on all three runners use the same
[spoken fixture from Whisper](https://github.com/openai/whisper/blob/31243bad24cc746f07d4c8bfdd2d974872cb1803/tests/jfk.flac).
Only the opt-in test fetches the sample and checks its SHA-256 before decoding.
CI caches the multilingual Whisper `base` checkpoint per OS. To run both tests
after [setting up Whisper](docs/editing.md#captions-and-transcripts) and the
media worker, run `mise exec -- npm run build:model`, then set
`CLAWCUT_TEST_WHISPER=1` in the environment (`$env:CLAWCUT_TEST_WHISPER='1'`
in PowerShell, `export CLAWCUT_TEST_WHISPER=1` in a POSIX shell) and run
`mise exec -- npm exec -- vp test run desktop/transcript-media.test.mjs`.
Unset the variable to restore offline defaults.

## Desktop workflow

Use `npm run dev` for Electron development. Changes under `cmd/blood-mcp`
or to Go sources, `go.mod` or `go.sum` in `cmd/clawcut-mcp` rebuild the platform adapter.
Reconnect external clients to pick up the new binary. The editor stays open.
CSS and compatible React component
edits update the open window and preserve editor state. Changes to the main
process, preload, or OpenClaw integration restart Electron. Editing
`blood/src/`, `blood/pkg/`, `src/blood.ts`, `src/model.ts`, `src/editor-tools.ts`, `src/device-settings.ts`, `src/skills.ts` or
`src/domains.ts` rebuilds the shared model before
restarting. Clawcut skips a development restart during an active agent
request. Save the source file again once the request finishes to retry.
Save your project before a restart and reopen it afterward.
Python worker edits take effect on the next media operation. Quit Electron
to stop the dev server.

For a desktop smoke test, create a project in an empty folder, import a short
screen recording and a voiceover, and add them to the timeline. Trim a clip,
add a note, and try undo and redo. Save, reopen the folder, and compare the
preview with an export. Export again and check that both versions remain.

The browser demo cannot exercise Electron video seeking or OpenShell.
Use the desktop app for those checks. The default test suite skips the
ignored OpenClaw runtime under `.clawcut/` and needs no model or Docker.

## Agent review model

`npm run test:tla` runs the pinned
[TLA-TS](https://github.com/aidenybai/tla-ts) development dependency. This optional
check runs locally with synthetic IDs. It explores the orders of requests,
cancellation, cancellation failure, replies and resets in
[`agent-review.tla.ts`](src/agent-review.tla.ts). A proposal can appear
only when its owner and the reply both match the latest accepted request.

The model uses two distinct request IDs and stops at proposal review.
It excludes IPC, rendering and applying edits. The regular
[Vitest suite](src/agent-review.test.ts) compares each modeled transition
with the XState machine without running the TLA-TS CLI. Update both when
changing the request lifecycle.

## Conversation checks

Run `npm run test:conversation` for the deterministic regression suite.
It exercises chat isolation, corrections, replayed model responses and
tool calls without model weights. GitHub Actions runs it on pull requests
and pushes to main.

To run the live evals locally, start Ollama and run `ollama pull qwen3:14b`
if the model isn't installed. Then run `npm run eval:conversation`.
The eval sends only synthetic timeline data to local Ollama. It checks the
model's raw decisions using Clawcut's prompt and parser before the broker
can reject a replay. It never runs a tool, starts OpenClaw or reads your
projects.

Run live evaluations locally on a machine with enough memory for the model.

Write eval prompts in everyday language, such as “Can you find the
awkward pauses so I can review the cuts?” Set the selection and playhead
in the fixture. Keep tool names, internal IDs and revisions out of the
request. Assert which tool the model chose and which clips it would affect.

### Local planner evals

Run `mise exec -- npm run eval:planner` with Ollama running and
`qwen3:14b` installed. This opt-in comparison sends synthetic requests to
local Ollama only. It runs outside CI and never downloads a model, opens a
project or executes a proposed edit.

The first suite scores individual decisions and resolves speech targets
against a synthetic trimmed timeline. The second checks two-step edits.
The broker supplies Media metadata or a transcript after the expected
read. The next decision must propose the requested sequence or the
combined trim and mute. Scoring stops before dispatching any proposal.
A wrong decision fails the case without a retry.

The review scope suite asks for cuts in everyday language with one selected
clip, several selected clips and no selection after a previous question.
It checks the tool choice and the clips Clawcut would scan. Run just this suite
after building the model with
`mise exec -- node --test --test-name-pattern="Local planner review scope" tests/planner.eval.mjs`.

Each suite reports correct tool choices, full checks passed, median and
p95 elapsed time. A two-step case needs both tools in order. Check the
full score for correct ranges, clip IDs and audio choices. Timing includes
local inference and validation, including failed attempts. It excludes
the desktop UI and OpenShell. Run with an idle machine for comparisons.

- `CLAWCUT_EVAL_MODEL` selects another installed local model.
- `CLAWCUT_EVAL_REASONING` accepts `compare` (default), `default` (omit
  the effort override) or `none` (request no extended reasoning).
- `CLAWCUT_EVAL_RUNS` repeats each case 1–20 times. Use multiple runs
  for latency estimates. With fewer than 20 samples, p95 is the slowest
  observation.

## Pull request demos

When a demo is requested, record the editor you changed. For the Blood
port, show the native window and label any comparison with Electron.
Use a disposable project with representative synthetic media. If you have permission to
use a real project, work on a copy. Try the original media first and
disclose any preparation that affected the result, such as noise reduction.

For a shared agent workflow, start both runs with the same timeline,
selection and playhead. Show one natural request in the Agent panel and
one in the actual external client. For a CLI, record the launch, input,
approvals and reply in the terminal. Save scripted MCP calls for integration
tests. Show the resulting review or edit in Clawcut. When sound matters,
play the same passage before and after the edit with audio.

Combine multiple takes in Clawcut. Check the export for private information
in the picture, terminal and audio. Get explicit permission before sharing
anyone’s footage or voice. From the PR branch, attach the approved export
to the description with `gh pr edit --attach ./demo.mp4`. Verify playback
on GitHub.

## OpenShell integration tests

With Docker, OpenShell and the [agent image](docs/openclaw.md#openshell-setup) ready, run
`npm run test:openshell`. The suite creates and removes a real sandbox for
each policy. It verifies filesystem isolation, tool discovery, default
denial, exact hosts, subdomains and matching OpenShell log entries. It makes
HTTPS checks against `example.com`, `www.example.com` and `example.org`.
It also tests the same public image on `raw.githubusercontent.com` with
and without permission. The site approval test runs a disposable HTTP fixture on the private Docker bridge without publishing a host port. It checks denial after one use and recovery of the public policy. The egress test needs DNS resolution of
`127-0-0-1.sslip.io` and `10-0-0-1.sslip.io`. OpenShell must refuse these
addresses before connecting, including after a simulated redirect.
The one-shot test checks the exact GET, a sibling path and restoration of
`NET:REFUSE` in the same running sandbox. It also checks overlapping session
and recursive project paths. The allowed sites must be reachable. A timeout
alone cannot pass a denial test.

Run `npm run test:animation` to check the offline media sandbox with
synthetic inputs. The composition tests decode a continuous preview and
check scene boundaries, video offsets, source audio exclusion and the
original media files. The OpenShell workflow runs both suites.

The [GitHub Actions job](.github/workflows/openshell.yml) provisions a local
OpenShell gateway on a fresh Ubuntu runner for pull requests, pushes to
`main` and manual runs. Only the Ollama replies are scripted. No model
weights, provider credentials or project footage are required.

## Development inspection

For Blood, use the [window capture and MCP checks](docs/desktop.md#verify-the-native-client).
The Electron development launcher sets `CLAWCUT_DEVTOOLS=1` to request a loopback
DevTools endpoint on port 9222. For an independent development
MCP client, use `chrome-devtools-mcp --browser-url=http://127.0.0.1:9222`.
Use only a test project when enabling this privileged debugging endpoint.
The production path never requests it. The editing agent has no DevTools
grant. End-to-end MCP attachment and desktop packaging remain to be verified.
