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
3. OpenClaw can refresh its tool list. Electron owns the provider credentials and only sends the approved prompt. Both the optional ChatGPT plan and OpenAI API routes require native confirmation every time. The [ChatGPT provider helper](../README.md#optional-chatgpt-plan) uses its own host-side OpenClaw login. Only an Ollama decision can authorize a single matching trim or network check. The sandbox has no mount of the project or Desktop.
4. The temporary listener closes. A proposal needs review before it changes the timeline. A failed request is never replayed automatically.

Cancelling while startup is in progress withdraws the waiting question. Cancelling an active Gateway turn aborts the provider request and replaces the interrupted sandbox so late results cannot affect another turn. A cancelled project picker or a declined discard prompt keeps the existing agent.

## Reading Project Logs

Open **View → Project Logs** or use the project menu. The live window keeps the latest 200 project events in memory, newest first. **Copy JSON** copies filtered metadata. **Export JSON** writes the filtered events to a new file. Export before closing the project if you want private details.

Both log windows have a **Clear view** button. Confirmation removes the current window’s buffered entries, including hidden ones. Clearing Project Logs also releases the associated in-memory prompt and response details. Entries that arrive during confirmation stay in the buffer. Logging continues. Saved logs, exports, chat history and the other window are unaffected.

Each accepted question gets a fresh request ID. **Project Logs** shows its first eight characters. Use the same ID to follow the question through the model, broker, policy decision and reply. The full ID is in the structured JSON.

- Expand **Prompt** on `request.started` as soon as you submit a question. **Response** on `request.completed` shows the final answer. A failed or cancelled turn keeps the prompt and records the outcome.
- Expand `model.started` for the instructions and timeline context sent to the provider. Expand `model.completed` for its response, which can be a tool decision. Direct trims skip both model events.
- Enable **Show chat text** to display prompts and replies as they arrive. With **Denials only** selected, expand **Original prompt** on a linked denial to see the question, including any URL you typed. Manual checks and startup probes have no chat prompt.
- An agent network check tests a reserved address. A URL in a prompt is user input. The destination in the OpenShell event identifies the actual network attempt. Clawcut matches the sandbox and unique test address so a late denial stays linked to the right request.

Private text lives in memory separately from structured events. It stays out of terminal logs, clipboard copies and default JSON exports. File export includes it only if you select **Include prompts and responses in export** and confirm. This also includes linked prompts in a denials-only export. Project conversation history is stored separately.

| Source and event | Evidence |
| --- | --- |
| Bridge · `probe.denied` | During startup the guest wrote under `/sandbox` and received `EACCES` or `EPERM` reading `/clawcut-denied.txt`. The image build checks that its non-root user can read this file before policy enforcement. It contains only `synthetic test fixture`. Missing files or a successful read fail startup. |
| OpenShell · `policy.denied` | An explicit OCSF denial from the active sandbox’s [OpenShell log stream](https://docs.nvidia.com/openshell/latest/tutorials/first-network-policy). Only recognized decisions appear. A filesystem permission error may only be visible inside the guest. |
| Broker · `tool.called` | OpenClaw invoked the network check after a matching local model decision. Expand the preceding `model.completed` to see what the model requested. |
| Broker · `request.denied` or `tool.denied` | The desktop rejected an unexpected relay request or unauthorized tool call. A plain-language refusal from a model is just a chat response. |
| OpenClaw · `agent.ready` | Time spent starting the sandbox, Gateway and discovery turn. |
| Ollama, ChatGPT or OpenAI · `model.completed` | Provider round trip, including any model loading and generation. |
| Broker · `media.running` and `media.succeeded` | Duration calculation or local audio analysis. FFmpeg runs for quiet-edge analysis, preview and export. |
| Clawcut · `request.completed` | End-to-end request time, which includes any remaining startup wait. Separate project events track saves, media imports and exports. |

## Reading OpenShell Logs

Open **View → OpenShell Logs** or choose **OpenShell logs** from the project menu. Both windows can stay open while you work. This window shows the latest 200 lines of the active sandbox’s `openshell logs NAME --source sandbox --tail` stream, newest first. Long lines are marked and truncated after 8,192 characters. **Denials only** selects recognized OCSF denial events. **Export log** saves the filtered text. Raw logs can contain paths, command arguments and destinations. Review them before sharing. Replacing the sandbox resets this buffer.

With Ollama selected, ask the agent to check outbound network access. The model can request `media__check_network_access`. Alternatively, choose **Run isolation check** in Project Logs to start the same diagnostic manually. The broker runs a connection attempt inside the active sandbox to a fresh reserved `.invalid` address. Neither the model nor project data can supply the address. Match the address in `check.started`, `policy.denied` and the original OpenShell line. A successful agent check returns that address in chat.

One attempt can yield both `NET:REFUSE` for DNS and `NET:OPEN` for the blocked connection. The second can arrive after the reply. A timeout or ordinary network failure alone is inconclusive. The test verifies a policy decision for that destination. It cannot determine whether a particular website is reachable.

Asking to delete files follows the normal model path. The agent has no deletion tool and the host home folder is never mounted. A refusal does not trigger an isolation check or produce a synthetic denial. Filesystem errors such as the startup probe’s `EACCES` can be visible only inside the guest.

## Local log files

**View → Open Logs Folder** opens the `logs` directory under Electron’s per-user Clawcut data folder. The files cover all projects opened by this instance. Match the session ID or sandbox name to the project you are inspecting.

- `clawcut-YYYY-MM-DD-NNNNNN.jsonl` contains the same structured Pino events sent to standard error. Prompt text, replies and raw sandbox lines stay out of these files.
- `openshell-clawcut-<id>-YYYY-MM-DD-NNNNNN.log` contains the sandbox lines received from the OpenShell CLI before filtering or viewer truncation. These can reveal private paths, command arguments and network addresses. Review them before sharing.

Clawcut starts a new file on the first write of each local day and rolls to the next numbered file at 5 MiB, keeping individual records intact. Automatic deletion is off by default. To enable cleanup, launch with `CLAWCUT_LOG_RETENTION_DAYS=30` for a 30-day policy. Use a whole number from 1 to 9999. On the first write after launch and each new day, Clawcut checks for older managed log files by modification time. Unset the variable to stop cleanup. Keep manual exports outside the managed folder.

Writes are asynchronous. A disk error or more than 8 MiB of queued writes can cause gaps. Both viewers display a warning if that happens. Normal shutdown waits for queued writes.
