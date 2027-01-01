# Working on Clawcut

Clawcut is a video editor for narrated work demos. On `feat/blood-port`, develop the **native Blood editor and MCP server**. Read the [PRD](docs/PRD.md#native-migration) before product or implementation decisions. Use the [port handoff](docs/blood-handoff.md#implementation-map) to locate code and outstanding checks. Reproduce reported gaps against the current build before changing code.

## Start here

Check `git status --short --branch` first. Run commands at the repository root unless a step names another directory.
Keep existing work intact and stage only the files or hunks for your task.

Preserve version 1 projects and design for Windows, Linux and macOS. The packaged
Electron editor is the compatibility reference. Keep it runnable for comparisons.
The Blood window must run without Electron or a separate MCP relay. Distinguish
the [native sample](FEATURES.md#try-the-blood-editor) from the packaged feature tour.

- **Existing checkout.** Check `mise current`, `blood --version`, `ffprobe -version` and `mise exec -- node desktop/python.mjs -c 'import PIL'`. Use the pinned [Blood workspace](blood/workspace.blood), [mise versions](mise.toml) and project-local Vite+ binary.
- **Fresh checkout or headless checks.** Follow [toolchain and dependencies](docs/desktop.md#toolchain). The headless install skips Electron and the commit hook. Both setup paths replace `node_modules` with `npm ci`. Keep tool versions aligned with [CI](.github/workflows/app.yml).
- **Blood window.** Follow [build and launch](docs/desktop.md#run-a-disposable-sample). Use synthetic media, a disposable project and a separate Global assets directory. Rebuild `studio.main` after native changes. `npm run build:model` builds the engine and preview worker but skips the window.
- **Electron reference.** Follow [desktop setup](README.md#desktop-setup) and use `mise exec -- npm run dev`. It reopens the last project and autosaves edits. Use a disposable project here too.

## Pick the right workflow

| Task | Entry point |
| --- | --- |
| Native window and edits | Start in [window.blood](blood/studio/src/window.blood) and [main.blood](blood/studio/src/main.blood). Route UI, Agent and MCP edits through the same validation and undo paths. Preserve each entry point’s approval rules. |
| Shared editing and media | `blood/src/` owns timeline math and the render plan. See `blood/preview/`, `backend/studio.py` and `backend/media.py` for preview, file operations and export. |
| Native MCP | See [server.blood](blood/studio/src/server.blood) and [mcp.blood](blood/studio/src/mcp.blood). [Launch with `--connect`](docs/desktop.md#verify-the-native-client). Keep the printed session path private. Discover tools with `tools/list`; refresh `get_editor_state` on the same connection before each write. |
| Native Agent | See `blood/studio/src/agent.blood`, `desktop/studio-agent.mjs` and `desktop/studio-services.mjs`. Set up [OpenShell](docs/openclaw.md#openshell-setup) and [launch with a local model](docs/desktop.md#ask-openclaw-from-the-native-panel). |
| Electron reference | Compare `src/model.ts`, `src/Editor.tsx`, `desktop/main.mjs` and `desktop/preload.cjs`. `npm run dev:web` covers renderer layout only. For [packaged MCP](docs/editor-mcp.md), keep one editor open, use the adapter shown in **Connect an agent** and reconnect after rebuilding. |
| Packaging | `mise exec -- npm run build` packages Electron under `release/`. `mise exec -- npm start` launches that build. Quit other editors before `mise exec -- npm run test:desktop`. |

## Verify the change

- Run the smallest relevant test first. Use `blood --frozen test` inside `blood/`. For the broker, build the engine and preview worker, then run `mise exec -- node desktop/python.mjs -m unittest tests.test_studio`.
- After rebuilding the native window and model, run `mise exec -- node --test tests/studio-contract.mjs` for MCP compatibility and [the graphical smoke test](docs/desktop.md#verify-the-native-client) for live behavior. A matching tool schema alone cannot establish parity.
- Compare the same disposable project in both editors for changed behavior. Report which editor, OS and architecture you exercised. Distinguish cross-compilation, worker tests, MCP checks and full window runs.
- For focused Vitest tests, run `mise exec -- npm run build:desktop` once, then `mise exec -- node_modules/.bin/vp test run <test-file>`. Rebuild after changing the shared engine, model or adapter.
- For code changes, run `mise exec -- npm run check` and `mise exec -- npm test`. The default suite covers Blood, Vitest and Python without Docker or a model. The native contract and window checks are separate.
- For agent behavior, use `mise exec -- npm run test:conversation`. For live sandbox or provider tests, see [integration checks](CONTRIBUTING.md#openshell-integration-tests). Report any checks you could not run.
- Reproduce a reported agent issue with the original request, then test a paraphrase to catch fixes tied to specific words. Use natural language for user messages in [evals](CONTRIBUTING.md#conversation-checks).
- For behavior shared by the built-in Agent and external MCP, check both paths from the same editor state. Verify the targets and outcome in Clawcut, including whether an edit is pending or applied.
- For Electron MCP, run `mise exec -- npm run test:mcp` and `desktop/editor-mcp.test.jsx` with Vitest. The latter uses a real stdio client. Run `mise run mcp:check` for Windows Go adapter changes.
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
- Capture screenshots from the running editor using sample projects. Label the editor shown. Check for usernames, absolute paths, session details, private notes and account details before publishing. Discover tools from the running server instead of duplicating the catalog.
- For requested [PR demos](CONTRIBUTING.md#pull-request-demos) of external MCP, follow the [Blood handoff](docs/blood-handoff.md) for the port and default to the interactive Codex CLI for Electron unless the person specifies another client. Keep demo recordings out of Git.
- Prefer small, inspectable changes that can be undone and reviewed.
- Do not send footage, audio, or personal details to outside services.

## Waiting on checks and approvals

- Wait for CI with one blocking command, `gh pr checks <number> --required --watch --fail-fast`. It returns when the required checks finish or one fails. Avoid fixed sleeps and repeated status calls.
- Include the required `Analyze (swift)` check when waiting for CI. Report any optional checks still pending and carry on unless the change affects them.
- Finish edits and checks first, then ask once for the related commands that need approval, such as staging and committing. Each separate request can wait on a person.
- After a DNS error such as `ENOTFOUND` in a sandbox, request network access. Retrying inside the sandbox cannot succeed.

## State machines

- Never implement an implicit state machine. Define states, events and allowed transitions before wiring up the UI or IPC handlers. In Blood, use explicit states and typed actions on the owning editor, following `blood/studio/src/main.blood`. Use XState for application workflows in the renderer, Electron process and Node hosts.
- If the current phase determines which actions are valid, model that phase explicitly. For example, only a ready preview can be approved. Keep guards, cancellation, timeouts and recovery in the machine. Derive UI status and available actions from its snapshot.
- Keep editing rules and calculations in shared, testable domain functions. The owning machine decides when an operation may run and rechecks the live target, revision and permissions before applying it. Keep validation at the broker and IPC boundaries too.
- Components render snapshots, derive control availability from machine selectors or `snapshot.can(event)`, and send events. Keep presentation and ordinary input handling local. Test rejected events directly against the machine, including stale approvals and revoked access, even when the UI disables the control.
- During implementation and review, look for combinations of flags, status strings, refs, effects or callbacks that must change together. Extend the owning machine or introduce a focused one. Do not mirror its state in React or another store.
- Keep independent values such as form fields and panel widths local. In the React renderer, Zustand owns the project and undo history. TanStack Query owns backend requests and cached data. Send their relevant outcomes to the workflow machine.
- Test transitions with Blood tests or Vitest as appropriate, including invalid events and, where applicable, cancellation, late completions, failures and retries. Keep each machine conversion and its tests in a separate Conventional Commit.

## React hooks and data access (Electron reference)

- Use TanStack Query for backend reads, mutations, caching and invalidation. Avoid manual fetching in effects. Treat commands with side effects as mutations and keep workflow transitions in XState.
- Extract a custom hook when it owns a coherent React behavior such as a desktop subscription, playback synchronization or chat scrolling. Give it a purpose-specific API and keep setup, dependencies and cleanup together. A single caller is fine.
- Keep simple DOM effects such as focusing a field in the component that renders it. Derive values during render, put user actions in event handlers and keep pure logic in ordinary functions. Avoid generic lifecycle wrappers and hooks that only hide an effect or forward a dependency array.
- Test observable behavior, including cleanup on unmount and changes to the project, inputs or subscription target.

## Electron reference architecture

- Use Vite+ with React and TypeScript for the single page application; use TanStack Router for route structure.
- Use Tailwind CSS for styling and Lucide React for icons. Use accessible primitives for common controls while keeping the timeline and viewer custom.
- Use Vite+ tooling, including Vitest, Oxlint, and Oxfmt.
- Use Zod to validate project data, API boundaries and agent tool input at runtime in TypeScript and Node.
- Keep privileged Electron APIs in the main process and expose narrow, validated operations through the sandboxed preload.
- For development-time Chrome DevTools MCP inspection, prefer the Electron renderer endpoint if it works; otherwise use an isolated Chrome instance. Never enable Electron remote debugging in production builds.

## Shared editor requirements

- Default to assets on the left, viewer in the center, OpenClaw on the right and timeline below. Preserve alternate layouts, playback and timeline zoom controls.
- Keep panels resizable; expose common playback and timeline actions as discoverable keyboard shortcuts. Show save, media-preparation, agent, and export status clearly.
- Keep timeline editing frame-accurate, with visible timecode, frame stepping, snapping, drag-in assets, and undo/redo that covers agent edits.
- Keep all controls keyboard-operable, with visible focus and accessible names for icon-only buttons.
- Timeline notes are context for the agent: it should be able to read them and make targeted edits in response to a note or direct request.
- Keep voice and music on independent audio tracks. V1 includes keeping, muting or extracting embedded audio. Extracted audio belongs on a separate Clip audio track, linked to its video by default until the person unlinks it.
- Validate project data, API boundaries and agent tool input at runtime. Preserve the native application menu for creating, opening and saving project folders.
- Keep shared editor logic independent of the host OS. Isolate platform differences in the desktop process and build tooling. Resolve native helpers by OS and architecture, use platform-aware paths and pass arguments without shell interpolation. Verify the native MCP transport and packaged executable on each target.
- For performance-sensitive media work, measure cold start, sustained throughput and playback impact on representative hardware. Detect usable accelerators at runtime and keep a local CPU path available.
- A saved project folder defines the agent's filesystem scope. Launch OpenClaw only after its folder is chosen. Use NVIDIA OpenShell to enforce that boundary for the agent and its child processes. Keep host project access behind the Clawcut broker. Do not add an alternative sandbox or an unsandboxed fallback.
- The sandbox policy should allow the configured local Ollama endpoint by default. Allow remote model endpoints only when the person opts into a frontier provider.
- Keep media binaries, Python, and approved scripts in a curated tool catalog. Invoke them through a Clawcut broker with project-scoped paths; tool availability does not widen filesystem access.
- The Python backend drives ffmpeg and ffprobe. Preview and export should share a deterministic render plan.
