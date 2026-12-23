# Working on Claw Cut

Claw Cut is a video editor for narrated work demos, with agentic workflows as a first-class way to help assemble and revise a video. Read [docs/PRD.md](docs/PRD.md) before making product or implementation decisions.

## Product direction

- V1 focuses on helping a person assemble and revise a real work demo video with agentic assistance.
- The editor includes an in-product agent panel powered by OpenClaw; this is the primary agent interaction for V1.
- Use a local Ollama endpoint as the default model route. Frontier providers are user-selected; make the provider and the text sent to a remote model clear.
- Keep agent actions understandable, bounded, visible, reversible, and reviewable by the person editing.
- The editor should remain useful without an agent or model.
- Keep media local by default. Any model interaction must be explicit about the limited text it sends.
- Treat turning repeated agent workflows into deterministic editor operations as a stretch goal. First learn which workflows are useful; then promote stable ones into named, predictable, testable tools.
- The existing video scripting pipeline is a later integration path. Preserve useful scripts, formats, and conventions; plan to integrate or replace them incrementally after the first editor workflow is established.
- Do not expand into a general-purpose nonlinear editor or generative video product without revisiting the PRD.

## Working agreements

- Use Conventional Commits (`feat:`, `fix:`, `docs:`, and related types).
- Always include a `Co-authored-by` trailer on every agent-assisted commit. For Codex, use `Co-authored-by: Codex (MODEL, EFFORT) <199175422+chatgpt-codex-connector[bot]@users.noreply.github.com>`. Replace the placeholders with the actual model and reasoning effort for that change. Omit any unverified detail. Preserve other co-authors and check the committed trailers before pushing.
- Keep the PRD current as product decisions are made.
- Prefer small, inspectable changes that can be undone and reviewed.
- Do not send footage, audio, or personal details to outside services.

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
- The editor workspace has an asset panel on the left, viewer in the center, OpenClaw agent panel on the right, and timeline at the bottom, with playback and timeline zoom controls.
- Use Tailwind CSS for styling and Lucide React for icons. Use accessible primitives for common controls while keeping the timeline and viewer custom.
- Keep panels resizable; expose common playback and timeline actions as discoverable keyboard shortcuts. Show save, media-preparation, agent, and export status clearly.
- Keep timeline editing frame-accurate, with visible timecode, frame stepping, snapping, drag-in assets, and undo/redo that covers agent edits.
- Keep all controls keyboard-operable, with visible focus and accessible names for icon-only buttons.
- Timeline notes are context for the agent: it should be able to read them and make targeted edits in response to a note or direct request.
- Keep voice and music on independent audio tracks. V1 includes keeping, muting or extracting embedded audio. Extracted audio belongs on a separate Clip audio track, linked to its video by default until the person unlinks it.
- Use Vite+ tooling, including Vitest, Oxlint, and Oxfmt.
- Validate project, API, and agent-tool data at runtime. Valibot versus Zod is undecided; follow the PRD until that choice is made.
- Claw Cut is an Electron app with a native menu for creating, opening, and saving project folders. Keep renderer code independent of privileged APIs; the Electron build and packaging setup remains undecided.
- A saved project folder defines the agent's filesystem scope. Launch OpenClaw only after its folder is chosen. Use NVIDIA OpenShell to enforce that boundary for the agent and its child processes. Keep host project access behind the Claw Cut broker. Do not add an alternative sandbox or an unsandboxed fallback.
- The sandbox policy should allow the configured local Ollama endpoint by default. Allow remote model endpoints only when the person opts into a frontier provider.
- Keep media binaries, Python, and approved scripts in a curated tool catalog. Invoke them through a Claw Cut broker with project-scoped paths; tool availability does not widen filesystem access.
- OpenClaw should have Chrome DevTools MCP for development-time UI inspection. Prefer the Electron renderer endpoint if it works; otherwise use an isolated Chrome instance. Never enable Electron remote debugging in production builds.
- The Python backend drives ffmpeg and ffprobe. Preview and export should share a deterministic render plan.
