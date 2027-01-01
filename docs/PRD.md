# Clawcut product requirements

**Status:** Draft  
**Date:** 2026-12-30

## Native migration

Build the [native Blood editor](desktop.md#blood-editor-preview) and serve local MCP from the same executable. Preserve version 1 projects. Move Clawcut-owned runtime work into Blood, including the integration hosts for OpenClaw and OpenShell. OpenClaw and OpenShell remain separate projects and are never converted or bundled as Clawcut code. Keep only a minimal JavaScript adapter where their external protocols require it. The finished app must work without Electron or Python and should not require Node.js outside that adapter. Measure startup, playback and package size against the previous build.

Keep FFmpeg and FFprobe for local inspection, decoding, analysis and export throughout the migration. Blood owns timeline decisions and the render plan. Keep the same media behavior when changing which process runs the tools.

During the trial, offer both editors from the same revision. Keep Electron as the default package and distribute Blood separately. Switching the default or retiring Electron requires a later decision after hands-on testing. Both editors must read the same version 1 format. Compare separate copies to avoid simultaneous autosaves. For a UI discrepancy, check the smallest equivalent Blood control before classifying it as a framework limitation.

The requirements below describe the behavior the port must match. The packaged Electron app remains the compatibility reference. See the [port handoff](blood-handoff.md) for implementation status and the [Blood feature tour](../FEATURES.md#try-the-blood-editor) for a working example.

Port every user workflow available in Electron on `main`. Record the reference commit for each comparison and recheck affected workflows when `main` changes. Match the actions available at each step, their defaults, keyboard and pointer access, feedback, saved results, undo and recovery. A feature that works only through MCP still needs its editor controls. Keep untested cases open.

Compare the same project, playhead, layout, theme, display scale and usable window size. Match the visual hierarchy, density, legibility and placement of controls. Native fonts, platform dialogs, title bars and focus indicators may render differently. Document any accepted difference and how the equivalent interaction was verified. Clipping, hidden actions, extra steps or lost context are gaps. These allowances apply only to the editor UI; verify media timing, framing, captions, audio and export separately.

Before switching the packaged app to Blood, compare the same sample projects in both editors for layout, typography, buttons, keyboard and context menus, drag and drop, playback, export, undo and agent behavior. Require the same project isolation, review controls and documented MCP behavior on macOS, Windows and Linux.

## Background

Making a polished work demo video takes more than recording a screen. The editor has to choose and order takes, trim pauses, line up narration, keep the story clear, handle different screen shapes, add branded cards, and review the result repeatedly. Small changes often mean another round of manual timeline work and another export.

I have been editing videos for work and looking for ways to use agentic workflows to speed up putting them together. Agents are good at taking direction, inspecting project information, and carrying out repeatable operations. Video editing still needs a person to make creative decisions and judge whether the result works. Clawcut connects those strengths: an agent helps with mechanical and review-heavy work while the project stays understandable, inspectable, and under the editor's control.

The name joins the editing action of a cut with OpenClaw's claw.

## Product

Clawcut helps a person turn recorded work demos into reviewed, exportable videos. It combines a visual timeline editor, a predictable project format, a local rendering pipeline, and an in-editor agent panel powered by OpenClaw. The agent can assist with bounded tasks such as organizing clips, suggesting trims, applying requested edits, or addressing review notes. The person remains responsible for the story and final approval.

The first product is for narrated software demonstrations assembled from screen recordings, voiceover, and a small set of reusable visual assets. It is not intended to replace a general-purpose nonlinear editor.

## Logo direction

The logo shows a red lobster claw with a textured shell and a short, jointed section of arm. The broad shell curves into a hooked upper tip. The lower jaw hinges about halfway along the claw, leaving a long, narrow gap that tapers toward the tips. The tips pinch a strip of 35 mm film at the cut. The short ends curl in depth above and below the pinch, keeping the film close to the height of the claw. Use a transparent background and preserve the wide silhouette in the toolbar.

## Initial user and use case

The initial user is someone creating a work demo video from screen recordings and narration. They use the editor to assemble and review the video, and can ask the OpenClaw agent for help without leaving the editing workflow.

A typical job is to import recorded takes and a voice track, assemble the key story beats, refine timing and layout, review the result with timestamped notes, make targeted changes, and export a checked final video.

## V1 scope

V1 focuses on helping a person assemble and revise a work demo video with agentic workflows. The first release should make the existing editing process faster and easier to review, while keeping the agent's actions understandable and under the person's control. It does not need to turn every useful agent action into a permanent editor feature.

### Desktop platforms

Clawcut targets Windows, Linux and macOS. Require native builds, full editor and MCP checks, and checksummed desktop artifacts on all three operating systems from one commit. A future versioned release must reuse that run's exact artifacts. Stop if any archive is missing, expired or mismatched. A standalone browser edition is outside V1. Keep the browser sample for development of the reference renderer.

### Goals

- Assemble narrated demo videos from reusable clips, voiceover, cards, and branding.
- Edit and preview the timeline in a visual interface.
- Keep editing, saving, preview and export available offline, including through local MCP clients. Only features that contact remote services depend on connectivity.
- Provide an in-editor OpenClaw agent panel for project questions and bounded editing help.
- Make agent changes easy to inspect, undo, and accept through the normal review process.
- Keep preview and final export aligned through a shared rendering plan.
- Export dependable video files with clear checks and version history.

### Core workflow

1. Create a project folder or open an existing project folder. Save a new project into its folder before starting the agent.
2. Import screen recordings, narration, optional transcript, and brand assets.
3. Inspect clips and assemble them on a timeline with trims, layouts, cards, and transitions.
4. Align important visual moments with narration and story beats.
5. Leave notes pinned to times or ranges, or ask for help directly in the in-editor agent panel. The agent can use the timeline and notes as context to propose or make a targeted change.
6. Review the change in context, accept or revise it, and undo it if needed. Address remaining notes through edits or new recordings.
7. Export a versioned video and inspect its checks and story-beat frames before sign-off.

### Product requirements

#### Editor workspace

- Provide a native application menu for creating, opening and saving project folders.
- Offer Light (default), Dark and Use system in Global settings and Project Settings under Appearance. Keep theme controls out of the workspace. Remember the choice on this device across projects. Expose the preference through local MCP `get_editor_state` and `set_theme` with normal review and direct access. Follow system appearance changes live, including scheduled changes. Target WCAG AAA text contrast for editor controls and labels. Keep media, title card colors and exports independent of appearance.
- Start with the Project sidebar on the left, the viewer in the center and the OpenClaw agent on the right. Assets, Global assets and Notes are peer views; notes are project artifacts, not assets. Give Agent the full height below the toolbar. The timeline runs beneath the viewer and Project sidebar up to the Agent divider.
- Use compact, text-only tabs with content-sized widths and small gaps. Keep them in one row when they fit, wrapping at narrow panel widths. Mark the active view with a thin, label-width underline and show keyboard focus separately with a visible, inset outline. Use accessible tab/tabpanel relationships, arrow-key navigation and Home/End. Keep note drafts when switching views.
- Offer full-height docking on either side and a position above a full-width timeline on the right. Keep the Project sidebar opposite Agent. Remember the layout on this device. Switching layouts preserves the chat, draft, review and playback state. Collapsing Agent returns the full width to the timeline.
- Offer a keyboard-accessible preview captions toggle beside the sound control when the cut contains imported transcript phrases. Start with captions off. Follow timeline time across cuts, held frames and cards, without changing project data or exports.
- Provide standard playback controls, including play, pause, rewind, and fast-forward, plus a timeline zoom slider. Play and Space start or resume from the playhead and replay from the beginning at the end of the timeline.
- Make the asset panel, agent panel, and timeline resizable so the workspace can fit different tasks and window sizes.
- Show both side panels by default. Place a collapse button in each panel heading. When collapsed, show a button on the corresponding edge of the preview heading to restore the panel at its previous width. Reopen the Project panel when navigating to a note.
- Provide keyboard shortcuts for common playback and timeline actions, and make them discoverable from the application menu or a shortcuts view.
- Support frame-accurate scrubbing, visible timecode, frame stepping, snapping, and dragging imported assets onto the timeline.
- A press on a frame or five-second transport button moves the playhead once and pauses playback. Holding the button repeats after a short delay in either direction. Support pointer, Space and Enter. Stop at release, cancellation, focus loss or the timeline boundary.
- While dragging the playhead, preview the frame under the pointer. Resume from the released frame only if playback was running before the drag. Stay paused on cancellation or at the last frame.
- Enable **Play audio while scrubbing** by default. Remember the Global settings checkbox and Shift+S toggle on this device. Follow drag speed and direction, respect preview and clip mutes, and skip unavailable audio so the picture stays responsive. Stop scrub audio on release or cancellation.
- Provide undo and redo for editing operations, including agent-applied changes.
- Show clear status for project saving, media preparation, agent work, and exports, including progress and actionable errors where relevant.
- Make interactive controls keyboard-operable with visible focus. Give icon-only buttons accessible names and tooltips; maintain readable contrast.
- Use the neutral Export button palette for actions, including confirmation, hover and pressed states. Keep the red playhead distinct from controls.
- Support adding notes directly to a timeline time or range so feedback stays attached to the relevant part of the edit.
- Offer a keyboard-accessible context menu on the timeline for adding notes and story beats at the targeted frame, with editing actions for the targeted clip.
- Selecting a note in the sidebar or its timeline flag seeks to the note and opens the same inline editor in Notes. Highlight the selected note and flag for the current session. Save text and status together as one undoable edit.
- Make timeline content and its notes available to the agent, so it can answer questions about the edit and make targeted changes in response to notes or direct requests.

#### Project folder and agent boundary

- A project is a folder. The person can create a project folder or open an existing one, and save project changes within it.
- On all three platforms, let local MCP clients and sandboxed OpenClaw inspect the open cut and request reviewable changes through the desktop broker. See the [editor MCP requirements](editor-mcp.md).
- Offer **Connect an agent** from the MCP toolbar button, Agent Settings and the empty Agent panel. From Agent Settings, show MCP in the existing dialog. **Back to Agent Settings** restores the tab, drafts and keyboard focus. From the toolbar or a new chat, open MCP directly. Close and Escape dismiss the whole dialog.
- Show local server availability, client-specific instructions with the absolute executable path and arguments for the running editor, a copyable read-only test prompt and generic stdio settings. Keep **Back to all agents** visible while scrolling. Preserve the selected guide across tabs and keep the dialog open after access changes. When direct control is active, open the toolbar dialog on **Access** for quick revocation. The built-in OpenClaw needs no external client setup.
- Restrict local MCP to the current OS account. In Blood, bind the stdio command to the active window's private session and expire it when the window closes. Keep commands appropriate for the host shell. For the Electron reference, retain owner-only Unix sockets on macOS and Linux and same-user named pipes on Windows with pipe owner and server account checks. Keep release publication disabled.
- In **MCP → Tools**, show the local server's published tool names, descriptions and hints. Support search and the **Read only**, **Write** and **External access** filters. Label `openWorldHint` as **External access** and explain it in a tooltip. Advertise read-only and open-world hints on all local tools and destructive and idempotent hints on writes. Keep permissions independent of these hints.
- Before generating assets for a new video, direct external MCP agents to request format confirmation through `get_editor_state` with `prepareVideo`. Use MCP form elicitation for missing resolution and frame rate choices, with a chat fallback. Start from the open Export dialog or export defaults. Return oriented dimensions and frame rate separately from timeline timing. Respect cancellation even in direct mode. Keep routine reads silent and device preferences unchanged.
- Allow local clients on the same OS account to read live metadata and unsaved status. Require a fresh revision before each command or edit. Default to Review. Let the person grant direct access for this session or choose Always allow across projects on this device. Offer revocation in the toolbar. Keep OpenClaw chat review separate. Allow local clients to request one validated HTTPS domain, optionally including subdomains, under the selected MCP review mode. Refuse to approve shared or externally changed permissions this way. OpenClaw cannot grant its own access.
- Allow a local client to add an image, video or audio asset by supplying its filename and bounded bytes. Show the decoded preview or audio duration in Review. Use the supplied filename in Media and the MCP response, and assign a unique project file for each copy. Keep imports undoable and separate from timeline placement. Keep project paths out of the tool interface.
- Allow a local client to clear timeline annotations as one undoable edit.
- Local stdio clients can create and open projects without dialogs in every MCP access mode. Require an absolute or `~/` folder path, a fresh revision and a saved, idle editor. Reject missing paths and unsaved changes without prompting. Create uses a new or empty folder under an existing parent and takes its name from the folder. Open requires a valid project manifest. Switch the agent scope and reset undo history only on success. Keep both operations outside the project agent.
- Save updates the current project folder. File → New Project uses the native folder picker. Ask the person to Save, Discard or Cancel when there are unsaved edits. Stop on save failure. Keep the existing cut until the new folder opens successfully.
- Enable Autosave by default and remember the Settings choice across projects on this device. Save the current project after two seconds without further edits, including undo, redo and applied agent edits. Ignore playback, selection, drafts and unapproved previews. Keep manual Save available, preserve undo history and leave changes marked unsaved if writing fails or the file changed externally.
- Start one sandboxed OpenClaw Gateway in the background as soon as a saved folder opens or a new project is saved. Reuse it across requests and chats until the project closes or changes. Let early requests wait for readiness. See the [reference agent lifecycle](agent-lifecycle.md). The desktop broker retains control of the host project folder.
- Keep the agent's filesystem access confined to the active project folder. Enforce this at the operating-system or sandbox boundary; setting the working directory or telling the agent to stay in the folder is not sufficient.
- If a new project has not been saved to a folder yet, ask the person to choose a folder before starting its agent session.
- The agent gear opens Agent Settings on Models. Order the tabs Models, Network, Skills, File access. File access lists the project and global assets folder paths as read-only fields. Only Global settings can switch the shared library. File → Project Settings opens Network with the saved folder visible above the Agent section. Both entry points manage the same project skills and network permissions and include a Models tab for this device. Keep the dialog bounded and each tab independently scrollable. Pin Clear list and Save below the network list.
- On the Skills tab, Add a skill opens a single native picker for a skill folder or Markdown file. Additions and removals save immediately in the project’s `skills/` directory. On macOS, retry a cloud-only selection after requesting a download. If it remains unavailable, show the Finder recovery steps and leave the project unchanged. Accept Markdown files up to 64 KiB including frontmatter. Preserve the full instructions and identify the field or line when validation fails. Package built-in skills in the sandbox image at `/sandbox/skills/<name>/SKILL.md`. Sync approved project skills to that workspace through the broker. Restore a built-in when a project override is removed. Keep the host project unmounted. Never execute bundled code. Require local review of shared or changed instructions.
- On an explicit request to turn a workflow into a skill, let the chosen provider draft reusable Markdown instructions from recent chat context and render settings. Show the draft in chat. Only explicit approval installs a manual project skill. Never overwrite another skill or persist an executable program as a skill.
- Support explicit `/name` commands and opt-in automatic matching on the current message. Show the selected skill before sending and include its text in the context preview. Skill instructions alone cannot authorize actions.
- Block external sandbox access by default. For built-in Agent web requests, offer inline approval of the exact URL once, an optional path prefix or whole host for this session, or a persistent project rule. Default to once and ask separately about uncovered redirect targets. Revoke one-shot access after each fetch, including cancellation and errors. Drop session grants on project switch or close. Allow per-rule revocation and clearing all temporary permissions. Only project settings support recursive subdomains and only locally approved persistent rules apply to external MCP clients. Apply changes to the running OpenShell sandbox and close it if the update cannot be confirmed. Keep editor imports separate from agent permissions.
- Define the minimum access needed outside the project folder for the agent runtime, tools, configuration, credentials, and network. Keep any such access explicit and narrow. Permit the configured Ollama endpoint by default; add remote model endpoints only when the person selects a frontier provider.

#### Web research and imports

- For a natural-language request containing one address, let the selected model choose page reading, media discovery, a single-file import or no web action. Hide the address during selection and omit project data and history. Bind any tool call to the original address locally. Keep literal tool commands and explicit search queries available without inference. In Blood, offer the local action picker for a bare address or when no model is available. Never start a fetch based on an inferred verb alone.
- Let the Agent and local MCP clients read static webpages, discover links and media, import a single asset, and search public webpages. Every web GET runs in the active project’s OpenShell sandbox. Never retry from the host. Start with zero external network rules and require separate approval for the search provider, redirect targets and asset hosts.
- Show the default IP restrictions as a read-only reference in Global settings. Restrict public site rules and subdomains to public addresses. Require a separate warning and explicit approval for a specific private site named by the user. Offer one request, the current project session or this project on this computer. Show permissions together under Allowed sites. Pin the protocol, hostname, port and one eligible private IP. Keep loopback, link-local and Docker gateways blocked. External MCP clients never inherit private access.

- Use only a URL or query explicitly supplied in the current request. Keep returned text inert and label untrusted results. Show which links require permission. Distinguish a missing project permission from a verified OpenShell denial, an HTTP response and an unconfirmed network failure.
- Use the same web tools with Ollama, ChatGPT and GitHub Copilot. A request for a storyboard stops at the brief. A direct video request continues from the read-only brief to offline production in the same user turn. Review the question and excerpt before sending them to a remote model. Do not send media or let website content initiate actions. Reuse normal preview, approval and undo for imports.

#### Approved toolset

- Make a curated set of local media tools available to the agent, starting with ffmpeg, ffprobe, Python, and approved video scripts.
- Keep installed tools and their dependencies outside the project folder and read-only to the agent. Limit agent writes to the session workspace. Apply project edits through the editor. A direct video creation request authorizes insertion as described below.
- Give media tools a dedicated scratch directory for temporary renders and intermediates. Prefer a project-local hidden directory such as `.clawcut/tmp` unless testing shows a sandbox-private temp directory works better; keep scratch files out of final exports and define cleanup behavior.
- Expose supported operations through a Clawcut tool broker that validates arguments and resolves media paths inside the active project folder.
- Let the agent request named, project-scoped media analysis operations through the broker. For the first example, detect dead air at the beginning and end of a selected clip locally, then return a proposed frame-accurate trim for review. Keep media and analysis local; do not give OpenClaw raw shell or unrestricted FFmpeg access.
- Treat the tool catalog and the filesystem sandbox as separate controls: allowing a tool to run must not give it access to files outside the project folder.
- Keep the exact list of tools, whether any raw command interface is needed, and how tool versions are managed open for implementation.

#### Experimental still-image animation

- Accept direct animation requests in ordinary language for one selected or referenced still. Let the chosen provider author a bounded Python render using text only. A current follow-up may revise the most recent active animation in this chat. A skill, note or prior conversation alone cannot authorize a render.
- Describe the available tools to the agent and let it compose a program for each request. Keep the broker independent of particular effects. For example, an agent can combine stock English speech, local face detection and drawing in one program. Keep pixels, face landmarks and sound local. Voice cloning and recorded-audio lip sync are outside this experiment.
- Execute generated programs only in disposable offline OpenShell media sandboxes, separate from the project Gateway. Before transferring pixels, verify the policy, isolation, two-core CPU quota, the configured memory limit with swap disabled and at most 64 tasks per sandbox. Charge temporary files and tool caches to the same memory budget. Limit script execution to 120 seconds per scene and the entire sandbox job to 180 seconds including startup and transfer. Explain which limit stopped a render and clean up the sandbox and partial output on every exit.
- Default to 64 MiB per temporary file and 2 GiB of memory. Let the person choose 1–2048 MiB per file and 256 MiB–8 GiB of memory per project on this device. Respect stricter launch and system limits, warn about higher resource use and provide a way to restore defaults. Opening a shared project cannot raise these limits.
- When a render hits its per-file limit, offer **Custom limits** and a suggested increase within the sandbox’s limits. For known writes, suggest the smallest larger preset that leaves at least 20% free. For unknown streams, advance two presets or one if only one remains. Never infer a temporary file’s size from the source asset. Require approval for each increase. Save only the approved file limit for this project on this device and retry once. The Agent resends the same prompt with the same context and respects remote confirmation. MCP retries the same proposal and still requires review before applying it. For other adjustable failures, open **Project Settings** with **Render limits** expanded.
- Warn before discarding unsaved render limits. Show launch ceilings, explain ambiguous memory and CPU failures, and keep manual retry available after a system limit. Tell MCP clients whether a project adjustment could help. Bind an MCP form to the current failure, including in direct mode. Let a client without forms ask in chat to open settings. Chat confirmation alone cannot raise limits.
- Return raw pixels or numeric camera moves and optional audio samples to trusted host code. Use Metal where available for camera rendering and VideoToolbox for H.264 encoding, with CPU implementations for unsupported hardware. The sandbox is required even on the CPU path.
- Review the actual MP4 before adding a new, independent asset. Preserve the original still and all timeline clips. Support dismissal, revision, undo and redo. Keep the first implementation to ten seconds at 30 fps. See [animation](animation.md).

#### Multi-step editor requests

- Treat the latest message as the goal. Let OpenClaw choose a series of project reads, local inspections and a proposal. The same workflow is available with Ollama, ChatGPT, GitHub Copilot and the OpenAI API. Keep deterministic shortcuts for explicit commands.
- A request has one snapshot, cancellation signal and review boundary. Allow up to eight decisions and two render attempts. Validate one tool call per Gateway turn. Pass only approved context and checked results to the next decision. Avoid sending raw Gateway text, media, paths, OCR strings or worker diagnostics. A retry stays within this request and never replays a saved proposal.
- For a spoken start with an unchanged end, let the model identify the words. The broker maps a verified timeline match to the clip’s source range. Reject a conflicting range and ask for a correction or clarification before review. Keep transcript access and target checks in force.
- Allow the model to read paginated Media metadata and clip relationships. Keep Media names off remote routes by default. Offer one-request sharing or a remembered choice for this project folder on this device. The latter covers future additions and all remote providers until revoked. Preview names locally. Copied projects start without permission. Keep project switching, access grants and host file operations outside the agent.
- For an on-screen word replacement, inspect the selected source and verify the requested words locally on the rendered samples. Report uncertainty and allow a correction before review. The person checks the actual comparison and chooses whether to apply it.
- Direct both OpenClaw and local MCP clients to assemble timelines through `propose_sequence` for any source, including externally rendered shots. Publish the built-in `/assemble-video` guide and include the rule in MCP instructions, tool descriptions and confirmed video setup so clients can follow it without loading a skill. Keep custom code for asset creation. Never ask agents to script timeline construction or write project files.
- Build the same editable cut from the same project and ordered shots. Support up to 24 Media ranges or fading title cards, optional shot markers and independent voice and music tracks covering the sequence. Validate the entire proposal and require explicit review even in direct mode. Apply as one undoable change. Local MCP appends after the last picture with a shot list for review. The in-app Agent renders a preview of up to 300 frames per shot and 1,800 frames total and offers append or replacement.

#### Ad hoc sequences for demo videos

- Support creative briefs for new footage with no source asset. Let the agent write the motion, typography and sound for the current task. Keep these programs disposable. Saving or promoting a skill is a separate decision.
- Treat a direct request to make a new video as permission to render and append it. Only an explicit start-over instruction in the same message can replace the timeline automatically. Show the intended action before sending. Keep the old cut until rendering succeeds and the session and revision still match. Planning requests leave the cut unchanged.
- Keep web research read-only. On an explicit instruction to build a proposed video, send the full preceding creative request and answer from this chat to the selected model with canvas settings. Show this exception to the normal history excerpt limit before sending. Exclude raw web results and unrelated timeline data.
- Use the same verified offline OpenShell renderer for the in-app agent and local MCP. Bound each scene to 300 frames and the whole generated sequence to 10 clips and 1,800 frames at 30 fps. Require preview approval for local MCP programs, preview requests and follow-ups to a prior plan. Replacement clears the old tracks and annotations, preserves source assets and can be undone in one step.

#### Background transcription

- Prioritize responsive editing and fast local transcription across desktop platforms. Evaluate hardware acceleration by measuring startup time, sustained throughput, playback impact and word timing accuracy. Preserve local CPU operation when acceleration is unavailable. Keep backend selection independent of the renderer.
- Run the installed local Whisper CLI and cached multilingual base model in the background for saved desktop projects. Prefer audible Voice, Clip audio and embedded video before unused source ranges. Skip assets used only on Music. Yield to playback, scrubbing, media preparation and export. Suspend the recognizer during playback, scrubbing and media preparation where the platform allows so repeated interruptions cannot discard its progress. Count only active time toward media tool timeouts. Cancel for export, pause, source removal, project close or a lost connection to the desktop app. Support pause, resume and retry without requiring an agent.
- Cache timed words in the host application’s SQLite database behind the broker. Key two-minute windows by source content, frame count, stream and engine version. Keep completed windows across restarts and remap speech through the live render plan after edits. Restore saved words as soon as playback, scrubbing, media preparation and export allow. Keep the idle delay before transcription and after an interrupted lookup. Transcript progress must never dirty a cut, add undo steps or invalidate an edit revision.
- Remember each recording’s content hash by its file fingerprint so an unchanged recording is not reread when a project opens. Store no names or paths. Reuse a hash only when the whole fingerprint matches on a file system with precise change times. Read the recording again whenever that is in doubt.
- Open searchable timeline and source dialogue from **Transcript** in Assets and **Background transcript** in the project menu. Offer **Import transcript** inside that view and open the importer directly when the view is unavailable. Report coverage separately from silence. Allow local Ollama transcript reads by default. Keep remote model providers and local MCP clients blocked by default. Preserve saved choices. Give each its own device default and per-project choice of inherit, allow or block. Apply changes immediately, store overrides on this device only and show effective access in the transcript. Disclose remote transcript sharing before sending a message. Share only requested phrases and timings with an authorized provider. Exclude transcript-derived replies from automatic chat context. Scope reads to current project assets and send status notifications without text.
- Let the selected model identify the spoken words and the requested occurrence. The broker locates the first or last match on the audible timeline for Agent and MCP. Prefer exact words, allow one unambiguous spelling correction, and avoid jumps on incomplete coverage. Seek immediately for Agent and respect MCP command approval for external requests. A literal `transcript:` search skips model inference.
- Keep imported timeline phrases separate. Prefer complete cached dialogue for caption exports and fall back to the finished mix for audible Music, missing coverage, overlapping dialogue or absent cues.

#### Local visual inspection

- Support a read-only **Inspect clip** prompt without a model and inspect the current target automatically before internal custom edits. Resolve the target in the broker using the live timeline. Sample up to six rendered frames from a single image or video clip up to 300 frames, including its in-point, layout, opening hold and fade.
- Use local FFmpeg with Blood in the native editor and Pillow in Electron to measure changes in the picture. Use optional local Tesseract with English data for approximate text regions. Match words against the request and asset name locally. Distinguish prominent titles from incidental lettering. Report limitations when OCR is absent or inconclusive.
- Only pass validated numeric bounds, frame indices, estimated colors, changes in brightness and match indicators to the model. Never forward recognized strings, raw pixels or media paths as inspection context. Display the disclosure in the Agent composer. Read-only inspection must never call a provider, modify media or change the cut. Keep custom edits reviewable and undoable.

#### One-off edits to existing clips

- Let the in-app Agent and local MCP clients propose a custom edit for one selected timeline image or video through the same broker. Support up to 300 frames at 30 fps and a 720p derived MP4 up to 32 MiB. For a shorter range, split the clip first or have the function leave other frames alone. Use existing editor operations when they fit. Otherwise, let the agent compose a short program from approved media tools for this request. Adding an effect should not require a new editor command or a phrase matcher.
- Extend the offline animation workflow to existing footage. The broker binds the request to the current project revision, clip and range. Only the required frames enter the verified disposable OpenShell media sandbox. The model receives text only. Ask the person to describe the region if the target is ambiguous. Keep the original sound and timing for picture edits.
- Route explicit **Edit:** briefs and visual requests to the selected provider. An external agent supplies its own frame function through `propose_clip_edit`. Always require the person to start the external render and approve the result, even with direct access. Never execute scripts from a skill document.
- Show the actual result alongside the original in synchronized playback. **Keep editing** lets the person refine the proposal before it touches the timeline. **Apply** records the reviewed render as a project asset and updates only the targeted clip in one undoable edit. Preserve the original and reuse the accepted render on reopen and export without asking a model to recreate it.
- First acceptance case — “Remove my name from this clip.” For an editable title, change its text. For lettering baked into a video, try a local repair across the frames where it appears. Check that the background, other text and motion outside the lettering are preserved. Explain any visible reconstruction artifacts. Verify that a follow-up such as “Keep my first name” can start from the original without a new tool.

#### Shared skills for the Agent and MCP

- Give both clients the same broker-managed catalog for the open project. A skill's origin (built-in or project) determines where it is available. Its behavior (instructions or a deterministic recipe) determines how it runs. Either kind can ship with Clawcut without a dedicated control.
- Keep the existing folder-based loading path for the in-app Agent. The broker resolves slash commands and opt-in matches locally and syncs approved project skills into OpenClaw’s isolated workspace. If OpenClaw uses Skills over MCP for discovery, use the same catalog through its internal connection and load each skill only once.
- Publish built-ins and explicitly shared, approved project skills to compatible external agents through the [Skills over MCP extension](editor-mcp.md#shared-skill-discovery). The external host loads instructions on demand and uses Clawcut’s editor tools in its own conversation. Calling MCP does not start a second conversation with the in-app Agent.
- Resolve project overrides and approvals in the broker. Preserve manual-only guidance for clients. Keep edit authorization separate from skill discovery. A skill may guide an edit but cannot grant permission to make it. Keep one-off edits available when no skill fits.

- Replay a version 1 visual recipe locally through a manual slash command or `propose_skill` with a fresh digest and revision. A recipe may set layout, fade and opening hold on one clip. The built-in `/clean-opening` uses a three-frame hold.

#### Turning a session into a reusable skill (planned)

- Applying an edit does not save a skill. If the person wants to reuse a method, use the existing [project skill](animation.md#reuse-the-workflow-as-a-project-skill) workflow, Skills panel and slash command.
- A skill can guide the model with Markdown instructions or include a reviewed, versioned recipe of approved editor operations. Show which behavior the skill uses. The broker validates the recipe and its inputs, then replays the steps without a model call. Store the steps as data. Never execute code bundled with a skill.
- For example, after reviewing an intro cleanup, the person can ask “Save that as a skill.” Preview the command, steps, defaults and adjustable inputs before approval. The skill could remember this project's title region and background color while accepting a different clip and frame range on each run. If the edit cannot be reproduced with approved operations, explain that limitation and offer an instruction-only skill.
- Let the Agent and local MCP clients invoke the same approved skill in the active project. Require explicit invocation, review changes to the skill and keep the usual comparison and undo flow. Trying a variation once leaves the saved skill intact. Revising or removing a skill leaves accepted renders intact.
- Acceptance test — save the intro cleanup as a skill, reopen the project and run its slash command on a second take with the model offline. Verify repeatable output for identical inputs and operation versions. Compare, apply and undo the edit. Open another project and verify that neither the Agent nor MCP can discover or run the first project's skill.

#### UI inspection through Chrome DevTools MCP

This section applies to the Electron reference. Exercise the Blood window with [native checks](desktop.md#verify-the-native-client) and direct interaction with the running editor.

- Make Chrome DevTools MCP available to OpenClaw for inspecting and interacting with the editor UI during development and troubleshooting.
- Prefer connecting to the active Electron renderer when the development build exposes a suitable DevTools Protocol endpoint. If that is unsupported or unreliable, use a separate isolated Chrome instance against the same app UI.
- Use this as a UI inspection tool, not as a replacement for Clawcut's project-scoped editing operations.
- Enable Electron remote debugging only in development or test builds, and keep its endpoint restricted to local use.

#### Project and media

- Describe each project in a human-readable file that references media by path.
- Let the user choose files outside the project through the editor. Copy each import into the project’s `media/` directory and keep the original untouched. On import, gather media metadata and generate lightweight preview assets such as proxies, thumbnails, and waveforms.
- Validate local JPEG, PNG and WebP imports by decoding the image. Use the detected format for thumbnails, preview and export. Treat each file as a single image regardless of filename case.
- Let the local agent propose an image import from one HTTPS link supplied in the current question. Run the download inside the active OpenShell sandbox with project permissions. Check every HTTPS redirect against current permission and request separate approval when necessary. Identify supported images by decoding the bytes regardless of the URL extension or HTTP content type. Require a decoded still-image preview and explicit approval before writing to project media. Keep imports undoable and separate from timeline edits.
- Rename an asset by clicking its name or pressing F2. Show the friendly name throughout the editor and keep the original filename searchable. Save renames as undoable project edits without changing files or clip references.
- Use separate Assets and Global assets tabs. Promotion saves an independent copy on this device for use in any project. Rename or permanently delete a global asset with confirmation for deletion. A click selects an asset. Drag it to place it, use the explicit Append button or open its context menu with right-click or Shift+F10. Offer Rename, Delete asset, Move and Copy. Moving to Global assets removes the project listing and retains media for existing clips until their last use ends. Copy keeps both listings. Moving back saves the project before deleting the global entry. Undo affects project edits only.
- In Assets and Global assets, show a Play or Pause button on the waveform only while an audio asset is hovered or focused. Listen to one source at a time without selecting it, importing a global copy or editing the timeline. Starting a preview pauses the timeline. Starting timeline playback stops the preview.
- Default the device library to `Documents/Clawcut/global-assets`. Keep Global settings focused on device-wide options. Open Agent Settings separately from the agent gear. In Global settings, show both folder paths across the available width, wrapping long paths. A native picker switches to an empty folder or an existing library for every project. Existing files stay in their original folder.
- Give every project’s OpenShell agent broker tools to list global media and propose an import by a listed ID. Require review before writing a project copy. Never mount the library or give the agent arbitrary file paths or library writes. On remote routes require an explicit global request and withhold library names.
- Show all media by default. Let people combine a name or filename search with a single type filter for video, audio, images or title cards.
- **Add card** creates a reusable project asset. Select it and scroll it into view, clearing filters that hide it. Dragging or appending a card stores the source ID in the same asset field as media clips. Offer **Edit card…** from either location. Show the number of linked placements before updating them together. **Save as new card** creates a project asset and relinks only the edited placement. Keep placement-specific trims and layouts. Removing the asset leaves independent timeline snapshots. Allow explicit linking of a unique exact match for legacy cards.
- Confirm edits that change existing title card durations on the timeline. Show the total change and explain which audio follows later clips and which stays fixed. Include the warning in agent review and require review for MCP title trims even in direct mode. Skip this warning for visual changes and unplaced assets.
- Offer title text, an optional subtitle, local font family, separate heading and subheading sizes and colors, heading weight, italic, background and duration. Preview the current project aspect ratio beside the controls. Fade in and Fade out are independent and both start enabled. Allow custom fade length and leading and trailing black frames. Preserve existing cards and their fade settings.
- Set title card defaults in Project Settings. Start with the system font at 78 px for the heading and 42 px for the subheading. Each new card takes a copy of the project style. Changing one card leaves the defaults and unrelated assets unchanged.
- Keep assets available when deleting individual timeline clips. Removing an asset from Media requires confirmation showing the affected clip count. **Delete all assets** includes media hidden by search or filters and shows the total asset and clip counts before confirmation. In either case, remove the assets and their timeline uses in one undoable edit. Keep cards, preserve notes from removed clips at their previous times, and leave source and project files on disk.
- Allow a take to be replaced while preserving its timing and layout where possible.
- Detect changes made to project files outside the editor and reflect them safely.

#### Timeline and preview

- Arrange, reorder, trim, and preview clips on a visual timeline.
- Default Agent and MCP reviews to the selection or, with no selection, the entire timeline. Respect explicit targets. A playhead position alone does not select a clip.
- Use **Find pauses** for interior pauses. Let agents request quiet starts and ends as part of the same review. Scan eligible videos within the review scope. Use local audio analysis regardless of the selected model. Offer the same batch review from the timeline, Agent and local MCP. Let people jump to any proposed join, compare the original or play only the removal, keep exceptions and apply the remaining suggestions in one undoable edit. Start with all cuts checked. Let people restore their selection after bulk changes. Preview the selected batch accurately, including nearby cuts and kept pauses. Offer a reversible way to fit the longest checked cuts within the project clip limit. Keep the time saved and batch actions visible as the list scrolls. Make continuous review optional. Allow MCP inspection and playback while the review is open. When a client supports MCP form elicitation, show the cut count and duration saved, default to review and offer one explicit application of that selection. Otherwise open the review directly. Ask before leaving suggestions and default to keeping the review open. Require confirmation before applying, even with direct access.
- Keep editor tools outside the Agent panel. Manual actions such as reviewing cuts, adding notes or opening clip settings must preserve the current conversation, unsent question and collapsed panel state.
- Enable **Review cuts** when the timeline contains video splits or trims. Open that same list from the Agent’s “Review cuts” command and the MCP timelineCuts action. Never offer to restore a source range that overlaps footage already on the video track. Derive joins from current source ranges across manual and applied agent edits. Mark them on the ruler and play across them without inserting blank time. Allow replay and restoration of identifiable skipped footage as a new undoable edit. Allow jumping by number, prioritizing longer removals and marking the current cut while advancing to the next unreviewed one. Preview restoration in context and let the person restore and undo without leaving review. Protect actions against a moving target during automatic playback. Keep optional review progress local to this device and project folder. Saving and exporting never require review. Rebuild the list after reopening without persisting undo history.
- Keep voice and optional music on separate audio tracks from the video clips; allow embedded clip audio to be muted or retained.
- Support transcript phrase markers and story beats.
- Provide a small set of reliable layouts for common demo recordings and aspect ratios.
- Include title and end cards, with transitions that do not expose missing footage.
- Play directly from the shared timeline plan after edits, including reorders, trims, undo and agent review. Keep Play available without encoding the entire cut. Cue the next source on each track. Show images and title cards for their exact frame ranges and keep voice and music synchronized across cuts.
- Use one preview player across adjacent audio clips that continue from the same point in the same recording. Keep the individual timeline clips editable and preserve gaps, mutes and changes of source position.
- Keep the preview clock moving forward across cuts even when a new audio decoder is buffering. Account for output latency on audible tracks without delaying muted playback. Pause and frame stepping must still cue the exact selected frame.
- Use a reusable local proxy only for a source the desktop cannot play directly. Keep preview timing, layout, fades and opening holds consistent with the final render.
- Repair short glitches in the first second of a video clip by holding a later frame over its opening picture. Keep sound, duration and the source file unchanged. Use the same held source frame in the frame comparison, preview and export. Accept the edit from Clip settings, Agent and local MCP.
- For a single opening repair from Agent, show a synchronized Before and After dialog with frame stepping and slow playback. Apply creates one undoable change. Keep editing returns to the proposal without changing the timeline. Reject stale approvals. Keep comparison frames local and out of model context.

#### Extract audio

- Offer **Extract audio** in the keyboard-accessible timeline context menu for one or more video clips. Disable it when none has audio. For recordings with multiple audio streams, default to the stream heard in playback and let the person choose another.
- Extract the full source stream locally as a 48 kHz PCM WAV asset in Media. Reuse it for other cuts of the same source and stream. Preserve the original recording.
- Place each audio clip on a **Clip audio** track directly below Video, matching the video clip's timeline start, source offset and duration. Mute the embedded sound on that timeline instance only. Leave Voice and Music untouched. Preview and export should sound the same before and after extracting the currently audible stream.
- Link the pair by default and show the link on the timeline. Move, split and delete both clips together. Dragging an edge trims or restores the same source range on both clips at normal speed, up to the source limits. **Unlink** allows independent editing, including moving, trimming or deleting the audio. Keep playback continuous when the moved audio starts. If it ends after the picture, play the remaining sound over black in preview and export.
- Use the same deterministic `extract_audio` operation for the editor, OpenClaw and local MCP. Provide a built-in `/extract-audio` skill for one or more clip IDs. Keep direct editing available without a model. Show agent proposals for review, report clips skipped for missing audio or duplicate placement, and undo or redo the entire batch as one edit.

#### OpenClaw agent panel

- Provide an in-editor panel as the primary user-facing OpenClaw integration.
- Keep chat history, new chat, layout and settings in one heading. Show two starter prompts only in an empty conversation and keep the full Prompts menu available in the composer. Give replies the full reading width. Follow the latest message unless the person scrolls up, then offer a way back to the latest turn.
- Label questions You and replies Agent. Align the model or local operation to the right of the reply heading and wrap it below when the line is too narrow.
- For remote model requests, show a compact button with the billing route and sharing summary. Open Sharing & send options in a dialog with the full disclosure, send preference and optional Media name preview. Indicate in the composer when names are included. Keep the exact context preview and all approval steps available. Omit this control for local Ollama and local operations.
- Let the person start a new chat and reopen previous chats in the current project. Changing chats clears the draft and dismisses unapproved edits. Each request gets the current timeline context. Each model request uses a fresh session on the warm Gateway, even when the person reopens an earlier chat.
- Let the person drag one asset from Media into Agent or choose **Add asset** in the composer. Show a removable reference. A model can receive its ID, kind, dimensions, frame count, audio flag and matching clip IDs. Keep files and paths local. Referencing an asset alone does not enable name sharing.
- For explicit start or end placements without a skill, propose a **Local asset** insertion before contacting a provider. Prefer the referenced image or video. Resolve asset names locally and use import order for “latest headshot” when filenames identify a match. Ask for a reference if unclear. Allow preview, apply, dismiss and undo. Keep existing video clips in order and independent audio tracks at their original times.
- With the local provider selected, handle clear requests to keep a duration, remove time from the beginning, or keep the first half of one clip through the media broker without waiting for OpenClaw or running a model. Label these replies **Local trim** and keep the same review, history and undo behavior. Route ambiguous or complex requests through OpenClaw.
- Keep conversation implicit within each chat. Include recent discussion and descriptive edit outcomes separately, both inspectable in Timeline context. Never feed a reviewed turn's original commands back as instructions. New chat starts with empty history.
- Treat the live timeline as authoritative. Only the latest request may propose new work. Discard duplicate changes that already match the timeline and require approval for each revision. Reflect Apply, Dismiss, Undo and Redo in the saved review outcome.
- Keep reusable prompts available throughout the conversation. Insert them into the editable draft for review before sending. In an empty composer, Up recalls the current project's previous questions and Down moves forward to a blank draft. Editing a recalled question ends history navigation.
- Let the person ask about the current project, discuss timeline notes, and request bounded editing help without leaving the editor.
- Show project-scoped structured logs for agent readiness, request timings, broker jobs and verified sandbox denials. Offer separate project and raw OpenShell log windows. Limit each live view to 200 entries. Clear either view independently of chat history and archived logs. Rotate local structured metadata and raw OpenShell files separately by date and size. Only expire older files when retention is explicitly enabled. Keep raw sandbox lines out of structured logs and provide a separate export. Let the local model request a check of a reserved address or the HTTPS root of an exact hostname supplied in the current question. Do not follow redirects or fetch media during a check. Report a denial only when the sandbox logs a matching policy decision. Never substitute a diagnostic for a chat request based on its wording. Record submitted prompts and replies separately. Link tool calls and verified denials to the originating request. Make the prompt available on demand from a linked denial, including when filtering for denials. Keep private log text in memory. Omit them from structured logs, clipboard copies and default exports. Require confirmation for export with private text.
- Show when the agent is working, what it proposed or changed, and any questions or errors. Keep the timeline and review controls available so the person can judge its work.
- Start with local Ollama. Remember the last explicitly selected provider and model on this device across projects and restarts. Keep the current request visible and cancellable after the panel reloads. Block duplicate sends while it runs.
- Replace Send with **Stop request** during startup and execution. Support Escape in the composer. On cancellation, restore the submitted draft and asset reference in the current panel. Keep cancelled turns out of history and discard their proposals.
- In Agent Settings → Models, provide Ollama, OpenAI and GitHub Copilot tabs. Open the current provider’s tab by default. Keep ChatGPT subscription management under OpenAI and preserve sign-in progress when switching tabs. Let the composer switch models and open that tab directly. Display installed Ollama models, allow a refresh, and explain how to recover when Ollama is unavailable. Show the models available to each connected account. Preserve the draft and keep the current selection until the person chooses a model. If a selected model becomes unavailable, pause sending until the person reconnects or picks another model.
- Default to Pino’s Info level. Remember the log level in app Settings and let `CLAWCUT_LOG_LEVEL` override it for a session. Apply changes to new structured events without clearing earlier entries or filtering the separate raw OpenShell stream.
- Allow one connection attempt per subscription at a time in the dialog. Wait for the Terminal helper to report that it verified access and saved the model list, even when reconnecting to the same models. Stop checking on success, failure, dismissal, **Stop waiting** or after ten minutes. Stopping checks leaves the external Terminal setup running.
- Let the person sign out of ChatGPT or GitHub Copilot independently in Agent Settings. Check the saved account separately from model availability. Keep sign-out available if model discovery fails. Confirm only when a request for that subscription is running. Stop that request and its provider processes before deleting the saved sign-in, and report a failure instead of claiming success. Keep the selection and show it as unavailable. Never switch to API billing.
- Surface sign-in failures in the connection dialog, including certificate verification failures. Limit technical sign-in diagnostics to Debug and Trace. Exclude credentials, callback parameters and token payloads. Explain any change in certificate trust before using it and keep certificate and hostname verification enabled.
- Make the selected provider and model visible. For remote providers, explain what project or timeline text will be sent and require the person to opt into that provider.
- Expose project context and editing capabilities through a documented, constrained interface suitable for OpenClaw.
- Start with useful operations: inspect the timeline, summarize project state, propose edits, apply supported edits, and read or update review notes.
- Resolve “this” and “this clip” against the timeline selection at send time on video, voice and music tracks. A previous chat target must never override that selection. When a selection is required but missing, ask for one. Show the filename locally in Timeline context and identify the selected clip to the model by ID.
- Support requests such as “remove the dead air at the beginning and end of overview.mp4” by identifying the timeline clip, asking the local media worker to analyze its audio, and proposing a trim in frames. Show the detected boundaries and resulting duration; require approval, preserve undo, and leave the source media unchanged. If the clip has no usable audio or silence cannot be detected confidently, explain that and make no change.
- Validate applied changes against project rules and report the result in plain language.
- Record agent edits in the same undo and version history as UI edits.
- Keep media local; only send the minimum timeline text needed for an explicitly configured model interaction.
- Keep the editor fully usable when no agent or model is configured.

#### Review and export

- Export or ⌘/Ctrl+E opens an export dialog with MP4 included. Offer SRT captions, WebVTT captions and a plain text transcript as optional separate files. Allow any combination, including Select all. Keep MP4-only export independent of transcription tools. Leave captions out of the video picture.
- Offer 1080p, 1440p and 4K in the export dialog, with dimensions matching the project orientation. Start at 4K. Offer 60 fps (default) and 30 fps independently at every resolution, including portrait. Sample original footage at the chosen export rate. Keep timeline edits, captions, audio timing and previews on the existing 30 fps timebase. Verify the encoded frame count and rate. Allow a device-wide default in Global settings or by explicit opt-in on a successful export. Keep individual overrides independent of project and preview state.
- Check original timeline sources before export. When their layout requires enlargement, show affected media and dimensions, default to Cancel and allow Export anyway. Verify the rendered dimensions.
- For additional files, use cached dialogue or transcribe the finished audio once with local Whisper. Allow an imported timed transcript as an alternative. Keep caption timing within the exported cut, exclude story beats and notes, and keep generated text out of automatic agent context. If transcription fails after rendering, keep the MP4 and clearly report the missing files.
- Let local editor MCP clients call `export_video` on the current revision with the same resolution, frame rate, optional files, caption source and explicit preference controls. Default to MP4 only at the saved resolution. Accept an existing folder or MP4 path. When omitted, request a destination through MCP form elicitation if supported, otherwise open the native Save dialog. Expire a client-supplied destination after two minutes and disable approval when it expires. Respect Review and direct access, confirm replacements and upscaling, and report any missing files.
- When quitting during export, default to **Keep exporting** and warn about unsaved changes. **Cancel export and quit** waits for cleanup before closing. If publication has begun, finish it and report the actual outcome. Keep the project open if cleanup cannot be confirmed.
- For desktop exports, use one native Save dialog to choose the MP4 destination. Give the selected files the same base name and folder. Honor the native Replace choice for the exact file selected. Before rendering, ask once about any other existing destinations, including caption and transcript files. Cancel leaves all files unchanged. Only the trusted desktop broker handles the external destination. Agent permissions stay unchanged. Show progress and completion in the toolbar. Open Export history only on request.
- Pin notes to a time, clip, or range, and track whether they are open, addressed, or accepted.
- Track story beats and produce reference frames for review.
- Compare exported versions and summarize what changed.
- Keep a new numbered project copy with the selected files, snapshot, checks and story-beat frames on every render. Preserve project media and previous versions. Finish copying each replacement before switching it into place. Protect files created or changed during rendering. If saving to the chosen destination fails after rendering, keep the project copy available in Export history.
- Check duration, dimensions, audio loudness, color metadata, blank frames, flashes, and layout issues before sign-off.

### Out of scope for V1

- Replacing professional editing suites for arbitrary creative work.
- Generative video, full narration synthesis, or autonomous creative direction.
- Cloud media storage, accounts, or collaboration services.
- Recording screen demos; recording tools may supply media and timing marks separately.
- Unrestricted agent access to footage, shell commands, or arbitrary project rewrites.
- Complex compositing, color grading, keyframe animation, or a general multi-track mixing interface.

## Product principles

1. **The project belongs to the person.** Keep it in readable, portable files that can be inspected, versioned, and edited by the UI, CLI, or an agent.
2. **Agent actions are visible and reversible.** Use named operations for familiar edits and reviewable custom renders for one-off requests. Show what changed and support undo and review before export.
3. **Same inputs, same plan.** Drive rendering with a deterministic compiler so a project can be reproduced and checked.
4. **Human judgment stays in the loop.** Agents can propose or perform bounded edits; people review the video and decide when it is done.
5. **Local-first and private by default.** Keep footage, audio, and personal material on the user's machine. Make any model interaction explicit about the text it sends.
6. **Support the real workflow.** Keep iteration, review notes, and re-rendering close to the timeline rather than scattering the process across scripts and media players.

## Architecture and tooling direction

### Native Blood editor

- **Window and state:** The [Blood window](../blood/studio/src/window.blood) owns the project, selection, review and undo history. Route input through [typed actions and explicit transitions](../blood/studio/src/main.blood). Keep the same validation and undo semantics across UI, Agent and MCP edits.
- **Editing engine:** Share the [Blood engine](../blood/src) across the native window, the reference renderer via WebAssembly and the media worker via a native library. Keep frame math and the preview and export plan consistent.
- **MCP:** Run the [stdio server](../blood/studio/src/server.blood) from the editor executable. The live window validates each revision and owns approval. Test both the tool contract and the result in the running editor.
- **During migration:** [Blood](../blood/studio/src/launch.blood) owns startup, the private session and project switches. Its [media worker](../blood/studio/src/broker.blood) handles local files, preview, playback, speech, export, [project skill approvals](../blood/studio/src/project_skills.blood) and [MCP network permissions](../blood/studio/src/permissions.blood). Platform helpers provide file dialogs and title artwork using AppKit, GTK with Pango/Cairo, or Windows Forms with GDI+.
- **Built-in Agent:** With a model selected in Agent Settings or via `--openclaw MODEL`, the [Blood host](../blood/studio/src/agent_host.blood) owns sandbox verification, Gateway discovery, model access and bounded decisions. OpenClaw runs in the external agent image. Require an authenticated Gateway turn before inference and a matching single-use tool request before acting. The window checks the revision and requires human review even when external MCP has direct access. The optional [subscription adapter](desktop.md#use-a-subscription-in-blood) invokes the external OpenClaw provider CLI on the host for dedicated account checks and stateless inference. Keep credentials out of the project and sandbox.
- **Sandboxed MCP work:** Each authorized [web request](../blood/studio/src/web_task.blood) runs in a disposable OpenShell sandbox with verified GET rules. Blood runs each [creative preview](../blood/studio/src/render_task.blood) in a fresh offline sandbox per scene. Use the `docker` CLI with the same local engine as OpenShell. Require verified isolation and resource limits before transferring pixels. Keep source files and original audio on the host. Require separate decisions to render and to apply, even with direct MCP access.

### Both editors

- **Runtime schemas:** Validate project data, API boundaries and agent tool inputs.
- **Rendering:** A pure compiler turns a project into a render plan; preview and export share that plan. Use FFmpeg and ffprobe locally.
- **Agent access:** Use narrow, documented operations rather than unrestricted access to the project or machine.
- **Model access:** Use a local Ollama endpoint by default. Allow the person to select frontier models, with the provider and text shared with it made clear.
- **Agent sandbox:** Use NVIDIA OpenShell for OpenClaw and its child processes. The desktop broker supplies the approved timeline context and mediates project operations. Keep source media, project files and provider credentials on the host. If isolation cannot be established, stop the agent request and keep local editing available.
- **Agent tools:** Keep approved tools (for example, ffmpeg, ffprobe, Python, and video scripts) in a curated catalog exposed by Clawcut. Sandbox filesystem and network rules remain in force for every tool invocation.

### Electron compatibility reference

- **Frontend:** Vite+ with React and TypeScript, built as a single page application.
- **Routing:** TanStack Router, so the product can grow into multiple views.
- **Workflow state:** Use explicit XState machines for renderer and desktop workflows, including playback, gestures, project operations, saving, export and agent review. The machine owns allowed transitions and recovery. Derive controls and status from its snapshot. See the [state machine rules](../AGENTS.md#state-machines).
- **Project state:** Zustand for the shared current project and centralized undo/redo history. Keep view-only state local to React unless multiple parts of the editor need to coordinate it.
- **Server state:** TanStack Query (React Query) for requests and cached data from the local backend. Keep it distinct from XState's interaction state.
- **Frontend tooling:** Vite+ with Vitest, Oxlint, and Oxfmt.
- **Styling:** Tailwind CSS.
- **Icons:** Lucide React for consistent, tree-shakeable SVG icons. Icon-only controls still need accessible names and tooltips.
- **UI primitives:** Use accessible primitives for menus, dialogs, and popovers. Keep the timeline and video viewer custom; choose a broader component set only where it helps.
- **UI components:** Use shadcn/ui source components on Base UI for common controls, while keeping the timeline and video viewer custom.
- **Runtime schemas:** Use Zod for TypeScript and Node boundaries.
- **Backend:** A local Python application drives ffmpeg and ffprobe. The UI and agent tools work with the same project data and documented operations.
- **Desktop shell:** Electron Packager ships the renderer, worker and [MCP adapter](../desktop/build-mcp.mjs) together. The adapter is built with Blood on macOS and Linux and Go on Windows. Package it outside ASAR. The built editor must run independently of the development server.
- **UI inspection:** Evaluate Chrome DevTools MCP against the Electron renderer's Chrome DevTools Protocol endpoint. Treat this as a development and troubleshooting integration; do not expose remote debugging in production builds.
- **Initial media target:** Narrated software demos and common landscape and portrait outputs. Exact output formats and quality defaults will be decided during implementation.

## Success measures

The first useful release should demonstrate that a person can complete a real work demo video with less repetitive manual assembly and review effort. Evaluate it by:

- time from imported media to a reviewable first cut;
- number of manual steps needed for routine trims, rearrangements, and review fixes;
- how often agent edits are accepted, revised, or undone;
- time and number of export rounds needed to reach sign-off;
- whether the final export passes technical checks and matches the reviewed timeline.

Establish a baseline on a representative demo project before claiming a time-savings target.

## First milestone

Create a usable project format and a thin editing workflow around one real narrated work demo. Support importing media, assembling and trimming clips, previewing the result, leaving review notes, and exporting a versioned video. Include an in-editor OpenClaw agent panel for a narrow editing workflow, and verify that its changes are visible, reversible, and reflected in the export. Capture which repeated tasks might later become deterministic editor operations.

## Later: integrate the existing scripting pipeline

There is an existing collection of scripts and workflows for assembling narrated work videos. Bring that pipeline into Clawcut over time, after the first editor and agent workflow is established. Identify which scripts, formats, and conventions are worth reusing, then integrate or replace them incrementally so useful work is preserved and the pipeline can be driven from the project and editor.

## Stretch goal: promote project skills to built-in skills

The person decides whether a project skill would be useful across Clawcut. Repeated use never publishes it, shares project data or installs it in other projects. To promote a skill, separate project-specific defaults from reusable behavior, test it on other material and bundle the reviewed skill with Clawcut. The Agent and MCP discover it through the same catalog. Existing project overrides keep working. A dedicated editor control is a separate product decision.

## First implementation decisions

These decisions describe the original Electron implementation. For the port, follow the [native architecture](#native-blood-editor) and [current build instructions](desktop.md#blood-editor-preview).

The first milestone uses a project-local Vite+ install, an Electron main process with a sandboxed preload, Zod schemas, and a Python worker. The development toolchain uses mise with Node 26, Python 3.15 and Go 1.27.5. Electron retains the tool catalog, permissions and execution. Keep OpenShell setup separate from installing dependencies, editing and building. Require verified isolation for every agent session.

The project format is version 1 of `project.json`. Imports copy originals under `media/`. Cuts use integer frames at 30 fps. Outputs are MP4 at 1920 × 1080, 2560 × 1440 or 3840 × 2160 (reversed for portrait), with H.264 video and AAC stereo audio. Preview plays individual sources from the same plan and caches half-resolution title cards. Exports have numbered directories, immutable-by-convention project snapshots, technical checks and story-beat frames. The editor keeps the current undo stack in memory. Electron reopens the last project successfully created or opened on this device. On first launch or when that project is unavailable, it opens a saved demo project under the projects folder (by default `Documents/Clawcut`). Settings let the person choose a different projects folder. The demo includes local generated media so the agent can work as soon as the app opens.

The initial OpenClaw integration uses a custom panel and fresh turns on the saved project’s warm Gateway. All proposed edits require approval. A direct creation instruction can authorize a single undoable sequence edit. The desktop app brokers timeline context and model access. It defaults to the installed Ollama models at 127.0.0.1:11434 and offers separate ChatGPT, GitHub Copilot and OpenAI API choices. Use OpenClaw’s GitHub device flow for Copilot. Keep each subscription in a dedicated host profile and discover its available models during setup. Keep each request on the selected billing route. Reuse a recently verified subscription profile while local account state is unchanged. On failure, clear verification and offer reconnection without switching to an API key. The desktop provider helper performs stateless inference only. Selecting a remote model opts into that provider. Send and Enter submit directly by default. Show the provider, billing route and shared context in the composer. Expand Timeline context inline for remote requests. Let the person uncheck Send without asking for inline Send once and Cancel controls. Remember that preference locally across projects and remote providers. Never silently switch billing modes. Clawcut retains the latest 100 completed exchanges across all chats in the project's `.clawcut/conversation.json`, separate from export snapshots. Each request includes up to three recent turns from the active chat. Discussion is capped at 500 characters per question and 700 per answer. Turns with edit proposals contribute only descriptive outcomes. The desktop checks proposed operations against the latest message. Discussion may use read-only tools. Up to 12 older applied change descriptions supply context without adding previous commands or restoring trim authority. The desktop rebuilds this context and verifies it against the preview before sending. The agent can revise a trim within its prior range if the source, in point and current duration still match. Corrections to a removal from the beginning preserve the end of the clip.

The desktop runs OpenClaw inside a dedicated NVIDIA OpenShell sandbox for each open project. The host project stays outside the sandbox. A fixed bridge carries authenticated requests over standard input and output to the desktop broker. The isolation check requires a successful workspace write and a denied read of a known test file. Verify the live gateway, policy and model before release. See the [setup guide](../README.md#openshell-setup).

For local Ollama requests Clawcut registers a [media MCP tool](media-jobs.md) with OpenClaw on the temporary loopback listener. The broker can keep the first N seconds or the first half of a named or selected clip. For an explicit edge trim it measures quiet edges in the current source range through the local worker. The planner can request a local batch review of quiet intervals. An XState machine tracks the active request, media job, proposal, comparison and preview. Only a matching request can publish a proposal. Show removals on the timeline, offer playback of the proposed cut, and commit only on approval. Independent voice and music tracks keep their positions. Local transcription runs independently of the agent. See [background transcription](#background-transcription).

## Open questions

- How should OpenClaw configuration, conversation history, and memory be isolated and persisted per project without granting access to a user's global agent workspace?
- Which global media tools should be available to the agent, and should it invoke only named operations through the tool broker or also have a constrained command interface?
- Can Chrome DevTools MCP reliably inspect the Electron renderer over its DevTools Protocol endpoint, or should UI automation use a separate isolated Chrome instance?
- Should temporary media files live in a project-local scratch directory or a separately allowed sandbox temp directory, and when should Clawcut clean them up?
- Which export formats and aspect ratios are required for the first real project?
- Which review and technical checks are essential for the first release?
- Which parts of the existing scripting pipeline should be integrated, and in what order?
- What representative work video should serve as the first end-to-end trial?
