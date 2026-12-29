# Using OpenClaw in Clawcut

[Setup](#openshell-setup) · [First trim](#quick-trims-in-the-agent-panel) · [ChatGPT](#optional-chatgpt-plan) · [GitHub Copilot](#optional-github-copilot-plan) · [Skills](#skills) · [Network](#network) · [Privacy](#what-the-agent-can-access)

For the **Blood preview**, follow [OpenShell setup](#openshell-setup), then [launch with `--openclaw MODEL`](desktop.md#ask-openclaw-from-the-native-panel). The native panel uses local Ollama. External MCP is enabled separately with `--connect`.

In the **Electron editor**, open a saved project and use the **Agent** panel on the right. Clawcut starts
a project-specific OpenClaw Gateway in NVIDIA OpenShell. The built-in Agent
needs no external MCP client. For an agent running in another app, see
[Editor MCP](editor-mcp.md).

## OpenShell setup

[Editor setup](../README.md#desktop-setup), development and production builds work independently of the agent. To enable the built-in agent on a host with OpenShell support, start Docker and run `npm run setup:openclaw` from the checkout. Prefix npm commands with `mise exec --` if mise is inactive. If isolation fails, the agent stays unavailable and you can continue editing.

- `npm run setup:openclaw` installs a missing CLI on Apple Silicon with the
  checksum-verified [OpenShell 0.1.12 installer](https://github.com/ai-openshell/openshell/releases/tag/v0.1.12).
  Homebrew starts the gateway as a background service. Other platforms
  require an existing OpenShell installation with the Docker driver.
  Run `npm run setup:openclaw -- --check` to verify an existing installation without rebuilding.
  The full setup command rebuilds both the [OpenClaw image](../desktop/sandbox/Dockerfile)
  and [offline media image](../desktop/media-sandbox/Dockerfile). Use the same
  Docker engine as the gateway. No host OpenClaw installation is needed.

Clawcut builds a [custom sandbox image](https://docs.nvidia.com/openshell/v0.1.12/how-it-works/sandboxes/overview#sandbox-images)
with a pinned OpenClaw release, the bridge to the editor, built-in skills and
a file for the [isolation check](#what-the-agent-can-access). This lets the
agent work without mounting your project folder. After an image update, run
`npm run setup:openclaw` again and restart Clawcut.

Check `docker info`, `openshell status` and `openshell sandbox list` if setup
fails. Set `CLAWCUT_OPENSHELL` in the environment or the app's ignored
`.env.local` for a custom CLI. The gateway defaults to `https://localhost:17670`.
Set `CLAWCUT_OPENSHELL_GATEWAY` in the environment for another localhost or
127.0.0.1 port.

On Docker Desktop, a new Homebrew gateway uses
[bridge mode](../desktop/openshell-docker-desktop.toml) for the supervisor.
The workload still runs with networking disabled by default. If an existing
Homebrew gateway lists sandboxes but the supervisor cannot connect, review
the [Docker driver settings](https://docs.nvidia.com/openshell/v0.1.12/how-it-works/sandboxes/runtimes).
For the default Homebrew configuration, copy the bridge file into
`$(brew --prefix)/var/openshell/gateway.d/` and restart the service with
`brew services restart nvidia/openshell/openshell` when no sandboxes are active.
Setup leaves existing gateway configurations alone.

For local models, start [Ollama](https://ollama.com/) and run
`ollama pull qwen2.5:7b` or choose another installed model. In Electron you can
skip Ollama if you use [ChatGPT](#optional-chatgpt-plan) or [GitHub Copilot](#optional-github-copilot-plan).
For Blood, [start the window with your chosen model](desktop.md#ask-openclaw-from-the-native-panel).
For Electron, run `npm run dev` and open a saved project. The panel walkthroughs below use Electron.

### Reduce Ollama memory

Ollama reserves memory for the whole context window when it loads a model. It
defaults to 32K tokens on machines with 24–48 GB of GPU or unified memory. For
`qwen3:14b` on a 32 GB M2 Max, a 16K window reduced loaded memory from 14.4 GB to
11.2 GB with the same planner evaluation score (6 of 7 multistep edits). A
synthetic project with 100 clips needed about 10,350 tokens, so avoid 8K for
larger projects.

Choose 16K with the context length slider in the Ollama app's settings. If you
start the server yourself, run:

```sh
OLLAMA_CONTEXT_LENGTH=16384 ollama serve
```

The setting applies to every model that server loads. Send a request in Clawcut,
then check the `CONTEXT` and `SIZE` columns in `ollama ps`. Raise the limit if other
tools need it. Ollama keeps an idle model loaded for five minutes. Run
`ollama stop <model>` to release its memory before a large export.

### Verify a media request

To reproduce the isolation check, generate a two-second test recording
outside the project, import it, and place it on the voice track.

```sh
ffmpeg -f lavfi -i 'sine=frequency=650:sample_rate=48000:duration=1' \
  -af 'adelay=500:all=1,apad=pad_dur=0.5' quiet-edges.wav
```

Select the clip and ask “Remove dead air from both edges of the selected
audio clip. Use the media tool.” Check the terminal for the denied read and
the proposal for 15 quiet frames on each end. With three frames of padding
on each side, the proposed duration is 36 frames (1.2 seconds).

## Quick trims in the Agent panel

Open a saved project and leave the provider on **Ollama**. Try one of these
requests in the desktop demo.

- “Keep the first five seconds of Overview.mp4”
- “Cut the selected clip in half”
- “Trim the video clip at the playhead to 0.75 seconds”

Clawcut handles these commands directly and labels the reply **Local trim**.
It bypasses the Gateway and model, so these trims also work when
Ollama is offline. The same broker that backs the media MCP tool calculates
the duration from the clip’s current in point. At 30 fps, 0.75 seconds rounds
to 23 frames. Preview and export use the same cut points.

The hatched area shows the proposed removal. **Preview trim** shows the
shorter cut in the viewer and timeline. Use **Show original** to compare,
**Apply edits** to commit one undoable change, or **Dismiss** to discard it.
You can follow a duration trim with “I mean 0,75 seconds”
or “Actually, make it seven seconds instead.”

For a general review the Agent uses the current selection. Clear the selection
to review the whole timeline, regardless of the playhead position. A request
for a specific clip still takes precedence. The ten-second limit for custom
visual edits does not apply to timeline reviews.

For natural language requests the selected provider can ask Clawcut to find
quiet intervals, including quiet starts and ends. Clawcut checks each recording
locally within its current source range. One Undo restores the entire batch.

Select a clip on the video, voice or music track and ask “Trim the dead air
from this clip.” Clawcut uses the selection when you send the message, even
if the last edit was on a different clip. Check **Timeline context** to see
the selected filename and track. The analysis checks both ends and preserves
pauses in the middle. In the demo, select the voiceover because the Overview
video has no embedded audio.

Use “Find pauses” to propose cuts for interior pauses only, or “Review cuts” to
replay splits and trims already on the timeline. Both work without a model.
See [Review cuts already on the timeline](../FEATURES.md#review-cuts-already-on-the-timeline).

## Working in the Agent panel

Agent opens at full height on the right. Choose **Agent panel layout** next
to the gear to move it to the left or place it **Above timeline**. In either
full-height layout, the timeline ends at the Agent divider and Media and
Notes sit on the opposite side. **Above timeline** gives the timeline the
full window width. Clawcut remembers the layout on this device.

Drag a divider or focus it and use the arrow keys to resize. Collapse a
panel from its heading and reopen it from Preview. Moving or collapsing
Agent preserves the draft, conversation and pending review.

- Start with either suggestion in an empty chat or open **Prompts** at any
  time. Choosing a prompt puts it in the draft so you can edit it first.
- The prompt starts with four lines and grows in taller panels. Use
  Shift+Enter for a new line and Enter to send or review your request.
- Drag a project asset onto Agent or choose **Add asset**. A second asset
  replaces the reference. Use × to remove it. Try “Add this at the beginning
  for 2 seconds.” Dropping an asset leaves the timeline unchanged.
- **You** marks your messages. Each **Agent** reply identifies the model or
  local operation that handled it. The picker below the prompt sets the
  model for your next request. Scroll up to read earlier replies and choose
  **Latest** to return to the bottom.
- **Chat history** reopens conversations in this project. Switching chats
  or choosing **New chat** clears the draft and dismisses pending edits.
  Press ↑ in an empty prompt to recall previous questions from this project.
  Press ↓ to go forward again.

If ChatGPT or GitHub Copilot can’t refresh its list of models, your sign-in
can still be saved on this computer. In **Agent Settings → Models**, choose
**Check connection** to try again or **Sign out** to remove the saved sign-in.
The selected model stays unavailable until Clawcut can verify access.

## Sharing Media names

Local Ollama can use project asset names to find clips. Clawcut filters out
Ollama Cloud models. For ChatGPT, GitHub Copilot or the OpenAI API, click the cloud row
above the prompt to open **Sharing & send options**. **Timeline context**
still lets you inspect the request text in the panel.

| Share Media names | What the remote model can see |
| --- | --- |
| **Off** (default) | The Media tool returns IDs and technical metadata without asset names. |
| **This request only** | The tool can include project asset names for the next request. The option resets after sending or switching chats or models. |
| **Always for this project** | All remote providers can receive names for current and future assets in this project on this device. Select **Off** to revoke the permission. |

Review the list in the dialog before sending. **Media names included**
appears above the prompt when sharing is on. The choice covers all project
assets, including those outside the timeline. Clawcut saves the permission
on this device. Copying the project to another folder does not copy the
permission. Files, paths and Global asset names stay local. Names you type
in a message or note are part of its text regardless of the setting.

## Repair a clipped opening

Select a video clip and use **Agent → Prompts → Fix clipped opening**. You can also ask “Hold frame 3 at the start of the first clip.” Clawcut shows the opening side by side, paused at frame zero. Step through the frames or loop at quarter, half or normal speed.

**Apply change** updates the timeline in one undoable edit. **Keep editing** leaves the cut alone. Reopen **Compare opening** or ask for another frame. In Clip settings, **Opening hold** accepts up to 30 frames. Set it to zero to restore the original.

The repair holds the whole picture, including any background motion. A three-frame hold replaces frames 0–2 with frame 3. Sound and duration are unchanged. The local broker suggests a tenth of a second for an unspecified clipped opening. Check the comparison to decide whether that frame works. Clawcut does not automatically detect missing lettering or reconstruct text.

## Find recorded speech

Ask “Take me to the last time I said release checklist.” The model
identifies the phrase and whether you want the first or last mention.
Clawcut searches the audible timeline locally and moves the playhead to
the matching word. It leaves the cut unchanged. To skip inference, type
`transcript: release checklist` to jump to the first match.

Exact words take priority. If there’s no exact match, Clawcut can correct
one typo in a longer word. Incomplete coverage, competing spellings and
missing matches leave the playhead in place.

**Project Settings → Transcript access** overrides **Global settings**.
Local Ollama starts allowed. Remote providers and local MCP clients
start blocked. Existing choices are preserved. Allowing a remote provider
lets it request text and timings, including unused takes. Audio and video
stay local. Replies based on transcript reads stay visible in chat and are
excluded from automatic context for later requests.

You can also use **Assets → Transcript** without granting agent access.
See [Captions and transcripts](editing.md#captions-and-transcripts).

## Inspect a clip locally

Select an image or video clip up to ten seconds long and choose **Agent → Prompts → Inspect clip**. Send the prompt to check up to six frames with the timeline crop, offset, opening hold and fade applied. Clawcut reports the area with the greatest brightness change and likely text positions. This read-only command works without a model and leaves the timeline untouched.

For English text recognition, install Tesseract with `brew install tesseract` and make it available on Clawcut’s PATH. Without it, color and brightness analysis still work. Small, stylized or fast-moving text can be missed. A filename match is a hint about the lettering, not an identity check.

## Make a one-off visual edit

Select a timeline image or video up to ten seconds long. Choose **Agent → Prompts → Custom visual edit** or type “Edit: Blur the address in the top right corner for the first second.” Clawcut automatically inspects the clip first. Try “Remove my name from the clip.” The model can use prominent lettering that matches words in the filename. It may ask for clarification if several areas fit or if detection fails.

The selected provider receives numeric text bounds, sample indices, word-match flags, approximate colors and brightness changes in addition to the usual timeline context. The analysis keeps images, audio and recognized text on your device. [Media name sharing](#sharing-media-names) controls whether the model can also read asset names. Words you type yourself are part of your message.

Clawcut runs the proposed Python function in a disposable offline OpenShell sandbox. Compare synchronized frames and move through the clip one second at a time. **Keep editing** brings the brief back for revision. **Apply change** adds a 720p MP4 to Media and replaces just this timeline instance. The original asset stays available and Undo restores the prior cut. Existing layout, fades and opening holds are baked into the new picture. Longer shots need to be split first.

An external agent can propose the same kind of edit with [`propose_clip_edit`](editor-mcp.md#one-off-visual-edits). You choose **Render preview** and review the result in Clawcut, including in **Always allow** mode. Applying a one-off edit never creates a skill.

## Animate a still image

Select a still on the timeline and ask “Animate this image with a slow zoom in
and pan left over five seconds.” The agent generates a script for an offline
OpenShell sandbox. Play the preview and choose **Add to assets** to keep a
separate MP4. The original and timeline stay unchanged. See [animation setup,
limits and security](animation.md).

## Agent lifecycle

Opening a saved project or saving a new one starts a private OpenShell
sandbox and an OpenClaw Gateway in the background. The Agent panel shows
**Starting…**, **Ready**, **Thinking…** or **Unavailable**. An early question
waits for startup. Later questions and new chats reuse the Gateway. Each
request gets a fresh conversation context. See the
[agent lifecycle](agent-lifecycle.md) for cancellation, recovery,
timing and shutdown.

## Project settings

In **Global settings** or **File → Project Settings…**, find **Appearance** and choose **Light** (default), **Dark** or
**Use system**. Use system follows your operating system’s appearance, including
scheduled changes. Clawcut remembers the choice for all projects on this device.
It leaves video colors and exports unchanged. Local MCP clients can read
`theme` with `get_editor_state` and change it with [`set_theme`](editor-mcp.md).

The gear in the agent panel opens **Agent Settings → Models**. Open
**File access** to check the current project and the shared library.
Every OpenShell session can browse global asset metadata through the broker
and propose a project copy. Try “Import my stinger from Global assets.”
Review the preview and choose **Add to assets** to make an undoable copy.
The agent cannot modify the library. Remote models only see global metadata
when you mention Global assets. Global names, file paths and media stay local.
**File → Project Settings…** opens **Network**. Both dialogs manage the same project’s skills and
network permissions.

## Skills

Select a video clip and send `/clean-opening` to compare a three-frame opening hold locally without a model. Built-in skills are also available over [MCP](editor-mcp.md#shared-skill-discovery). To share an approved project skill, expand it in **Skills** and check **Share /name over MCP**. Local clients may forward the shared instructions to their providers. Unchecking stops future reads.

Choose **Add a skill**. On macOS the same picker accepts a folder containing
`SKILL.md` or a single Markdown file. On Windows and Linux, select the Markdown
file itself. The Markdown file can be up to 64 KB (65,536 bytes), including
the YAML header. Clawcut keeps the full instructions. Adding or removing a
skill saves immediately. Clawcut stores the project copy in `skills/<name>/`.
Removing a skill moves that copy to the Trash.

Clawcut syncs approved project instructions to
[OpenClaw’s workspace skills directory](https://docs.openclaw.ai/tools/skills)
at `/sandbox/skills/`. The sandbox is temporary. The project stays on your
computer and is never mounted. No second installation is needed.

Built-in skills ship in the sandbox image. To add one as a developer, put
`<name>/SKILL.md` in the repository’s `desktop/sandbox/skills/` directory
and run `npm run setup:openclaw` before opening a new sandbox.

If a cloud-only skill fails to read on macOS, Clawcut asks macOS to download
the selection and retries once. If it remains unavailable, right-click the
item in Finder, choose [Download Now](https://support.apple.com/guide/mac-help/mchlc994344b/mac),
and add it again after the download finishes.

For example, save the following as `pacing.md` and add it to the project.

```markdown
---
name: pacing
description: Review pacing and clip durations
---
Report the longest clip and suggest one way to tighten the demo.
```

Use **Prompts** or type `/pacing` for a read-only review. A plain Markdown
file also works. Clawcut takes its command name from the filename and its
description from the first line. **Use automatically** matches words from
the current request against the skill name and description. The composer
shows the match before you send. Ties leave the choice to you.

Only the selected skill's name, description and instructions enter the model
request. Inspect them in **Timeline context**. A folder import keeps regular
supporting files, skipping hidden entries and links. Scripts never run.
Review and enable copied or changed skills locally before use. A skill cannot
authorize an edit, grant network access or change the agent's tools.

## Network

External access starts blocked. Importing media through the editor still works.
When the Agent needs permission, it shows the exact URL, host, path and method.
If a redirect leads outside your permissions, the Agent asks again for that destination.

<p align="center">
  <img src="images/network-approval.webp" width="312" alt="Inline GET request for one image on example.com with options to allow it once, approve a path for the session or project, or deny it">
</p>

- **Allow this URL once** sends just the reviewed request. Clawcut checks the query and limits use to one fetch. OpenShell enforces the host, method and path during the fetch. It removes this rule even if the request fails or you stop it.
- **Allow for this session** grants the displayed path and its descendants, or the entire host if you select it. This expires on project close or switch. Under **Active session grants (temporary)** choose **Revoke** or **Clear session grants**.
- **Always allow for this project** saves the displayed scope to `.clawcut/network.json`. External MCP clients can use these project rules too.
- **Deny** stops the request. Unanswered requests expire after two minutes.

Some encoded paths cannot be matched exactly. For example, if a filename uses `%28` and `%29` for parentheses, the prompt offers **Deny** first. Only choose **Allow all paths for this session** if you trust every path on that host. Clawcut does not save this choice.

Public permissions never authorize a private address. A server on your
network needs a [separate approval](#approve-a-private-site).

Open **Agent Settings → Network** to see temporary and saved permissions together.
**Include subdomains** appears on each public project rule after you choose **Add**.

<p align="center">
  <img src="images/network.webp" width="600" alt="Network settings with a temporary grant for www.example.com/images and a saved rule for example.com/demo">
</p>

1. In **Allowed sites**, enter a hostname such as `example.com`. Add an optional **Path prefix** like `/images` to cover that path and its descendants. Leave the field blank for every path. Choose **Add**. Leave **Include subdomains** off to allow just that hostname.
2. Turn it on to include `www.example.com` and deeper names such as
   `images.assets.example.com`. Clawcut sends both `example.com` and
   `**.example.com` to [OpenShell](https://docs.nvidia.com/openshell/v0.1.12/how-it-works/policies/schema).
   Enter a specific hostname if you only trust one subdomain.
3. Choose **Save**. To revoke all external access, clear session grants, choose **Clear list** and save again.

With Ollama selected and only `example.com` allowed, leave its path blank and try
“Check network access to example.com” and “Check network access to example.org”.
Look for an HTTP status in the first reply and an approval prompt for the second. Try `www.example.com` before and after enabling subdomains to see the effect of the checkbox.

Public domain rules grant sandbox Node read-only HTTPS on port 443. The diagnostic
checks the site root with `HEAD`. A grant for `/images` alone does not cover
this check. To test a specific path, ask the Agent to read the full URL instead.
Use a whole-host grant only when you trust every path. Settings travel in `.clawcut/network.json`.
Opening a copied project or a changed list requires local review and approval
before the agent can use it. See [how project permissions work](agent-lifecycle.md#project-network-permissions).

### Approve a private site

For a development server on another computer, try “Read http://192.168.1.50:3000/assets”.
Use your own server address. The request pauses before connecting. Check the full
URL, IP address and port. A private site can expose personal information or device
controls. HTTP sends data without encryption.

<p align="center">
  <img src="images/site-permission.webp" width="312" alt="Site warning with the exact address and port, Deny, Allow once, Allow for this session and Allow for this project">
</p>

- **Deny** stops the request. Closing the project, stopping the request or waiting two minutes also cancels an unanswered prompt.
- **Allow once** sends the reviewed URL once. The Agent asks again for another request, including a redirect on the same site.
- **Allow for this session** covers all paths until you close or switch projects. Click the × beside the site to revoke it immediately.
- **Allow for this project** remembers the site for this project on this computer. Remove it and choose **Save** to revoke it.

Under **Agent Settings → Network → Allowed sites**, you can also add an IP or
private hostname. HTTPS is the default. Keep `http://` for HTTP. Include a
custom port if needed. Confirm the warning when saving a new private site.

A private permission covers one protocol, hostname, port and IP address. If
the IP changes, review the new address. **Include subdomains** never extends
a private permission. A redirect to another site stops the request. Ask to
read the destination separately. External MCP clients cannot use these exceptions.

The Docker CLI must be available to check the bridge gateways. A name that
only exists in your computer’s hosts file may be unreachable from the sandbox.
Try the server’s LAN IP or import the file through Media. Loopback, link-local
addresses, this computer’s own interfaces and Docker gateways stay blocked.

<p align="center">
  <img src="images/network-denied.webp" width="323" alt="The Agent confirms a denied site request">
</p>

### Check blocked addresses

In **Global settings → Agent web access**, expand **Blocked IP ranges (read-only)**.
A public permission alone never grants access to a private address. These
defaults apply across projects. An explicit exception can reach one site
on a private IPv4 network or a unique local IPv6 network. Clawcut’s separate
connection to local Ollama still works.

The IPv4 list shows the blocked ranges. For IPv6, expand **Permitted IPv6
ranges for approved sites** to see the public ranges OpenShell can use.
Everything outside those IPv6 ranges stays blocked.

<p align="center">
  <img src="images/network-ranges.webp" width="623" alt="Global settings showing the blocked IPv4 ranges by purpose and explaining IPv6 restrictions">
</p>

## Read a website or search from the Agent

Wait for **Ready**. Try these prompts with Ollama, ChatGPT or GitHub Copilot and review any network approval prompts.

- “Read https://example.com/”
- “Find images on example.com”
- “Grab all the images from the main page of example.com”
- “Create a video brief based on my website example.com”
- “Search the web for video editing techniques”

When a message includes one address, the selected model can choose to read the page, discover media, prepare a single file for review or continue with an ordinary editor request. For this choice, Clawcut hides the address and sends only the current message. Literal commands such as `Read https://example.com/` and explicit web searches skip tool selection.

Page reads extract static text. Clawcut does not run scripts or sign in to websites. Expand **Media** to see up to 40 candidates. Choose **Draft import** to review one file at a time. Expand **Links** to draft a page request. Search requires separate approval for `html.duckduckgo.com` and sends just the query to DuckDuckGo. Results can include unapproved hosts. Reading one requires its own permission.

For a website-based video, the Agent uses up to 4,000 characters of the page to write a brief. With a remote provider, review the excerpt and question first. **Create video** also lets the same provider use the brief and canvas settings to write a video program. **Keep local** stops at the source list. Ask for a storyboard to get a plan only. Use public URLs and queries because the request and answer are saved in local chat history.

## Turn a brief into a video draft

Ask “Create a video about my work based on my website example.com” to render and append a video in one request. Start with “Delete everything and start from scratch” to replace the timeline when the render succeeds. Undo restores the previous cut. A failed render or an intervening edit leaves the current cut in place.

For a preview after the Agent proposes a video, say “Implement it” in the same chat. Clawcut sends the full prior request and proposal to the selected model with the canvas settings. To start without a plan or source media, choose **Agent → Prompts → New video sequence** and describe what to make.

The agent writes a temporary program for the visuals and sound. Clawcut renders each scene offline in OpenShell, with optional stock English narration. The limit is ten clips, ten seconds per clip and one minute total. Watch the preview to check the visuals, timing and speech. An external agent can propose a program through [`propose_composition`](editor-mcp.md#one-off-visual-edits).

In preview mode, choose **Append to timeline** to keep the current cut. **Replace timeline** clears all tracks, notes and markers and keeps the original assets in Media. Each new clip has its own embedded audio when present. Undo restores the prior cut in one step. Dismissing a preview imports nothing. No skill is created.

## Import an image with the agent

Paste one direct HTTPS link into the current message. The same workflow supports short video and audio files.
Try this request and choose **Allow this URL once** when prompted.

> Add this image https://raw.githubusercontent.com/github/explore/main/topics/nodejs/nodejs.png to our assets

Review the preview and choose **Add to assets** to copy the image into
`media/`. **Dismiss** leaves the project unchanged. You can undo the asset
addition and save the project when ready. The import accepts still PNG,
JPEG and WebP images up to 8 MiB and 16 megapixels. The local media worker validates the downloaded bytes.

With access enabled, the request runs inside the current OpenShell sandbox. The Agent asks separately about each redirect target outside the granted scope. A verified sandbox denial appears as `policy.denied` in **View → Project Logs**. Clawcut never retries on the host.

## Optional ChatGPT plan

Ollama is the initial default. To use an eligible ChatGPT subscription without
an API key, finish [OpenShell setup](#openshell-setup) and open a saved
project in the desktop app.

1. Click the gear in the Agent panel to open **Models**. You can also
   choose **Manage models…** from the model picker or open **File → Project
   Settings → Models**.
2. On the **OpenAI** tab under **ChatGPT subscription**, choose **Connect to ChatGPT** on macOS
   and confirm **Open Terminal**. Follow OpenClaw’s browser sign-in and
   approve plan sharing.
3. Select a model to use it in the Agent panel. Signing in or refreshing
   the list leaves your draft and provider choice intact. **Check connection**
   checks access again. **Refresh models** reloads the list. When you are signed
   out, it appears only if setup may still finish in Terminal.

To sign out, choose **Sign out** on the same tab. Clawcut asks first if ChatGPT
is answering, stops that request, waits for its OpenClaw processes to exit, then
deletes `~/.clawcut/chatgpt`. That includes sign-in logs. Your projects,
chats and other OpenClaw setups stay in place. The selected ChatGPT model
shows as unavailable until you sign in or choose another. Your
ChatGPT account may still list OpenClaw. To revoke its access, remove it under
[connected apps](https://chatgpt.com/#settings/Security/linked-apps).

You can switch settings tabs while Clawcut checks for new models. Closing
settings or choosing **Stop waiting** stops the checks. They also stop after
ten minutes. Setup can still finish in Terminal. Choose **Refresh models**
to load the results afterward.

On the **Ollama** tab, choose **Refresh Ollama models** after installing or removing
a local model. Choose a model here or in the composer. Clawcut remembers
your selection across projects on this device.

On macOS, `./desktop/connect-chatgpt.command` uses the Node binary selected
by `mise which node` for sign-in and its child processes, even when a login
shell puts Homebrew first on PATH. For a terminal setup with your active
Node, run `npm run setup:chatgpt` or combine it with the
image build using `npm run setup:openclaw -- --chatgpt`. The script
installs the pinned OpenClaw provider CLI on demand in the ignored app
runtime. It checks the dedicated `openai:clawcut` OAuth profile, prompts
for [Sign in with ChatGPT](https://docs.openclaw.ai/providers/openai/setup)
when needed, and refreshes the models available to your account. Rerun it
to check access after plan or workspace changes. A browser or Codex CLI
login alone does not grant OpenClaw access.

For sign-in diagnostics, choose **Debug** or **Trace** in Global settings before
starting sign-in. For one attempt from the command line on macOS, run
`./desktop/connect-chatgpt-debug.command` instead.
Debug mode prints the Node and OpenSSL versions, trusted certificate count, issuer when
available, request stages and transport error codes in Terminal and appends
them to `~/.clawcut/chatgpt/chatgpt-signin.log`. Return to **Info** to
stop logging sign-in details. Existing entries stay on disk. Share only the diagnostic
lines, since OpenClaw’s interactive prompts can include sign-in URLs.

Clawcut keeps this provider’s OpenClaw state in `~/.clawcut/chatgpt`,
separate from your project and global OpenClaw configuration. When you
send a message, the desktop uses [stateless inference](https://docs.openclaw.ai/cli/infer)
with the fixed editor instructions and approved text on standard input.
This helper cannot run an agent turn or call tools. The project agent
still runs inside OpenShell. **OpenAI API** is a separate, API-key-billed
choice. Clawcut never switches from your plan to API billing automatically.

With ChatGPT selected, the desktop checks the dedicated OAuth profile in
the background. It reuses a successful check in memory for up to five
minutes while local account files stay unchanged. The cache holds no
credentials. Reconnecting or a failed inference clears the check. If your
session expired, sign in again in Agent Settings → Models → OpenAI and
resend your request.

## Optional GitHub Copilot plan

After [OpenShell setup](#openshell-setup), open a saved project and go to
**Agent Settings → Models → GitHub Copilot**. Clawcut uses
[OpenClaw’s built-in Copilot provider](https://docs.openclaw.ai/providers/github-copilot).
You need a GitHub.com account with Copilot access. Your plan and organization
policies determine which models you can use and what usage costs.

1. On macOS choose **Connect to GitHub Copilot** and confirm **Open Terminal**.
   On Windows or Linux run `npm run setup:copilot` from the Clawcut checkout.
   The same command works on macOS.
2. Open the GitHub device page shown in the terminal and enter the one-time
   code there. Keep the terminal open until setup finishes.
3. Select a model under **GitHub Copilot** or in the Agent panel. Signing in
   leaves your draft and model selection unchanged. Look for **GitHub Copilot
   (plan)** in the composer before sending. Review **Sharing & send options**
   and **Timeline context** to see what the model can receive.

**Check connection** on macOS or another run of `npm run setup:copilot`
refreshes model access with GitHub. **Refresh models** reloads the saved list.
Closing settings or choosing **Stop waiting** stops polling. Terminal can still
finish setup. Reopen settings to load the results.

Clawcut keeps the `github-copilot:github` profile and its local secret store
in `~/.clawcut/copilot`. Protect that directory as private account data.
The desktop helper sends approved text through stateless inference. Agent
tools stay in OpenShell. Copilot [transcript access](editing.md#transcript-access)
starts blocked, even when another provider has access.

Choose **Sign out** to remove Clawcut’s local Copilot sign-in. If Copilot is
answering, Clawcut asks before stopping that request. ChatGPT stays connected.
The selected Copilot model remains unavailable until you reconnect or choose
another model. Clawcut never switches to another subscription or an API key
after a failure.

## What the agent can access

- Each open project gets its own local OpenShell sandbox.
  The [policy](../desktop/sandbox/policy.yaml) requires Landlock, grants writes
  under `/sandbox` and to the `/dev/null` discard device, and blocks external
  destinations by default. Only [approved domains](#network) are
  added to the sandbox network policy. The host
  project, original files and API credentials stay outside the sandbox.
- Before the agent starts, the bridge writes a test file under `/sandbox`
  and tries to read `/clawcut-denied.txt`. The image build checks that the
  same user can normally read this harmless file. A permission denial
  appears in the desktop terminal. A successful read, missing file or
  failed sandbox stops the request. There is no host agent fallback.
- The bridge passes requests over OpenShell's standard input and output.
  The desktop accepts only the designated local routes and checks a
  fresh turn ID and separate model and MCP credentials. The model relay
  sends the current task, approved context and checked tool results. Clawcut closes the project sandbox when the project closes.

- Choose a saved project first. The panel queries the local Ollama model list
  and allows switching models. Use **Timeline context** to inspect what the
  model receives. It includes the question, timeline IDs, frame timings,
  selected clip, playhead, layout, mute and fade settings, beat times and
  review notes. Keep sensitive information out of requests and notes.
- Choosing ChatGPT, GitHub Copilot or **OpenAI API** opts into that provider.
  Send or Enter submits your message and timeline text directly. Expand
  **Timeline context** in the composer to inspect the text. In **Sharing &
  send options**, uncheck **Send without asking** to see **Send once** and
  **Cancel** before each remote request. This preference applies across
  projects and all remote providers on this device.
- Clawcut remembers the last model you explicitly picked on this device
  across projects and restarts. An unavailable choice stays visible until
  you reconnect or select another model.
- While a request runs, click the square **Stop request** button in place
  of Send, or press Escape in the prompt box. Your message and asset
  reference return to the composer for editing. Stopped requests stay out
  of chat history.
- An asset reference adds the asset ID, type, frame count, dimensions,
  audio flag and IDs of clips using it. [Sharing Media names](#sharing-media-names)
  is a separate choice.
- Try “Add this at the beginning for 2 seconds” with a headshot attached.
  **Local asset** proposes placing an image or video at the start or end
  without contacting a model. **Preview insertion** shows the result before
  **Apply edits**. The existing title stays in the sequence and voice and
  music keep their timing. Undo reverses the insertion. Without a duration,
  images use their imported default (usually five seconds) and videos use
  their full length.
- The **OpenAI API** option requires `OPENAI_API_KEY` in the desktop environment.
  Clawcut keeps media and file paths local. [Transcript access](#find-recorded-speech)
  controls sharing of speech text and timings. Check any text you type
  into questions and notes, including earlier discussion in the active chat.
- Every request uses the live timeline and up to three recent turns in this
  chat, plus up to twelve earlier applied change descriptions. **Timeline context** shows discussion separately from edit outcomes.
  The original commands stay visible in chat. Only the latest message can
  request an edit. If a request is unclear, name the change and its target.
- Try “Build a showcase from Media with chapter cards and a separate music track. Preview it first.” The agent can read your Media inventory, inspect clips and assemble a reviewable cut. The [editor loop](agent-lifecycle.md#how-the-agent-works-through-an-edit) explains the tool limits.
- Select a short clip and ask “Find Projects in this clip and change it to Tutorials.” Check the before and after comparison, especially the fades. Local OCR samples a few frames and can miss lettering.
- Try “Cut five seconds from the beginning of the selected clip.” Apply the
  proposal and ask “How long is it now?” On a 20-second clip, the answer
  should be 15 seconds. “Actually, make that three seconds” proposes restoring
  two seconds at the start. “Take another two seconds off” requests a new
  removal from the current start. Review each proposal before applying it.
- Clawcut stores the project's last 100 completed exchanges across all
  chats in `.clawcut/conversation.json`. Older messages without a chat ID
  appear together.
- The response contract is `{answer, edits}` with at most ten edits.
  `src/model.ts` defines the strict schemas and operations. Supported
  proposals are trim (source offset and duration in frames), mute, layout,
  move (zero-based video index), note status and new comment. The panel
  requires approval and rejects stale edits. The renderer and agent share
  validation, undo and export behavior. On Ollama turns OpenClaw discovers
  the [media tools](media-jobs.md) over authenticated loopback HTTP.
  Electron resolves clip IDs and dispatches analysis to the local worker.
  OpenClaw has no shell tool or direct access to the project folder.

## Diagnostics

See [troubleshooting](troubleshooting.md) for startup, network checks and log storage.
