# Media jobs and OpenClaw

The requests and sequence diagram below describe the Electron reference. For the Blood port, see the [native panel](desktop.md#ask-openclaw-from-the-native-panel) and the [project and media broker](../backend/studio.py).

## Image imports

For [image imports](openclaw.md#import-an-image-with-the-agent), the local model selects `media__import_image` with no arguments. The local adapter discards a model's redundant `url` argument only if it exactly matches the single parsed link in the current question. The broker reads one explicit HTTPS URL from the current question. The model cannot supply a replacement host, path, query or filename. The broker passes the URL over standard input to a fixed Node program inside the project's OpenShell sandbox. The broker checks each of up to three HTTPS redirects and requests approval for each uncovered target. There is no host download path.

The guest bounds the response to 8 MiB. The desktop runs the media worker using Clawcut’s own Python virtual environment when available. Python runs outside the agent sandbox and receives only the downloaded bytes for inspection. Pillow detects the format from those bytes independently of the URL or HTTP content type. It validates a single still PNG, JPEG or WebP up to 16 megapixels and generates a thumbnail. Only the desktop can attach a preview to a reply. Original bytes stay in memory until the person accepts the proposal. The desktop writes a fresh file under `media/` and a thumbnail under `.clawcut/`. Undo removes the asset from the library and leaves the file available for redo. Dismissal, a new question, changing permissions or closing the project invalidates the pending import.

## Direct duration trims

With Ollama selected, Electron checks the complete request after verifying the timeline context. “Keep the first five seconds of Overview.mp4” calls the local trim broker directly. At 30 fps the retained range is 150 frames starting at the clip’s current source offset. The broker validates the proposal and publishes the same job events as an MCP call. The chat records **Local trim** as the source.

The command must identify one clip by name, selection or playhead. If a filename appears more than once on the timeline, select the intended instance. A correction such as “I mean 0,75 seconds” can refer to the most recent pending or applied duration proposal within the last three turns, even after discussion. The normal source and revision limits still apply.

## Model requests

Other local requests go to OpenClaw. The [project Gateway](agent-lifecycle.md) exposes `media__import_image`, `media__propose_trim` and a separate [network diagnostic](agent-lifecycle.md#reading-openshell-logs), `media__check_network_access`. The diagnostic accepts an optional hostname from the current question. It checks only the HTTPS root using the [project network permissions](agent-lifecycle.md#project-network-permissions). With no hostname it tests a fresh reserved address. Each local turn has its own authorization. The sequence below shows a model request that uses the tool.

```mermaid
sequenceDiagram
    participant UI as Editor
    participant E as Electron
    participant A as OpenClaw in OpenShell
    participant O as Ollama
    participant W as Python and FFmpeg
    UI->>E: Question and current project snapshot
    E->>A: Start a fresh turn on the running Gateway
    A->>E: Discover media tool
    E->>O: Fixed instructions and previewed timeline context
    O-->>E: Structured decision
    E-->>A: Function call for the approved tool
    A->>E: MCP tools/call
    E-->>UI: Job started
    opt Trim quiet edges
        E->>W: Analyze current source range
        W-->>E: Quiet frame counts or reason to skip
    end
    E-->>UI: Job finished
    E-->>A: Validated result
    E-->>UI: Proposal for review
    UI->>UI: Apply once or dismiss
```

## Scope of a turn

The desktop process starts a temporary listener on 127.0.0.1. The model relay and Streamable HTTP MCP route have separate random credentials. Inside OpenShell, a separate listener on the sandbox loopback forwards only the model and MCP routes over the sandbox process’s standard streams. OpenClaw has no host project mount. Electron controls the active project and resolves the media path for the local worker. Discovery can run on every turn. Only local model turns can authorize a call. The trim tool accepts a timeline clip ID, mode and optional duration. The broker checks the target against the validated request snapshot. The Python worker checks the project path again.

OpenClaw lists tools before the relay asks Ollama for a JSON decision. For tool requests the relay converts that decision into a streaming function call. The broker accepts one matching call and supplies its result directly for the follow-up completion. This keeps audio, source paths and arbitrary CLI messages out of model requests. Ordinary discussion and supported edits still use the structured reply format.

## Following up on an edit

Each request starts a fresh session on the same project Gateway. Each follow-up contains two optional history sections, both scoped to the last three turns of the selected chat. Turn numbers preserve the order across both sections.

- `previousActions` describes changes by clip ID and outcome. The editor records `unapplied`, `dismissed`, `applied` or `undone`. Redo restores `applied`. Earlier exchanges without recorded edits have no action entry.
- `conversation` contains short user and assistant excerpts only for turns without proposals. New chat omits both sections.

The desktop checks only the current message for a requested operation. It uses a read-only prompt for discussion, rejects mixed replies that include unrequested operations and checks trim and image requests again before any tool work. The check recognizes common English requests. When the action is unclear, the agent can ask for a more explicit request. Every proposal still needs approval.

For “actually, seven seconds instead”, the previous edit can identify a single `followUpClipId`. If a 360-frame clip was trimmed to 150 frames, the editor can grant a `revision` up to 360 frames while the same source, in point and 150-frame duration still match. The broker computes a new 210-frame proposal from the current in point. An unapproved five-second proposal leaves the live clip at 360 frames, so the seven-second proposal trims it directly. No historical operation is executed. The editor drops unchanged settings, repeated identical edits and existing comments at the same frame. It validates source bounds and audio overlap before review.

For a removal from the start, the editor also records the previous in point. With a matching live range, “actually, make that three seconds” measures from the previous in point and preserves the end. “Take another two seconds off” measures from the current in point. Dismissed and undone changes cannot supply a revision.

## Trim modes

| Mode            | Behavior                                                                                                                                                                     |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `first_seconds` | Round seconds to the nearest frame and keep that many frames from the current in point.                                                                                      |
| `remove_start`  | Remove the requested number of seconds from the beginning while preserving the source end. |
| `first_half`    | Keep the first half, rounding down to a whole frame.                                                                                                                         |
| `edge_silence`  | Measure audio peaks across channels in 1,600-sample windows at 48 kHz. Trim each edge with at least nine consecutive frames below −45 dBFS, leaving three frames of padding. |

Missing, muted, entirely quiet or incomplete audio yields an explanation. Interior pauses are preserved. The generated Overview.mp4 has no audio stream. The separate demo voice and music tracks stay at their existing times when video is shortened.

## Review

The preload subscription forwards job state over IPC. The transient Zustand store filters by project session, request and job ID. Cancellation aborts the active request and analysis process group. The editor validates the proposed project with the shared edit operations. Hatched overlays show removals on the original timeline. **Preview trim** feeds the proposed project to the existing preview renderer and shows its timeline. **Show original** restores the previous playhead. **Apply edits** commits that same snapshot to project history in one undoable edit. A changed base project invalidates the proposal.

See [OpenClaw MCP configuration](https://docs.openclaw.ai/tools/mcp) and [tool discovery](https://docs.openclaw.ai/tools/tool-search).
