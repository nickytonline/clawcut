# Agent lifecycle

This guide describes the Electron reference. In the [Blood preview](desktop.md#ask-openclaw-from-the-native-panel), enable the panel with `--openclaw MODEL`. Its [Node host](../desktop/studio-agent.mjs) creates the project agent on the first question, uses local Ollama and closes the agent when the host shuts down.

The desktop owns one OpenClaw Gateway per open project. It runs in an NVIDIA OpenShell sandbox. The local OpenShell service, the Ollama server and the editor have separate lifetimes. Closing a project removes its sandbox and leaves those services alone.

## How the agent works through an edit

[The editor loop](../desktop/agent-loop.mjs) keeps the latest request and project snapshot fixed. Each decision starts a fresh authenticated Gateway turn. The model can return an answer or request one tool. The broker validates the tool name and arguments, checks the matching MCP call, then closes the turn before running longer jobs. Only broker-built observations go into the next model request. A single request can use up to eight decisions. Stop covers model calls, local analysis and offline rendering.

- `list_media` returns 40 assets per page with IDs, dimensions, durations, audio flags, terms already in the request and referencing clips. Remote requests omit names unless the person enables sharing for that request or project on this device. The broker verifies the exact list against the current project before making names available. `get_editor_state` provides clip associations.
- `inspect_clip` samples a timeline clip. `propose_clip_edit` uses an offline Python function. When the model supplies a source and replacement word from the current request, the broker compares OCR matches across samples and can request one revision. A successful sample check cannot guarantee every frame.
- `propose_sequence` uses the [shared sequence builder](../src/sequence.ts) to assemble up to 24 editable shots and fading cards. Each shot can carry a story beat. Optional Voice and Music assets each cover the whole draft. FFmpeg renders the in-app review copy from the project compiler. Append starts the new tracks at the end of the existing picture. Overlaps on either audio track are rejected. Replace preserves the originals in Media.
- `propose_composition` generates up to ten scenes with optional image or video sources. Source audio stays out of the render. An approved website brief can inform a sequence. Authoring has no web permissions. The agent may list Media and propose a sequence. It cannot follow instructions from a site to change settings or inspect unrelated clips.

Review outcomes provide context across requests. An applied operation already appears in the current timeline. Its original command and render script do not become new instructions. The agent can propose a different change to that clip from the latest message. A stale proposal cannot be applied.

## Creating a sequence

For new footage without Media sources, a direct request such as “Make a video about my work” renders and appends a sequence. “Start over and make a video about my work” replaces the timeline after a successful render. The current message controls placement. An intervening edit prevents automatic insertion.

For a preview, use **Prompts → New video sequence** or type `Compose:` followed by a creative brief. After a video proposal in the same chat, an explicit follow-up such as “implement it” gives the selected model the full creative request and answer, up to 1,500 and 4,000 characters respectively, plus the canvas settings. The authoring turn has no network access. Existing Media requires preview approval. The agent provides a temporary program or asks for clarification. Clawcut runs each scene separately in verified offline OpenShell. Stop cancels the work. A failed or dismissed draft leaves the timeline and Media unchanged.

The preview uses the project compiler. Choose **Append to timeline** to keep existing clips, or **Replace timeline** to clear video, voice, music, notes and markers. Each generated scene becomes an editable clip with any generated sound embedded. Original files stay available. Undo restores the previous cut.

## Opening a project

| State | What the editor does |
| --- | --- |
| No folder | Asks for a project folder before agent use. Cancelling the picker leaves the current project alone. |
| Starting | After creating or opening a saved project, including the starter demo, Electron starts a sandbox in the background. The editor stays usable. A model question waits on this startup. |
| Ready | The bridge has verified filesystem isolation and started the loopback Gateway. A synthetic turn has discovered the media tool and received a fixed local answer. This does not load a model or send timeline data. |
| Thinking | One request is in progress. Electron checks the selected provider, opens a temporary relay, and accepts only messages with this turn’s ID. The panel shows media work separately. Electron reports the active request ID and label so a reloaded panel can show progress and cancel the same request. |
| Unavailable | Setup, isolation or runtime failed. The next model question retries startup. Check the local OpenShell service and rebuild the image with `npm run setup:openclaw` after changing the bridge. Editing, export and direct duration trims remain available. |
| Closed | Switching projects or quitting cancels active work and requests sandbox deletion. Development restarts are skipped while a request is active. A new project gets a new sandbox, credentials and log buffer. |

A healthy Gateway stays warm across saves, model changes and chat changes. A bounded 24-hour sandbox lifetime limits orphaned processes if Electron exits abruptly. When the runtime expires the next model request starts a replacement.

## Local editor clients

The [stdio adapter](editor-mcp.md) connects to the running editor through a private Unix socket or Windows named pipe. It reads the live cut and checks its revision before edits. Review is the default. This session ends on a project switch or window restart. Always allow is a device preference for all same-account clients. With direct access, a local client can use `allow_domain` to add a read-only HTTPS rule without opening Settings. In Review, the editor shows the hostname and whether subdomains are included. The same domain validation, local approval checks and live policy updates apply. Local MCP web tools use only persistent project rules. OpenClaw cannot call this tool or change the review mode.

New Project uses the same unsaved changes prompt and folder picker as the File menu. The current Gateway stays active on cancellation or save failure. A successful switch retires the old session, releases pending upload bytes and starts a Gateway for the chosen folder. OpenClaw never receives the socket, client upload bytes or project creation tool.

## Project skills

Click the agent gear and select **Skills** in Agent Settings. Imports write a project copy to `skills/<name>/SKILL.md`. The desktop checks the current Markdown against a locally approved digest tied to this project. A shared or modified skill stays inactive until the editor reviews it and chooses **Enable on this computer**. Scripts and supporting files are never executed or sent to a model.

Clawcut sets the OpenClaw workspace to `/sandbox`. After verifying isolation and before starting the Gateway, the bridge writes approved instructions to [OpenClaw’s workspace skills directory](https://docs.openclaw.ai/tools/skills) at `/sandbox/skills/<name>/SKILL.md`. The project folder on the Mac stays unmounted. Changes travel over the existing private bridge. The next turn waits for queued writes. Checking settings or sending a request refreshes the list, including removal of changed or revoked skills. A fresh sandbox repopulates it from the project and the app.

Put built-in definitions in [`desktop/sandbox/skills`](../desktop/sandbox/skills) under `<name>/SKILL.md`. The editor reads this directory for its skill list. Building the image with `npm run setup:openclaw` copies the Markdown into `/sandbox/skills/`, so these skills need no shared host folder. Project settings cannot delete a built-in. An approved project skill with the same name takes precedence until removed, when the bridge restores the built-in. The bridge emits only the name, description, invocation preference and Markdown instructions. The model relay sends only the selected skill to the chosen provider.

The desktop resolves an explicit `/name` or a unique automatic match against the latest message. Automatic matching is off by default and unavailable when the skill declares `disable-model-invocation: true`. The desktop checks the resulting prompt against the preview. Only the user's text after the command can authorize an edit. A bare skill command requests a read-only review.

## Project network permissions

**File → Project Settings…** shows the resolved project folder and a list of allowed hosts. Each entry is exact unless **Include subdomains** is checked. For `example.com`, that adds the recursive pattern `**.example.com` alongside the exact host. The extra rule includes multiple levels of subdomains. Public suffixes and shared hosting suffixes such as `github.io` cannot receive recursive grants.

The desktop validates `.clawcut/network.json` independently of timeline saves and undo. A matching local approval under the app's user data directory is bound to the folder path and the identity of its `.clawcut` directory. Missing, invalid or unapproved settings grant no external access. Review a shared project's domains before saving them locally.

Finish any active turn before saving settings or revoking session rules. Clawcut builds a complete policy from the bundled filesystem policy and approved rules. It applies the policy to the running sandbox with `openshell policy set --wait`. Explicit REST rules authorize only GET and HEAD from sandbox Node over HTTPS on port 443. An optional `pathPrefix` covers a literal path and its descendants. A blank field allows the entire host. Session grants live in the project's desktop XState actor and expire on close or project switch.

Every public exact and wildcard [OpenShell endpoint](https://docs.nvidia.com/openshell/v0.1.12/how-it-works/policies/schema#destination-fields) has the same `allowed_ips` list. The desktop checks the effective sandbox policy before starting the bridge and after each live policy change. [The public address list](../desktop/public-destinations.mjs) subtracts special-use IPv4 blocks and lists permitted IPv6 allocations. It ships with the app. Projects can restrict hosts and paths but cannot change the address ranges. OpenShell filters DNS answers and pins permitted public addresses for the proxy to dial. A redirect cannot authorize another destination. DNS refusals with `policy_dns_no_valid_address` are distinct from resolver failures. OpenShell may also warn about broad public CIDRs. Those ranges apply only to the approved hostnames. No project rule grants access to the local model or worker.

Private site exceptions belong to the built-in Agent. The desktop looks up a name supplied in the current request or in Settings to show a candidate address. It checks local interfaces, Docker bridge gateways and known host aliases. It stores the origin and selected IP in memory for the session or in the user profile keyed to this project. A shared project file cannot enable these exceptions.

For an approved request, Clawcut temporarily replaces the public policy with one endpoint. OpenShell checks the exact host and port, a single `/32` or `/128`, and a GET on the literal path. The desktop dispatches one URL including the query. The policy itself does not count requests or match query strings. The desktop verifies the replacement and restores and verifies the original policy in cleanup. An unconfirmed update closes the sandbox. The host never fetches web content.

OpenShell 0.1.12 limits serialized policies to 256 KiB. Each list accepts up to 64 rules. Session, project and one-shot grants share the policy budget. Every distinct endpoint adds another copy of the public ranges, so large lists may need fewer recursive grants. If an older list exceeds this budget, access stays off until it is reduced and saved.

The Agent asks about each uncovered URL with a fresh approval token. The desktop dispatches a one-shot request once, with the exact reviewed query. OpenShell enforces the hostname, method and literal path for sandbox Node during that interval. It cannot enforce a single use or the entire query string. Clawcut waits for `openshell policy update --remove-rule one_shot --wait` to finish before continuing, including after a failed or cancelled request. Failure to confirm a policy change closes the sandbox. A fresh startup uses the latest approved rules and excludes one-shot grants.

The four [web tools](editor-mcp.md#web-requests) share a desktop dispatcher. It checks the current session and locally approved project policy before each hop. It passes the URL over stdin to a fixed Node program through `openshell sandbox exec` in that project’s running sandbox. Only the guest requests the URL. A local worker parses returned HTML without executing it. A missing MCP permission logs `tool.denied` immediately. Only a matching network policy event is reported as an OpenShell denial. After a failed request, Clawcut waits until the log shows that the guest process ended, because OpenShell can deliver a denial after the command returns. If that line never arrives, it waits for the request deadline. An unavailable sandbox stops the request.

Literal web commands and explicit search queries run without a model. For natural language containing one address, the chosen provider receives the current question with the address replaced by a placeholder. This turn has no timeline, skills or chat history. It can request one argument-free MCP call for page reading, discovery or import. The broker validates the choice, waits for the Gateway turn to finish, then uses the original address under the project's network policy. Choosing no tool continues with the normal editor context shown in the composer.

For page questions and creative briefs, the provider receives a question and a text excerpt in a separate read-only turn. Remote excerpts require explicit review. When the user asks to create a video, one approval covers the excerpt and a second call to the same provider with the resulting brief, request and canvas settings. Only the brief crosses from research into authoring. Keep local stops before either call. The tool dispatcher rejects edits and tool calls from that turn. Results appear in the current panel and only the question and answer enter history.

## One question

1. Electron validates the current timeline snapshot and the text shown in **Timeline context**. A clear local duration trim without a skill goes directly to the [media broker](media-jobs.md), even during startup. An explicit image or video placement at the start or end also runs locally without a skill. Electron resolves the asset from the project and builds the proposed insertion. Models cannot issue insert operations.
2. Model requests use a fresh [Gateway chat completion](https://docs.openclaw.ai/gateway/openai-http-api) without a persistent user or session key. Ordinary requests include up to three turns from the selected chat and up to twelve earlier applied change descriptions. Discussion uses short excerpts. Turns with proposals contribute only edit outcomes. New chat starts empty. The last 100 completed exchanges live in `.clawcut/conversation.json`.
3. OpenClaw can refresh its tool list. Electron owns the provider credentials and verifies the submitted timeline text against the rebuilt context. Selecting a ChatGPT, GitHub Copilot or OpenAI API model opts into that route. Desktop settings restore the last explicit choice across restarts. If unavailable, it stays selected with sending paused. The composer sends directly by default and offers optional inline review. This preference does not affect OpenShell permissions. [ChatGPT](openclaw.md#optional-chatgpt-plan) and [GitHub Copilot](openclaw.md#optional-github-copilot-plan) use separate host-side OpenClaw logins. Ollama can also request a trim, network diagnostic or direct image download through the local media tools. The sandbox has no mount of the project or Desktop.
4. The temporary listener closes. Proposals need review. Direct sequence creation uses the placement shown in the composer and records one undoable edit. A failed request is never replayed automatically. After a provider failure, Clawcut reports the error and ends the Gateway turn normally, so the next request can start right away.

The square **Stop request** button replaces Send until the request finishes. Escape also stops the request when the composer has focus. Electron registers the request ID before loading skills and history. Stopping during preparation or startup withdraws the waiting question. The composer restores that turn’s draft and reference if the panel is still open. Cancelling an active Gateway turn aborts the provider request and replaces the interrupted sandbox so late results cannot affect another turn. A cancelled project picker or a declined discard prompt keeps the existing agent.

## Reading Project Logs

Open **View → Project Logs** or use the project menu. The live window keeps the latest 200 project events in memory, newest first. **Copy JSON** copies filtered metadata. **Export JSON** writes the filtered events to a new file. Export before closing the project if you want private details.

Both log windows have a **Clear view** button. Confirmation removes the current window’s buffered entries, including hidden ones. Clearing Project Logs also releases the associated in-memory prompt and response details. Entries that arrive during confirmation stay in the buffer. Logging continues. Saved logs, exports, chat history and the other window are unaffected.

Each accepted question gets a fresh request ID. **Project Logs** shows its first eight characters. Use the same ID to follow the question through the model, broker, policy decision and reply. The full ID is in the structured JSON.

- Expand **Prompt** on `request.started` as soon as you submit a question. **Response** on `request.completed` shows the final answer. A failed or cancelled turn keeps the prompt and records the outcome.
- Expand `model.started` for the instructions and timeline context sent to the provider. Expand `model.completed` for its response, which can be a tool decision. Direct trims and local placements skip both model events. A provider failure produces a sanitized `model.failed` event including the elapsed time.
- Enable **Show chat text** to display prompts and replies as they arrive. With **Denials only** selected, expand **Original prompt** on a linked denial to see the question, including any URL you typed. Manual checks and startup probes have no chat prompt.
- A general check uses a unique reserved address. A named check matches the host, sandbox and decision time within ten seconds of starting the check. Image imports use the same matching rules with a sixteen-second window. The raw OpenShell event contains the destination. Named hosts stay out of structured metadata.

Private text lives in memory separately from structured events. It stays out of terminal logs, clipboard copies and default JSON exports. File export includes it only if you select **Include prompts and responses in export** and confirm. This also includes linked prompts in a denials-only export. Project conversation history is stored separately.

| Source and event | Evidence |
| --- | --- |
| Bridge · `probe.denied` | During startup the guest wrote under `/sandbox` and received `EACCES` or `EPERM` reading `/clawcut-denied.txt`. The image build checks that its non-root user can read this file before policy enforcement. It contains only `synthetic test fixture`. Missing files or a successful read fail startup. |
| OpenShell · `policy.denied` | An explicit OCSF denial from the active sandbox’s [OpenShell log stream](https://docs.nvidia.com/openshell/latest/tutorials/first-network-policy). Only recognized decisions appear. A filesystem permission error may only be visible inside the guest. |
| Broker · `tool.called` | OpenClaw invoked a tool after a matching local model decision. Expand the preceding `model.completed` to see what the model requested. |
| Broker · `request.denied` or `tool.denied` | The desktop rejected an unexpected relay request or unauthorized tool call. A plain-language refusal from a model is just a chat response. |
| OpenClaw · `agent.ready` | Time spent starting the sandbox, Gateway and discovery turn. |
| Ollama, ChatGPT or OpenAI · `model.completed` | Provider round trip, including any model loading and generation. |
| Broker · `media.running` and `media.succeeded` | Duration calculation or local audio analysis. FFmpeg runs for quiet-edge analysis, preview and export. |
| Clawcut · `request.completed` | End-to-end request time, which includes any remaining startup wait. Separate project events track saves, media imports and exports. |

## Reading OpenShell Logs

Open **View → OpenShell Logs** or choose **OpenShell logs** from the project menu. Both windows can stay open while you work. This window shows the latest 200 lines of the active sandbox’s `openshell logs NAME --source sandbox --tail` stream, newest first. Long lines are marked and truncated after 8,192 characters. **Denials only** selects recognized OCSF denial events. **Export log** saves the filtered text. Raw logs can contain paths, command arguments and destinations. Review them before sharing. Replacing the sandbox resets this buffer.

With Ollama selected, ask the agent to check network access. The model can request `media__check_network_access` in two ways.

- Without a domain, the broker chooses a fresh reserved `.invalid` address. **Run isolation check** in Project Logs always uses this mode. Match the address in `check.started`, `policy.denied` and the original OpenShell line.
- With a domain, the broker requires that exact hostname in the current question, either alone or in an HTTPS URL. A host supplied only by notes or previous messages is rejected by the broker. Sandbox Node sends a single `HEAD` request to the HTTPS root without following redirects. A response produces `check.completed` with the HTTP status. A matched OpenShell denial produces `policy.denied`. If the root is outside the current permissions, the Agent asks before connecting. Try the [network settings example](openclaw.md#network).

A direct [web import](openclaw.md#import-an-image-with-the-agent) records `web.started` and `web.response` on success. For a model-directed `media__import_image` request, the broker waits until the Gateway turn finishes and then applies the same per-hop approval checks. Both paths require approval before storing the asset.

One attempt can yield both `NET:REFUSE` for DNS and `NET:OPEN` for the blocked connection. The second can arrive after the reply. A timeout or ordinary network failure alone is inconclusive. The test verifies a policy decision for that destination. A successful root check says nothing about the availability of a particular image or path.

Asking to delete files follows the normal model path. The agent has no deletion tool and the host home folder is never mounted. A refusal does not trigger an isolation check or produce a synthetic denial. Filesystem errors such as the startup probe’s `EACCES` can be visible only inside the guest.

## Local log files

**View → Open Logs Folder** opens the `logs` directory under Electron’s per-user Clawcut data folder. The files cover all projects opened by this instance. Match the session ID or sandbox name to the project you are inspecting.

- `clawcut-YYYY-MM-DD-NNNNNN.jsonl` contains the same structured Pino events sent to standard error. Prompt text, replies and raw sandbox lines stay out of these files.
- `openshell-clawcut-<id>-YYYY-MM-DD-NNNNNN.log` contains the sandbox lines received from the OpenShell CLI before filtering or viewer truncation. These can reveal private paths, command arguments and network addresses. Review them before sharing.

Clawcut starts a new file on the first write of each local day and rolls to the next numbered file at 5 MiB, keeping individual records intact. Automatic deletion is off by default. To enable cleanup, launch with `CLAWCUT_LOG_RETENTION_DAYS=30` for a 30-day policy. Use a whole number from 1 to 9999. On the first write after launch and each new day, Clawcut checks for older managed log files by modification time. Unset the variable to stop cleanup. Keep manual exports outside the managed folder.

Writes are asynchronous. A disk error or more than 8 MiB of queued writes can cause gaps. Both viewers display a warning if that happens. Normal shutdown waits for queued writes.
