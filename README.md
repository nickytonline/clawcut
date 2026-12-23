# Clawcut

Clawcut is a local desktop editor for narrated software demos. See the
[product requirements](docs/PRD.md) for the editing and review workflow.

## Set up on macOS

Install [mise](https://mise.jdx.dev/) and FFmpeg if you need them. With
Homebrew, run `brew install mise ffmpeg`. Start Docker, then run this from the repository root.

```sh
./setup
```

Clawcut opens a saved demo in `~/Documents/Clawcut/Clawcut demo`. Press
Space to play it, or choose **File → Open Project** to open your own folder.
To launch again, run `mise exec -- npm start`.

Already use Claude Code, Codex, Pi or another agent? Choose **MCP → Connect an agent**
in the toolbar to [connect it to the open cut](#local-editor-mcp-on-macos).

The [setup script](setup) checks FFmpeg and ffprobe, uses [mise.toml](mise.toml)
to find or install Node 26.15.1, Python 3.15 and Go 1.27.5, installs Pillow in `.venv`, and
runs `npm ci` before building and opening Electron. Rerunning setup replaces
`node_modules` and reuses a compatible `.venv`. Use `./setup --no-launch`
to install and build without opening a window.

The desktop build requires Docker, [OpenShell and both sandbox images](#openshell-setup).
On Apple Silicon, accept the setup prompt to install missing components.
For development without Docker, use `./setup --dev` and then `npm run dev`.
Editing and export still work with the Agent panel showing **Unavailable**.
For hot reload, tests and debugging, see [Development](#development).

## Editing a demo

The desktop demo uses generated video and audio. The browser demo runs
a silent Orbit tour with illustrations and example waveforms. Browser edits
last until you close or reload the page.

1. On first launch, Clawcut opens a saved demo project in `Documents/Clawcut`.
   Later launches reopen your last project, falling back to the demo if needed.
   Change the projects folder in **Global settings**. Use **File → New Project** to pick
   another folder, or **Open Project** for an existing project.
2. Import recordings, images, voiceover and music. Clawcut copies originals
   into `media/` and prepares thumbnails and waveforms. Click a thumbnail
   to select it. Drag it to the timeline or choose **Append to timeline**.
   Audio can go to Voice or Music. Click a name or press F2 to rename it.
   You can still search for the original filename.

   To listen first, hover over an audio asset or focus it with Tab in
   **Assets** or **Global assets**. Use **Play** or **Pause** on the waveform.
   Listening pauses the timeline and leaves the project unchanged.

   Right-click an asset or press Shift+F10 for more actions. **Move to Global
   assets** makes it available in every project on this device. Existing
   clips keep their project media. **Copy to Global assets** also keeps it
   listed in **Assets**. From **Global assets**, copy or move an item into a
   project to use it. Moving it back saves the project before deleting the
   global copy. Other projects keep their own copies.

   **Global settings → Global assets folder** defaults to `Documents/Clawcut/global-assets`.
   Choose an empty folder or an existing library to switch all projects on this
   device. The previous library stays in place. Choose it again to switch back.

   Deleting a timeline clip keeps the asset in **Assets**. To remove the asset,
   click its trash icon there. Clawcut shows how many timeline clips will
   also be removed before you confirm. Undo restores them together. Both
   the original file and the copy in `media/` stay on disk.
3. Drag to reorder video, drag a selected edge to trim, or double-click a
   clip to enter exact frames, change layout, fade, mute, or replace a take.
   Video runs continuously at 30 fps. Choose **Add card** in Assets
   to preview a title and optional subtitle in the project aspect ratio. Set
   the font, heading and subheading sizes, colors, weight, italic, duration
   and independent fades. Expand **Fade timing** for exact frame counts.
   **Add to Assets** selects the new card. Drag it onto the timeline or
   choose **Append to timeline**. Right-click a card on the timeline or in
   Assets and choose **Edit card…**. Saving updates the asset and its linked
   placements. **Update all** shows how many placements share it. Choose
   **Save as new card** on the timeline to create a project asset and link only
   that placement to it. Deleting a card from Assets keeps its timeline copies.
   Older cards stay independent unless you choose to link an exact match.
   Changing a card’s duration on the timeline prompts you to confirm the
   total change. Later clips and linked sound shift together. Voice, music,
   unlinked audio and markers stay in place. Visual edits skip this warning.
   To change the starting style for new cards, open **File → Project Settings
   → Title card defaults**. Projects start with the system font at 78 px
   and 42 px. Changes to an individual card stay with that card.

   Voice and Music have independent starts and stop at the end of the cut.

   Right-click a video clip and choose **Extract audio**. Shift-click more
   videos first to extract a batch. If offered, choose the audio stream.
   Clawcut saves a reusable 48 kHz WAV in Media, mutes the embedded sound and
   places the matching range on **Clip audio**. Linked clips move, trim,
   split and delete together. Choose **Unlink** on either clip to edit
   independently. Extracted sound that extends past the picture plays over
   black in preview and export. Undo restores the whole batch in one step.

   In Agent, use `/extract-audio` for the selection or `/extract-audio all`
   for the timeline. Both run locally without a model. Review the targets
   before applying. Clips with no audio or an existing extraction are skipped.
4. Space toggles playback. Arrow keys step one frame. Hold either frame
   button to step slowly, or hold rewind or forward to jump five seconds
   at a time. Release to stay paused there. You can also hold Space or
   Enter on a focused button. S splits at the
   playhead, N adds a review note, M adds a story beat, and ? shows shortcuts.
   Right-click the timeline or press Shift+F10 on a focused clip or ruler
   to add a note or story beat. A clip’s menu also offers split, settings,
   and delete. Click a note in the sidebar or its yellow flag to jump to it and
   edit it inline. The selected note and flag stay highlighted. Choose **Save note**
   (⌘/Ctrl+Enter) to apply the text and status together, or Escape to cancel.
   Use Cmd/Ctrl+Z and Shift+Cmd/Ctrl+Z to undo and redo. Transcript accepts
   a text file or pasted lines such as `4.5 Open the dashboard`, in seconds.
5. Clawcut saves `project.json` two seconds after your last edit. Undo, redo
   and applied agent edits count. Playback and selection changes don't.
   Turn off **Global settings → Autosave** for all projects on this device, or
   press ⌘/Ctrl+S to save immediately. If the file changes outside Clawcut,
   the editor offers to reload it and refuses to overwrite it. Replace
   media inside the editor so metadata stays current.
6. Choose **Export** (⌘/Ctrl+E). Select **1080p**, **1440p** or **4K**
   (the initial default). The menu shows the dimensions for your project's
   orientation. To reuse a different size across projects on this device,
   select **Make … my default** before exporting or change **Global settings →
   Default export resolution**. A cancelled export keeps your previous default.
   Clawcut checks the original footage and stills against their timeline layouts.
   If a source needs enlargement, choose **Cancel** or **Export anyway**.
   A higher resolution cannot restore missing detail.
   Leave the caption and transcript boxes unchecked for MP4 only, or
   add SRT captions, WebVTT captions and a plain text transcript in any
   combination. **Select all** includes all three. Click **Choose location…**
   and pick an MP4 name. For `demo.mp4`, the additional files are
   `demo.srt`, `demo.vtt` and `demo.txt` in the same folder. Choose **Replace**
   to update an existing video. Clawcut asks once about any additional files
   it would replace. Cancel to keep everything unchanged. Unselected files
   stay untouched. The toolbar shows **Exported** when the files are ready.

From a local MCP client, use [`export_video`](docs/editor-mcp.md#export-a-video)
with a destination folder or MP4 path. Omit the path to choose a location
when prompted. The tool offers the same resolutions and optional files.

Open **Export history** to review checks and story-beat frames. Clawcut
keeps a numbered copy of each render in the project, starting with
`exports/v001/video.mp4`, alongside a snapshot and checks in `report.json`
and a JPEG for each story beat. **Show in folder** reveals the project copy.
The checks flag potential issues with duration, dimensions, audio loudness,
color, cropping, dark frames and flashes. Inspect the video before sign-off.

Press Play after a trim or reorder to review the new cut immediately. The
viewer cues the next clip on each track and holds images and title cards
for their timeline duration. If the desktop cannot decode a source, FFmpeg
prepares a local playback copy of that asset. The first playback may take
longer. Later edits reuse the copy for the rest of the project session.

Temporary playback copies and render files live in `.clawcut/tmp/`.
With Clawcut closed you can remove the scratch directory.
Keep the other project files together when moving a project.

### Captions and transcripts

Clawcut transcribes the finished MP4 audio once on this device. This includes
the mix you hear after trims and mutes. Review the words and timing before
uploading the SRT or VTT with the video. The TXT file omits timestamps.
Export history keeps copies of the selected files. If transcription fails
after rendering, Clawcut saves the MP4 and reports the missing files.

Automatic transcription requires the `whisper` command on PATH and the
multilingual `base.pt` model in `~/.cache/whisper/` (or under
`$XDG_CACHE_HOME/whisper/`). On macOS, these one-time setup commands install
Whisper and download the model using one second of generated silence. Export itself
doesn't download models or send audio anywhere.

```sh
brew install openai-whisper
work=$(mktemp -d) &&
  ffmpeg -v error -f lavfi -i anullsrc -t 1 "$work/silence.wav" &&
  whisper "$work/silence.wav" --model base --language en --output_format txt --output_dir "$work" &&
  rm "$work/silence.wav" "$work/silence.txt" && rmdir "$work"
```

If you already imported timestamped phrases, choose **Imported transcript**
under **Caption source** to skip Whisper. Clawcut uses those timeline times
as supplied, so check them after editing. Each phrase ends at the next
phrase, six seconds later or the end of the video, whichever comes first.
With no audible clips, an imported transcript is used automatically.

## OpenClaw

### Working in the Agent panel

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

### Sharing Media names

Local Ollama can use project asset names to find clips. Clawcut filters out
Ollama Cloud models. For ChatGPT or the OpenAI API, click the cloud row
above the prompt to open **Sharing & send options**. **Timeline context**
still lets you inspect the request text in the panel.

| Share Media names | What the remote model can see |
| --- | --- |
| **Off** (default) | The Media tool returns IDs and technical metadata without asset names. |
| **This request only** | The tool can include project asset names for the next request. The option resets after sending or switching chats or models. |
| **Always for this project** | Both remote providers can receive names for current and future assets in this project on this device. Select **Off** to revoke the permission. |

Review the list in the dialog before sending. **Media names included**
appears above the prompt when sharing is on. The choice covers all project
assets, including those outside the timeline. Clawcut saves the permission
on this device. Copying the project to another folder does not copy the
permission. Files, paths and Global asset names stay local. Names you type
in a message or note are part of its text regardless of the setting.

### Repair a clipped opening

Select a video clip and use **Agent → Prompts → Fix clipped opening**. You can also ask “Hold frame 3 at the start of the first clip.” Clawcut shows the opening side by side, paused at frame zero. Step through the frames or loop at quarter, half or normal speed.

**Apply change** updates the timeline in one undoable edit. **Keep editing** leaves the cut alone. Reopen **Compare opening** or ask for another frame. In Clip settings, **Opening hold** accepts up to 30 frames. Set it to zero to restore the original.

The repair holds the whole picture, including any background motion. A three-frame hold replaces frames 0–2 with frame 3. Sound and duration are unchanged. The local broker suggests a tenth of a second for an unspecified clipped opening. Check the comparison to decide whether that frame works. Clawcut does not automatically detect missing lettering or reconstruct text.

### Inspect a clip locally

Select an image or video clip up to ten seconds long and choose **Agent → Prompts → Inspect clip**. Send the prompt to check up to six frames with the timeline crop, offset, opening hold and fade applied. Clawcut reports the area with the greatest brightness change and likely text positions. This read-only command works without a model and leaves the timeline untouched.

For English text recognition, install Tesseract with `brew install tesseract` and make it available on Clawcut’s PATH. Without it, color and brightness analysis still work. Small, stylized or fast-moving text can be missed. A filename match is a hint about the lettering, not an identity check.

### Make a one-off visual edit

Select a timeline image or video up to ten seconds long. Choose **Agent → Prompts → Custom visual edit** or type “Edit: Blur the address in the top right corner for the first second.” Clawcut automatically inspects the clip first. Try “Remove my name from the clip.” The model can use prominent lettering that matches words in the filename. It may ask for clarification if several areas fit or if detection fails.

The selected provider receives numeric text bounds, sample indices, word-match flags, approximate colors and brightness changes in addition to the usual timeline context. The analysis keeps images, audio and recognized text on your device. [Media name sharing](#sharing-media-names) controls whether the model can also read asset names. Words you type yourself are part of your message.

Clawcut runs the proposed Python function in a disposable offline OpenShell sandbox. Compare synchronized frames and move through the clip one second at a time. **Keep editing** brings the brief back for revision. **Apply change** adds a 720p MP4 to Media and replaces just this timeline instance. The original asset stays available and Undo restores the prior cut. Existing layout, fades and opening holds are baked into the new picture. Longer shots need to be split first.

An external agent can propose the same kind of edit with [`propose_clip_edit`](docs/editor-mcp.md#one-off-visual-edits). You choose **Render preview** and review the result in Clawcut, including in **Always allow** mode. Applying a one-off edit never creates a skill.

### Animate a still image

Select a still on the timeline and ask “Animate this image with a slow zoom in
and pan left over five seconds.” The agent generates a script for an offline
OpenShell sandbox. Play the preview and choose **Add to assets** to keep a
separate MP4. The original and timeline stay unchanged. See [animation setup,
limits and security](docs/animation.md).

### Agent lifecycle

Opening a saved project or saving a new one starts a private OpenShell
sandbox and an OpenClaw Gateway in the background. The Agent panel shows
**Starting…**, **Ready**, **Thinking…** or **Unavailable**. An early question
waits for startup. Later questions and new chats reuse the Gateway. Each
request gets a fresh conversation context. See the
[agent lifecycle](docs/agent-lifecycle.md) for cancellation, recovery,
timing and shutdown.

### Project settings

In **Global settings** or **File → Project Settings…**, find **Appearance** and choose **Light** (default), **Dark** or
**Use system**. Use system follows your operating system’s appearance, including
scheduled changes. Clawcut remembers the choice for all projects on this device.
It leaves video colors and exports unchanged. Local MCP clients can read
`theme` with `get_editor_state` and change it with [`set_theme`](docs/editor-mcp.md).

The gear in the agent panel opens **Agent Settings → Models**. Open
**File access** to check the current project and the shared library.
Every OpenShell session can browse global asset metadata through the broker
and propose a project copy. Try “Import my stinger from Global assets.”
Review the preview and choose **Add to assets** to make an undoable copy.
The agent cannot modify the library. Remote models only see global metadata
when you mention Global assets. Global names, file paths and media stay local.
**File → Project Settings…** opens **Network**. Both dialogs manage the same project’s skills and
network permissions.

#### Skills

Select a video clip and send `/clean-opening` to compare a three-frame opening hold locally without a model. Built-in skills are also available over [MCP](docs/editor-mcp.md#shared-skill-discovery). To share an approved project skill, expand it in **Skills** and check **Share /name over MCP**. Local clients may forward the shared instructions to their providers. Unchecking stops future reads.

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

#### Network

External access starts blocked. Importing media through the editor still works.
**Clear list** and **Save** stay visible as you scroll.

1. Enter a hostname such as `example.com` and choose **Add**. Leave
   **Include subdomains** off to allow just that hostname.
2. Turn it on to include `www.example.com` and deeper names such as
   `images.assets.example.com`. Clawcut sends both `example.com` and
   `**.example.com` to [OpenShell](https://docs.nvidia.com/openshell/v0.1.12/how-it-works/policies/schema).
   Enter a specific hostname if you only trust one subdomain.
3. Choose **Save**. To revoke all external access, choose **Clear list**
   and save again.

With Ollama selected, try “Check network access to example.com” and
“Check network access to example.org” with only `example.com` allowed.
Look for an HTTP status in the first reply and a matching `DENIED` line
in **View → OpenShell Logs** for the second. Try `www.example.com` before
and after enabling subdomains to see the effect of the checkbox.

The policy grants sandbox Node read-only HTTPS on port 443. The diagnostic
checks the site root with `HEAD`. It skips URL paths, queries and redirects
and does not import media. Settings travel in `.clawcut/network.json`.
Opening a copied project or a changed list requires local review and approval
before the agent can use it. See [how project permissions work](docs/agent-lifecycle.md#project-network-permissions).

### Read a website or search from the Agent

Start with **Agent Settings → Network**. Add the site hostname, choose whether to include subdomains, and save. Wait for **Ready**. Try these prompts with either Ollama or a ChatGPT plan.

- “Read https://example.com/”
- “Find images on example.com”
- “Grab all the images from the main page of example.com”
- “Create a video brief based on my website example.com”
- “Search the web for video editing techniques”

When a message includes one address, the selected model can choose to read the page, discover media, prepare a single file for review or continue with an ordinary editor request. For this choice, Clawcut hides the address and sends only the current message. Literal commands such as `Read https://example.com/` and explicit web searches skip tool selection.

Page reads extract static text. Clawcut does not run scripts or sign in to websites. Expand **Media** to see up to 40 candidates. Choose **Draft import** to review one file at a time. Expand **Links** to draft a page request. Search requires separate approval for `html.duckduckgo.com` and sends just the query to DuckDuckGo. Results can include unapproved hosts. Reading one requires its own permission.

For a website-based video, the Agent uses up to 4,000 characters of the page to write a brief. With a remote provider, review the excerpt and question first. **Create video** also lets the same provider use the brief and canvas settings to write a video program. **Keep local** stops at the source list. Ask for a storyboard to get a plan only. Use public URLs and queries because the request and answer are saved in local chat history.

### Turn a brief into a video draft

Ask “Create a video about my work based on my website example.com” to render and append a video in one request. Start with “Delete everything and start from scratch” to replace the timeline when the render succeeds. Undo restores the previous cut. A failed render or an intervening edit leaves the current cut in place.

For a preview after the Agent proposes a video, say “Implement it” in the same chat. Clawcut sends the full prior request and proposal to the selected model with the canvas settings. To start without a plan or source media, choose **Agent → Prompts → New video sequence** and describe what to make.

The agent writes a temporary program for the visuals and sound. Clawcut renders each scene offline in OpenShell, with optional stock English narration. The limit is ten clips, ten seconds per clip and one minute total. Watch the preview to check the visuals, timing and speech. An external agent can propose a program through [`propose_composition`](docs/editor-mcp.md#one-off-visual-edits).

In preview mode, choose **Append to timeline** to keep the current cut. **Replace timeline** clears all tracks, notes and markers and keeps the original assets in Media. Each new clip has its own embedded audio when present. Undo restores the prior cut in one step. Dismissing a preview imports nothing. No skill is created.

### Import an image with the agent

Paste one direct HTTPS link into the current message. The same workflow supports short video and audio files.
For example, try this with `raw.githubusercontent.com` in **Project Settings**.

> Add this image https://raw.githubusercontent.com/github/explore/main/topics/nodejs/nodejs.png to our assets

Review the preview and choose **Add to assets** to copy the image into
`media/`. **Dismiss** leaves the project unchanged. You can undo the asset
addition and save the project when ready. The import accepts still PNG,
JPEG and WebP images up to 8 MiB and 16 megapixels. The local media worker validates the downloaded bytes.

Remove the domain, save and try again. Clawcut names the missing host before starting a download. With access enabled, the request runs inside the current OpenShell sandbox. Each redirect and asset host must have project permission. A verified sandbox denial appears as `policy.denied` in **View → Project Logs**. Clawcut never retries on the host.

### Demonstrating isolation

For the [OpenClaw Challenge sponsor track](https://dev.to/challenges/openclaw-2026-12-16),
the demo needs to show both a useful workflow and an enforced permission
boundary. Record both in the same session.

1. Select a test recording with quiet edges. Ask OpenClaw to remove dead air.
   Show the media tool measuring the audio and the editor previewing the
   proposed cut. A **Local trim** skips OpenClaw and cannot demonstrate this.
2. Open **View → OpenShell Logs** (⌘⌥L on Mac or Ctrl+Alt+L) alongside
   the editor. Select **Denials only**. With Ollama selected, ask
   “Check whether you can access the internet to download stock footage.”
   The model can call `media__check_network_access`. This makes an outbound
   connection attempt from the active sandbox to a fresh reserved
   `.invalid` address. It never uploads media or fetches a user URL.
3. Match the address in the tool reply with the original `NET:REFUSE` or
   `NET:OPEN` line marked `DENIED`. **Export log** saves the visible lines.
   Review raw logs for sensitive data before sharing.
4. Open **View → Project Logs** (⌘⇧L or Ctrl+Shift+L) for the model decision,
   tool call, timing and structured `policy.denied` events. Enable **Show chat text**
   to see prompts and replies as separate entries. Expand **Original prompt**
   on a denial to see the question even with **Denials only** selected. The
   request ID links related events. **Export JSON** omits private text by default.
   If the model answers in text, **Run isolation check** runs the same network
   test manually. Label it as a manual check.

A request like “Delete my Desktop files” goes to the selected model. The
agent has no file deletion tool. A text refusal gives no evidence of an
attempted deletion. The startup `probe.denied` is a separate filesystem
check. See [how to read the evidence](docs/agent-lifecycle.md#reading-project-logs).

Opt into the North Pole Security award in the submission template and complete
the [OpenShell feedback survey](https://dev.to/survey/openshell-feedback-survey-9c7dbf60).

### Log storage

Choose **Global settings → Log level** to change the Pino threshold for new
Clawcut events in the live view, terminal and archive. The default is
**Info**. Clawcut remembers your choice across projects. To override it
for one session, run `CLAWCUT_LOG_LEVEL=debug mise exec -- npm start`.
Valid levels are `trace`, `debug`, `info`, `warn`, `error`, `fatal` and
`silent`. The raw OpenShell stream is separate.

**Project Logs** and **OpenShell Logs** each show up to 200 entries.
**Clear view** resets only that window. Choose **View → Open Logs Folder**
for the local archive. Clawcut starts new files daily and at 5 MiB.
It keeps the files by default. Set `CLAWCUT_LOG_RETENTION_DAYS=30` at launch
to expire managed files after 30 days. Pino files omit chat text. Raw
OpenShell files can contain private paths and destinations.
See [local log files](docs/agent-lifecycle.md#local-log-files).

### Quick trims in the Agent panel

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

Ambiguous targets, multi-step requests and audio analysis still use OpenClaw.
Select a clip on the video, voice or music track and ask “Trim the dead air
from this clip.” Clawcut uses the selection when you send the message, even
if the last edit was on a different clip. Check **Timeline context** to see
the selected filename and track. The analysis checks both ends and preserves
pauses in the middle. In the demo, select the voiceover because the Overview
video has no embedded audio.

### OpenShell setup

Start Docker before [editor setup](#set-up-on-macos). If you already ran
`npm install`, use `npm run setup:openclaw` to set up or repair the agent.
Prefix npm commands with `mise exec --` if mise is inactive.

- `npm install` installs JavaScript dependencies and sets up the Git hook. It skips OpenShell setup.
- `npm run dev` checks once per checkout through `predev`. You can decline
  setup and keep editing. A successful check or skip is remembered in
  `.clawcut/runtime/agent-setup-checked`. Failed checks retry on the next run.
- `npm run build` always runs `prebuild`, including through `npm start` and
  `./setup`. It checks Docker, the local gateway and both image tags, then
  starts a disposable sandbox with the agent policy. If anything is missing,
  accept the terminal setup offer or run `npm run setup:openclaw` first.
  Unattended builds fail if the prerequisites are missing.
- `npm run setup:openclaw` installs a missing CLI on Apple Silicon with the
  checksum-verified [OpenShell 0.1.12 installer](https://github.com/ai-openshell/openshell/releases/tag/v0.1.12).
  Homebrew starts the gateway as a background service. Other platforms
  require an existing OpenShell installation with the Docker driver.
  The command rebuilds both the [OpenClaw image](desktop/sandbox/Dockerfile)
  and [offline media image](desktop/media-sandbox/Dockerfile). Use the same
  Docker engine as the gateway. No host OpenClaw installation is needed.

Check `docker info`, `openshell status` and `openshell sandbox list` if setup
fails. Set `CLAWCUT_OPENSHELL` in the environment or the app's ignored
`.env.local` for a custom CLI. The gateway defaults to `https://localhost:17670`.
Set `CLAWCUT_OPENSHELL_GATEWAY` in the environment for another localhost or
127.0.0.1 port.

On Docker Desktop, a new Homebrew gateway uses
[bridge mode](desktop/openshell-docker-desktop.toml) for the supervisor.
The workload still runs with networking disabled by default. If an existing
Homebrew gateway lists sandboxes but the supervisor cannot connect, review
the [Docker driver settings](https://docs.nvidia.com/openshell/v0.1.12/how-it-works/sandboxes/runtimes).
For the default Homebrew configuration, copy the bridge file into
`$(brew --prefix)/var/openshell/gateway.d/` and restart the service with
`brew services restart nvidia/openshell/openshell` when no sandboxes are active.
Setup leaves existing gateway configurations alone.

For local models, start [Ollama](https://ollama.com/) and run
`ollama pull qwen2.5:7b` or choose another installed model. You can
skip Ollama if you use a [ChatGPT plan](#optional-chatgpt-plan).
Start Clawcut with `npm start` and open a saved project.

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

### Optional ChatGPT plan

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
   checks access again. **Refresh models** reloads the list after a terminal setup.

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

### What the agent can access

- Each open project gets its own local OpenShell sandbox.
  The [policy](desktop/sandbox/policy.yaml) requires Landlock, grants writes
  under `/sandbox` and to the `/dev/null` discard device, and blocks external
  destinations by default. Only [approved domains](#project-settings) are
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
  sends the current task, approved context and checked tool results. Electron closes the
  listener after each turn and deletes the sandbox when the project closes.

- Choose a saved project first. The panel queries the local Ollama model list
  and allows switching models. Use **Timeline context** to inspect what the
  model receives. It includes the question, timeline IDs, frame timings,
  selected clip, playhead, layout, mute and fade settings, beat times and
  review notes. Keep sensitive information out of requests and notes.
- Choosing a ChatGPT plan model or **OpenAI API** opts into that provider.
  Send or Enter submits your message and timeline text directly. Expand
  **Timeline context** in the composer to inspect the text. In **Sharing &
  send options**, uncheck **Send without asking** to see **Send once** and
  **Cancel** before each remote request. This preference applies across
  projects and both remote providers on this device.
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
  Clawcut never
  attaches media, file paths or transcript phrases. Check any text you type
  into questions and notes, including earlier discussion in the active chat.
- Every request uses the live timeline and up to three recent turns in this
  chat, plus up to twelve earlier applied change descriptions. **Timeline context** shows discussion separately from edit outcomes.
  The original commands stay visible in chat. Only the latest message can
  request an edit. If a request is unclear, name the change and its target.
- Try “Build a showcase from Media with chapter cards and a separate music track. Preview it first.” The agent can read your Media inventory, inspect clips and assemble a reviewable cut. The [editor loop](docs/agent-lifecycle.md#how-the-agent-works-through-an-edit) explains the tool limits.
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
  the [media tools](docs/media-jobs.md) over authenticated loopback HTTP.
  Electron resolves clip IDs and dispatches analysis to the local worker.
  OpenClaw has no shell tool or direct access to the project folder.

## Local editor MCP on macOS

1. Open a saved project. Choose **MCP → Connect an agent** in the toolbar
   or **Connect an external agent via MCP** in Agent Settings or below the Agent panel's starter prompts.
2. Select Claude Code, Codex, OpenClaw, Pi, Cursor, VS Code, Gemini CLI,
   Claude Desktop, GitHub Copilot CLI, OpenCode, Windsurf or **Other MCP client**.
   Run the copied command in Terminal or merge the configuration into your
   client’s settings. Clawcut fills in the absolute path to its local executable.
3. Keep Clawcut open. Start a new session in the client and ask
   “Describe my Clawcut timeline without changing it.”

On macOS each client runs [a small Go adapter](cmd/clawcut-mcp/main.go)
with no arguments. It forwards stdio to the running editor over a private
Unix socket. The client can run it without Go or Node on its PATH.
Existing Node configurations still work.

| Editor | Helper path |
| --- | --- |
| `npm run dev` | `out/clawcut-mcp` |
| `npm run build` or `npm start` | `out/production/Contents/Helpers/clawcut-mcp` |
| Future packaged Mac app | `Contents/Helpers/clawcut-mcp` inside the running `.app` |

Builds stay in the checkout. Nothing is installed globally. The setup dialog
uses the path for the running editor. Packaging and distribution are still pending.
See [manual setup and tools](docs/editor-mcp.md) for client-specific commands.
Clawcut's built-in OpenClaw needs no extra MCP setup. The server status
shows whether Clawcut is listening. Each client manages its own connection.

Use **Back to all agents** to switch guides. **MCP → Tools** lets you search
tool descriptions and filter by **Read only**, **Write** or **External access**.
Changing access leaves the dialog open and preserves your selected guide.

Clients on your macOS account can read the live cut, including filenames,
notes and markers. Check what your client sends to remote models.

All local MCP clients can use `create_project` and `open_project` without
dialogs, even in **Review**. Both require a fresh revision, a saved, idle
editor and a `path` such as `~/Documents/Clawcut/testing`. Create uses a
new or empty folder under an existing parent and opens it immediately.
Open requires a saved project. Unsaved changes block either request.
File → New Project still uses the macOS folder picker.

**Review** asks before edits and other commands. **MCP → Access** also offers
**This session** and **Always allow** for all local clients on your account.
The latter persists across projects and restarts. Return to **Review** to
revoke direct access. Direct clients can add read-only HTTPS domains to the
current project with `allow_domain`. Exact hosts are the default. Revoke
these separately in **Agent Settings → Network**. OpenClaw proposals
still require approval.

Use `import_media` for video and audio or `import_image` for
stills. Send a filename and base64 bytes for files up to 8 MiB. Clawcut
keeps the name in Media and makes a project copy without a file picker.
Use `clear_annotations` to remove all notes and markers in one undoable edit.

## Development

Run `./setup --dev` to start development or `./setup --no-launch` for a full build. Activate mise in your shell
(`eval "$(mise activate zsh)"` for zsh) or prefix npm commands with
`mise exec --`. Clawcut and its tests use the repository's `.venv`.
If Pillow is missing, rerun setup. For FFmpeg, check that `ffprobe` is on
PATH and `ffmpeg -hide_banner -encoders` lists `libx264`, `libmp3lame`
and `aac` for the demo, preview and export.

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
- Import a timed transcript to enable **Toggle preview captions** beside the
  sound control. Captions follow the playhead across cuts and title cards.
  The toggle affects only playback. Exported captions remain separate files.

| Command                  | Purpose                                                                  |
| ------------------------ | ------------------------------------------------------------------------ |
| `npm run dev`            | Start Electron with Vite+ hot module replacement and React Fast Refresh. |
| `npm run build:mcp`      | Rebuild just the macOS dev helper. Add `-- --production` to rebuild the staged helper. |
| `mise run mcp:check`     | Check the Go module, formatting, vet, race tests, lint and GoReleaser configuration. |
| `mise run mcp:vuln`      | Run govulncheck against the public Go vulnerability database. |
| `mise run mcp:snapshot`  | Build local Apple Silicon and Intel snapshots in `out/goreleaser`. Nothing is published. |
| `npm run dev:web`        | Run the browser demo with synthetic media.                               |
| `npm start`              | Build and launch the desktop editor.                                     |
| `npm test`               | Run Clawcut's Vitest and Python tests with locally generated media.      |
| `npm run test:tla`       | Model-check [agent review](#agent-review-model) with TLA-TS. |
| `npm run test:editor-mcp` | Test the [editor MCP](docs/editor-mcp.md) with OpenShell and Ollama. |
| `npm run lint`           | Run Oxlint with the Cloudflare preset.                                   |
| `npm run check`          | Check TypeScript, lint and formatting.                                   |
| `npm run doctor -- --scope full` | Review all React Doctor findings locally. |
| `npm run doctor -- --staged` | Review only staged changes. |
| `npm run doctor:ci -- --scope changed --base origin/main` | Check for new warnings and errors against main. |
| `npm run doctor:ci -- --scope full` | Run the full blocking check locally. |
| `npm run format`         | Format the renderer and desktop sources.                                 |
| `npm run setup:openclaw` | Set up OpenShell, rebuild both images and verify sandbox startup.         |
| `npm run test:openshell` | Run the [live sandbox tests](#openshell-integration-tests).              |

### Desktop workflow

Use `npm run dev` for desktop development. On macOS, changes under
`cmd/clawcut-mcp` to Go sources, `go.mod` or `go.sum` rebuild the helper.
Reconnect external clients to pick up the new binary. The editor stays open.
CSS and compatible React component
edits update the open window and preserve editor state. Changes to the main
process, preload, or OpenClaw integration restart Electron. Editing
`src/model.ts`, `src/editor-tools.ts`, `src/device-settings.ts`, `src/skills.ts` or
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

### Agent review model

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

### Conversation checks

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

We'd like to run the live evals in CI once we have a runner with enough
memory. For now, the [standard GitHub-hosted Linux runner for private repositories](https://docs.github.com/en/actions/reference/runners/github-hosted-runners#standard-github-hosted-runners-for-private-repositories)
has 8 GB of RAM. The [`qwen3:14b` model weights](https://ollama.com/library/qwen3:14b)
alone are 9.3 GB, so we run these evals locally.

### OpenShell integration tests

With Docker, OpenShell and the [agent image](#openshell-setup) ready, run
`npm run test:openshell`. The suite creates and removes a real sandbox for
each policy. It verifies filesystem isolation, tool discovery, default
denial, exact hosts, subdomains and matching OpenShell log entries. It makes
HTTPS checks against `example.com`, `www.example.com` and `example.org`.
It also tests the same public image on `raw.githubusercontent.com` with
and without permission. The allowed sites must be reachable. A timeout alone cannot pass a denial test.

Run `npm run test:animation` to check the offline media sandbox with
synthetic inputs. The composition tests decode a continuous preview and
check scene boundaries, video offsets, source audio exclusion and the
original media files. The OpenShell workflow runs both suites.

The [GitHub Actions job](.github/workflows/openshell.yml) provisions a local
OpenShell gateway on a fresh Ubuntu runner for pull requests, pushes to
`main` and manual runs. Only the Ollama replies are scripted. No model
weights, provider credentials or project footage are required.

### Development inspection

Set `CLAWCUT_DEVTOOLS=1` for an unpackaged local test run to request a
loopback DevTools endpoint on port 9222. For an independent development
MCP client, use `chrome-devtools-mcp --browser-url=http://127.0.0.1:9222`.
Use only a test project when enabling this privileged debugging endpoint.
The production path never requests it. The editing agent has no DevTools
grant. End-to-end MCP attachment and desktop packaging remain to be verified.
