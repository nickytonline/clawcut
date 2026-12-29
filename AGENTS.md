# Working on Clawcut

Clawcut is a video editor for narrated work demos, with agentic workflows as a first-class way to help assemble and revise a video. Read [docs/PRD.md](docs/PRD.md) before making product or implementation decisions.

## Start here

Run commands at the repository root. Check `git status --short --branch` first.
Keep existing work intact and stage only the files or hunks for your task.

Clawcut targets Electron on Windows, Linux and macOS. Design changes for all
three platforms. See [native setup and verification](docs/desktop.md). A browser-only
edition is a future possibility. Keep current work focused on Electron.

- **Existing checkout.** Check `mise current`, `ffprobe -version` and `mise exec -- node desktop/python.mjs -c 'import PIL'`. Use `mise exec -- npm run dev` when dependencies are ready.
- **First desktop run.** Follow [desktop setup](README.md#desktop-setup). Run `.\setup.ps1 -Dev` on native Windows or `./setup --dev` on Linux and macOS. These replace `node_modules` with `npm ci`. Quit Electron to stop the server.
- **Headless checks.** For a fresh checkout without a GUI, follow the [app workflow](.github/workflows/app.yml). With mise and FFmpeg installed, run the following once.

```sh
mise install
mise exec -- npm ci --ignore-scripts
mise exec -- python -m venv .venv
mise exec -- node desktop/python.mjs -m pip install -r requirements.txt
```

The headless path skips Electron installation and the commit hook. Follow
the desktop setup above when you need Electron. Use the project-local Vite+
binary and the versions in mise.toml. Avoid changing pins to suit a shell.

## Pick the right workflow

| Task | Entry point |
| --- | --- |
| Renderer layout | `mise exec -- npm run dev:web` runs the temporary browser sample. Verify desktop media, Agent and MCP behavior in Electron. |
| Desktop and IPC | Start in `desktop/main.mjs` and `desktop/preload.cjs`. Use a disposable project with synthetic assets. The editor reopens the last project and autosaves edits. |
| Editing and rendering | Start with `src/model.ts`, `src/Editor.tsx` and `backend/media.py`. Keep frame math, preview and export aligned. |
| Built-in OpenClaw | Start Docker and Ollama. Follow [OpenShell setup](docs/openclaw.md#openshell-setup). Run `mise exec -- npm run setup:openclaw` to rebuild sandbox images when needed. Open a saved project and check Agent readiness. |
| External editor MCP | Use [the client guide](docs/editor-mcp.md). Keep one editor open. Use the native path shown in MCP → Connect an agent. Reconnect after a rebuild. Start with `get_editor_state` and refresh the revision before each write. |
| Production build | `mise exec -- npm run build` packages the editor under `release/`. `mise exec -- npm start` launches that build. Use `mise exec -- npm run test:desktop` for the native smoke check after quitting other editors. |

## Verify the change

- Test shared behavior across platforms where possible and say which operating systems and architectures you actually ran. Distinguish cross-compilation, isolated worker tests and full Electron tests.
- Run the smallest relevant test first. For focused renderer or desktop tests, run `mise exec -- npm run build:desktop` once, then `mise exec -- node_modules/.bin/vp test run <test-file>`. Rebuild after changing shared model sources or the Go adapter.
- For code changes, run `mise exec -- npm run check` and `mise exec -- npm test`. The default suite includes Vitest and Python tests using synthetic media. It needs neither Docker nor a model.
- For agent behavior, use `mise exec -- npm run test:conversation`. For live sandbox or provider tests, see [integration checks](CONTRIBUTING.md#openshell-integration-tests). Report any checks you could not run.
- Reproduce a reported agent issue with the original request, then test a paraphrase to catch fixes tied to specific words. Use natural language for user messages in [evals](CONTRIBUTING.md#conversation-checks).
- For behavior shared by the built-in Agent and external MCP, check both paths from the same editor state. Verify the targets and outcome in Clawcut, including whether an edit is pending or applied.
- For local MCP, start with `desktop/mcp-adapter.test.mjs`, `desktop/mcp-socket.test.mjs`, `src/McpSetup.test.ts` and `desktop/editor-mcp.test.jsx`. The last uses a real stdio client. Run `mise run mcp:check` for Go changes.
- For documentation, check relative links, anchors, screenshots and command names against [setup](setup) and [package.json](package.json). Run `git diff --cached --check` and inspect the staged diff before committing.

## Share the machine

Several agents and worktrees often share one computer, one Ollama server and one CI queue.

- Run focused tests while iterating. Run the full suite once the change is ready, and again only if the code changes.
- Check for another full suite, live eval or export before starting one (`pgrep -fl 'vp test|eval.mjs|ffmpeg'`). Wait for it to finish. Overlapping suites have caused timeouts that looked like flaky tests. Rerun a timeout alone before investigating it.
- Run one Ollama workload at a time, including live evals, integration tests and requests in the open editor. Requests share a queue, so overlapping runs time out and their latency results are invalid. Check `ollama ps` first. Run `ollama stop <model>` when an eval session ends.
- Batch review fixes into one push. Each push to a pull request starts about 30 runner-minutes of checks, much of it on macOS.
- After a pull request merges, check its worktree for uncommitted work and list it for the person to remove. Each installed worktree uses roughly 0.7–3 GB. Never remove a worktree you didn't create without asking.

## Product direction

- V1 focuses on helping a person assemble and revise a real work demo video with agentic assistance.
- The editor includes an in-product agent panel powered by OpenClaw; this is the primary agent interaction for V1.
- Use a local Ollama endpoint as the default model route. Frontier providers are user-selected; make the provider and the text sent to a remote model clear.
- Keep agent actions understandable, bounded, visible, reversible, and reviewable by the person editing.
- Let shared editor code resolve defaults such as [review scope](docs/editor-mcp.md#review-pauses) from the current state. Respect explicit targets. If the target is ambiguous, ask about what the person sees in the editor. Keep IDs and revisions out of the question.
- The editor should remain useful without an agent or model.
- Keep media local by default. Any model interaction must be explicit about the limited text it sends.
- Treat turning repeated agent workflows into deterministic editor operations as a stretch goal. First learn which workflows are useful; then promote stable ones into named, predictable, testable tools.
- The existing video scripting pipeline is a later integration path. Preserve useful scripts, formats, and conventions; plan to integrate or replace them incrementally after the first editor workflow is established.
- Do not expand into a general-purpose nonlinear editor or generative video product without revisiting the PRD.

## Working agreements

- Use Conventional Commits (`feat:`, `fix:`, `docs:`, and related types). Sign agent-assisted commits and verify each signature before pushing.
- Always include a `Co-authored-by` trailer on every agent-assisted commit. For Codex, use `Co-authored-by: Codex (MODEL, EFFORT) <199175422+chatgpt-codex-connector[bot]@users.noreply.github.com>`. Replace the placeholders with the actual model and reasoning effort for that change. Omit any unverified detail. Preserve other co-authors and check the committed trailers before pushing.
- Keep the PRD current as product decisions are made. Keep [README.md](README.md) focused on getting started. Put user workflows in [FEATURES.md](FEATURES.md), technical detail in [docs](docs/) and contributor instructions in [CONTRIBUTING.md](CONTRIBUTING.md).
- Capture screenshots from the running editor using sample projects. Check for usernames, absolute paths, private notes and account details before publishing. Use the live MCP Tools tab for discovery instead of duplicating the tool catalog.
- For requested [PR demos](CONTRIBUTING.md#pull-request-demos) of external MCP, default to the interactive Codex CLI unless the person specifies another client. Keep demo recordings out of Git.
- Prefer small, inspectable changes that can be undone and reviewed.
- Do not send footage, audio, or personal details to outside services.

## Waiting on checks and approvals

- Wait for CI with one blocking command, `gh pr checks <number> --required --watch --fail-fast`. It returns when the required checks finish or one fails. Avoid fixed sleeps and repeated status calls.
- Include the required `Analyze (swift)` check when waiting for CI. Report any optional checks still pending and carry on unless the change affects them.
- Finish edits and checks first, then ask once for the related commands that need approval, such as staging and committing. Each separate request can wait on a person.
- After a DNS error such as `ENOTFOUND` in a sandbox, request network access. Retrying inside the sandbox cannot succeed.

## State machines

- Never implement an implicit state machine. Always use XState for application workflows in the renderer and Electron desktop process. Define the states, events and allowed transitions before wiring up the UI or IPC handlers.
- If the current phase determines which actions are valid, model that phase explicitly. For example, only a ready preview can be approved. Keep guards, cancellation, timeouts and recovery in the machine. Derive UI status and available actions from its snapshot.
- During implementation and review, look for combinations of flags, status strings, refs, effects or callbacks that must change together. Extend the owning machine or introduce a focused one. Do not mirror its state in React or another store.
- Keep independent values such as form fields and panel widths local. Zustand owns the project and undo history. TanStack Query owns backend requests and cached data. Send their relevant outcomes to the workflow machine.
- Test transitions with Vitest, including invalid events and, where applicable, cancellation, late completions, failures and retries. Keep each machine conversion and its tests in a separate Conventional Commit.

## React hooks and data access

- Use TanStack Query for backend reads, mutations, caching and invalidation. Avoid manual fetching in effects. Treat commands with side effects as mutations and keep workflow transitions in XState.
- Extract a custom hook when it owns a coherent React behavior such as a desktop subscription, playback synchronization or chat scrolling. Give it a purpose-specific API and keep setup, dependencies and cleanup together. A single caller is fine.
- Keep simple DOM effects such as focusing a field in the component that renders it. Derive values during render, put user actions in event handlers and keep pure logic in ordinary functions. Avoid generic lifecycle wrappers and hooks that only hide an effect or forward a dependency array.
- Test observable behavior, including cleanup on unmount and changes to the project, inputs or subscription target.

## Frontend architecture

- Use Vite+ with React and TypeScript for the single page application; use TanStack Router for route structure.
- Default to assets on the left, viewer in the center, OpenClaw on the right and timeline below. Preserve alternate layouts, playback and timeline zoom controls.
- Use Tailwind CSS for styling and Lucide React for icons. Use accessible primitives for common controls while keeping the timeline and viewer custom.
- Keep panels resizable; expose common playback and timeline actions as discoverable keyboard shortcuts. Show save, media-preparation, agent, and export status clearly.
- Keep timeline editing frame-accurate, with visible timecode, frame stepping, snapping, drag-in assets, and undo/redo that covers agent edits.
- Keep all controls keyboard-operable, with visible focus and accessible names for icon-only buttons.
- Timeline notes are context for the agent: it should be able to read them and make targeted edits in response to a note or direct request.
- Keep voice and music on independent audio tracks. V1 includes keeping, muting or extracting embedded audio. Extracted audio belongs on a separate Clip audio track, linked to its video by default until the person unlinks it.
- Use Vite+ tooling, including Vitest, Oxlint, and Oxfmt.
- Use Zod to validate project data, API boundaries and agent tool input at runtime.
- Keep shared editor logic independent of the host OS. Isolate platform differences in the desktop process and build tooling. Resolve native helpers by OS and architecture, use platform-aware paths and pass arguments without shell interpolation. Verify the native MCP transport and packaged executable on each target.
- For performance-sensitive media work, measure cold start, sustained throughput and playback impact on representative hardware. Detect usable accelerators at runtime and keep a local CPU path available.
- Clawcut is an Electron app with a native menu for creating, opening, and saving project folders. Keep privileged APIs in the main process and expose narrow, validated operations through the sandboxed preload.
- A saved project folder defines the agent's filesystem scope. Launch OpenClaw only after its folder is chosen. Use NVIDIA OpenShell to enforce that boundary for the agent and its child processes. Keep host project access behind the Clawcut broker. Do not add an alternative sandbox or an unsandboxed fallback.
- The sandbox policy should allow the configured local Ollama endpoint by default. Allow remote model endpoints only when the person opts into a frontier provider.
- Keep media binaries, Python, and approved scripts in a curated tool catalog. Invoke them through a Clawcut broker with project-scoped paths; tool availability does not widen filesystem access.
- OpenClaw should have Chrome DevTools MCP for development-time UI inspection. Prefer the Electron renderer endpoint if it works; otherwise use an isolated Chrome instance. Never enable Electron remote debugging in production builds.
- The Python backend drives ffmpeg and ffprobe. Preview and export should share a deterministic render plan.
