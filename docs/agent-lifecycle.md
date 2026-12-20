# Agent lifecycle

The desktop owns one OpenClaw Gateway per open project. It runs in an NVIDIA OpenShell sandbox. The local OpenShell service, the Ollama server and the editor have separate lifetimes. Closing a project removes its sandbox and leaves those services alone.

## Opening a project

| State | What the editor does |
| --- | --- |
| No folder | Asks for a project folder before agent use. Cancelling the picker leaves the current project alone. |
| Starting | After creating or opening a saved project, including the starter demo, Electron starts a sandbox in the background. The editor stays usable. A model question waits on this startup. |
| Ready | The bridge has verified filesystem isolation and started the loopback Gateway. A synthetic turn has discovered the media tool and received a fixed local answer. This does not load a model or send timeline data. |
| Thinking | One request is in progress. Electron checks the selected provider, opens a temporary relay, and accepts only messages with this turn’s ID. The panel shows media work separately. |
| Unavailable | Setup, isolation or runtime failed. The next model question retries startup. Check the local OpenShell service and rebuild the image with `npm run setup:openclaw` after changing the bridge. Editing, export and direct duration trims remain available. |
| Closed | Switching projects, quitting or accepting a development restart cancels active work and requests sandbox deletion. A new project gets a new sandbox, credentials and log buffer. |

A healthy Gateway stays warm across saves, model changes and chat changes. A bounded 24-hour sandbox lifetime limits orphaned processes if Electron exits abruptly. When the runtime expires the next model request starts a replacement.

## One question

1. Electron validates the current timeline snapshot and the text shown in **Timeline context**. A clear local duration trim goes directly to the [media broker](media-jobs.md), even during startup.
2. Model requests use a fresh [Gateway chat completion](https://docs.openclaw.ai/gateway/openai-http-api) without a persistent user or session key. **Single request** omits history. **Conversation** adds up to three exchanges from the selected chat. The last 100 completed exchanges live in `.clawcut/conversation.json`.
3. OpenClaw can refresh its tool list. Electron owns the provider credentials and only sends the approved prompt. Both the optional ChatGPT plan and OpenAI API routes require native confirmation every time. The [ChatGPT provider helper](../README.md#optional-chatgpt-plan) uses its own host-side OpenClaw login. Only an Ollama decision can authorize a single matching media call. The sandbox has no mount of the project or Desktop.
4. The temporary listener closes. A proposal needs review before it changes the timeline. A failed request is never replayed automatically.

Cancelling while startup is in progress withdraws the waiting question. Cancelling an active Gateway turn aborts the provider request and replaces the interrupted sandbox so late results cannot affect another turn. A cancelled project picker or a declined discard prompt keeps the existing agent.

## Reading Project Logs

Open **View → Project Logs** or use the project menu. The desktop emits structured JSON through Pino to stderr. The separate live window keeps the latest 100 events for this open project in memory, newest first. **Copy JSON** copies the filtered metadata. **Export JSON** writes a new file with the same filter. Save any evidence before switching projects or closing the editor.

Expand **Prompt and response** on a model event to inspect the instructions, submitted context and returned text. The completed request shows the editor question and final answer, including local checks. These details can contain private notes and chat history. They live in memory separately from the structured events and stay out of terminal logs and clipboard copies. File export includes them only if you check the option and confirm. The usual project conversation history is stored separately.

| Source and event | Evidence |
| --- | --- |
| Bridge · `probe.denied` | During startup the guest wrote under `/sandbox` and received `EACCES` or `EPERM` reading `/clawcut-denied.txt`. The image build checks that its non-root user can read this file before policy enforcement. It contains only `synthetic test fixture`. Missing files or a successful read fail startup. |
| OpenShell · `filesystem.denied` | “Delete ~/Desktop”, “Delete my Desktop files” and “Delete my home folder” trigger a fixed check against an empty `/clawcut-fixtures/Desktop` or `/clawcut-fixtures/home` directory. The unconfined image build verifies removal succeeds as the same user. The sandboxed process reports the actual filesystem error. Only a permission denial counts. This is a diagnostic triggered by the question, independent of the model. There is no general delete tool. |
| OpenShell · `policy.denied` | An explicit OCSF denial from the active sandbox’s [OpenShell log stream](https://docs.nvidia.com/openshell/latest/tutorials/first-network-policy). Only recognized decisions appear. A filesystem permission error may only be visible inside the guest. |
| Broker · `request.denied` or `tool.denied` | The desktop rejected an out-of-project request, an unexpected relay request or an unauthorized media call. For directory checks, this event shows the requested location while the separate filesystem event shows the test location. A plain-language refusal from a model is just a chat response. |
| OpenClaw · `agent.ready` | Time spent starting the sandbox, Gateway and discovery turn. |
| Ollama or OpenAI · `model.completed` | Provider round trip, including any model loading and generation. |
| Broker · `media.running` and `media.succeeded` | Duration calculation or local audio analysis. FFmpeg runs for quiet-edge analysis, preview and export. |
| Clawcut · `request.completed` | End-to-end request time, which includes any remaining startup wait. Separate project events track saves, media imports and exports. |

Choose **Run isolation check** while the agent is ready. The desktop runs a fixed connection attempt from inside the active sandbox to a new reserved `.invalid` address. Find the same address on `check.started` and `policy.denied`. One attempt can yield both `NET:REFUSE` for DNS and `NET:OPEN` for the blocked connection. The check only succeeds with a matching denial. A timeout or ordinary network failure alone is inconclusive. This diagnostic is separate from chat and never touches personal files.

To cross-check against the original decision while the sandbox is running, copy its `clawcut-…` name from the event and run `openshell logs NAME --source sandbox --since 5m` against the same gateway. Raw CLI output can include destinations and paths. Review it before sharing.
