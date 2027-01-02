# Clawcut feature tour

[Blood preview](#try-the-blood-editor) · [Packaged editor](#packaged-editor) · [Timeline](#cut-on-the-timeline) · [Agent](#preview-a-trim) · [MCP](#bring-your-own-agent) · [Export](#export-a-version)

## Try the Blood editor

[Build the native window and open Flight analytics](docs/desktop.md#run-a-disposable-sample) on macOS arm64. The sample starts with a video and two stills, each four seconds long. You can try this edit offline without a model:

1. Press <kbd>Space</kbd> to play, then pause. Right-click halfway through **Overview** on the timeline and choose **Split clip**.
2. Open the menu next to the project name and choose **Project summary**. You should see four clips and the same 360 frames. **Undo** restores three clips. **Redo** brings the split back.
3. Use <kbd>←</kbd> and <kbd>→</kbd> to step through the join. Press <kbd>N</kbd>, type a note and choose **Add**. Press <kbd>M</kbd> to name and add a story beat.
4. Choose **Save** or wait two seconds for autosave. Reopen the folder from the menu beside the project name to resume the edit. **Save a copy** makes a separate snapshot. **Export** writes a numbered version under `exports/`.

Purple diamonds on the ruler mark story beats and transcript phrases. Click a diamond to jump to its frame. In **Notes → Beats & phrases**, choose a timestamp to jump or use the trash button to remove just that marker. **Undo** restores it. Gold flags open review notes.

Choose **Assets → Transcript** or **Background transcript** from the project menu. Search the current timeline and select a phrase to jump to the matching words. Choose a recording to read it, including unused takes. **Pause** stops background transcription until you choose **Resume** in this project window. Cached words remain searchable. Browsing locally works with sharing blocked. Check each recipient’s access before sharing: the permission includes unused takes.

In **Transcript → Import transcript**, paste one phrase per line or choose **Load timestamped text** for a UTF-8 `.txt` file up to 8 MiB. Start each line with seconds, for example `4.5 Open the dashboard`. Review the text, then choose **Add**. The phrases appear under **Notes → Beats & phrases** and become part of the saved project. **Undo** removes the entire import.

The buttons beside **Play** move one frame at a time. The outer buttons rewind or advance five seconds. Hold a button, or focus it and hold Space or Enter, to repeat. On Linux, keyboard repeat follows your system’s repeat settings.

If the cut contains imported transcript phrases, choose **CC** beside the preview sound control to see captions. Captions start off. Cut and pause reviews have their own **CC** switch. These controls affect playback in this window only. Choose caption files separately in **Export**.

The **File** menu also opens projects, saves edits, adds media and starts export. Choose **View → Project logs** or **Help → Keyboard shortcuts** from the menu bar. On Windows and Linux, press **Alt+F** to open File or **F10** to navigate the menu bar.

In **Project logs**, choose **Denials only** to investigate a blocked request. Choose **Prompt** on a linked denial to review what you asked. With the Agent ready, **Run isolation check** tests a reserved `.invalid` address inside OpenShell. **Copy logs** and **Export…** include only event metadata. Review [private log exports](docs/desktop.md#project-logs-in-blood) before sharing them.

With a local Ollama model, ask `Check network access` to test isolation, or `Is example.org reachable?` to check a public site. For a site without an existing grant, choose **Allow once** to check only its HTTPS root. The [connectivity check](docs/desktop.md#check-network-access-in-blood) skips the page body and stops at redirects.

Closing the window during export offers **Keep exporting** or **Cancel export and quit**. The latter discards unsaved edits and waits for cleanup before closing. A version already being published finishes first.

Choose **Export history** in the toolbar to compare a saved version with the preceding export and your current timeline, including unsaved edits. Select **Export version** to switch versions. Scroll or use **Page Up** and **Page Down** to inspect checks, caption results and story-beat frames. **Show in folder** locates the MP4 in the project’s `exports` folder, even if saving the external copy failed.

For each new export, check the frame count, frame rate, picture size, color metadata, dark frames, possible flashes and integrated loudness. A crop warning identifies a clip whose proportions differ from the frame when set to **Fill**. An audio warning names the track that extends past the end of the export.

Drag the middle of a video clip to move it between clips. The vertical line marks where it will go. Linked audio follows its video. Drag independent audio to a new time or audio track. Press **Escape** to cancel a drag. With the clip focused, **Option+←/→** on macOS or **Alt+←/→** on Windows and Linux moves video one place or audio one frame. Use the end handles to trim.

Drag the playhead along the ruler. If the cut was playing, it resumes where you release unless you reach the last frame. Press **Escape** during the drag to stay paused.

The sample is silent. Add a clip with sound and drag in either direction to hear short previews. **Play audio while scrubbing** starts on. Change it in **Global settings** or press **Shift+S** while editing. Clawcut remembers the choice on this device. Muting the preview also silences scrubbing.

To try **Extract audio**, add a video with sound to the timeline and split it. Select one cut and Shift-click the other. Right-click either selected clip or press **Shift+F10** to open its menu, then choose **Extract audio**. If the recording has several audio streams, pick one and confirm with **Extract audio**. The default is **Stream 1 (playback)**. Clawcut skips clips without that stream and links each new **Clip audio** segment to its video. Cuts from the same source and stream share one WAV. **Undo** restores the whole batch.

To try an agent, [enable local OpenClaw](docs/desktop.md#ask-openclaw-from-the-native-panel) or launch with `--connect` and choose [MCP → Connect an agent](docs/desktop.md#verify-the-native-client). Copy your client’s instructions and keep the session path private. Leave **Access** on **Review**. Ask *“How many clips are on my timeline?”* Then try *“Add a two-second title reading Flight analytics at the beginning.”* Review the proposal in the window. **Decline** keeps the cut unchanged. **Apply changes** adds 60 frames. One undo removes the title.

Drag a divider to resize Project, Agent or the timeline. With the divider focused, use the arrow keys to resize, Home or End for the limits, and Enter or Space to reset. When the window shrinks, the panels keep their preferred sizes for when there’s room again.

Open **Agent panel layout** beside Agent Settings. Choose **Full height on right**, **Full height on left** or **Above timeline**. The check mark shows the current layout. Use the arrow keys to browse, Enter or Space to choose, or Escape to cancel. The editor remembers the layout on this device.

If the Agent panel is short, scroll the discussion to read details about a request. You can scroll the message area separately to review an attachment or the destination of a remote request. When asked to confirm, press **Escape** to return to the draft.

Zoom in on the timeline, then scroll sideways over a track or hold **Shift** and turn the mouse wheel. This moves the view while the playhead stays put. With the ruler focused, press **Page Down** or **Page Up** to move one screen at a time. Choose **Fit timeline** to see the whole cut again. On Linux, use Shift+wheel or the page keys.

With [OpenShell set up](docs/openclaw.md#openshell-setup), try `Read https://example.org` or `Search the web for product demos` in the Blood Agent. Choose **Once** for just that address, **Session** for this project until you close it, or **Project** to also allow connected MCP clients on this device. A redirect can prompt again. **Draft read** and **Draft import** fill the composer. Send the draft yourself, then review any download before adding it to Media. **Undo** removes the imported entry.

With a model selected, ask “What is example.org about?” Open **Timeline context** to check the question with the address hidden. The model can choose to read the page, find media, request one download or take no web action. For a page answer, Ollama can read a short excerpt locally. With a remote provider, review the question first, then choose **Keep local** or **Send once** for the excerpt.

Try “Storyboard a video about example.org” for a text plan. To see the result before changing the timeline, start your request with `Compose:`. A direct request such as “Create a short video about example.org” can append clips automatically. Check the placement shown in the composer before sending.

To manage public HTTPS access for Agent and MCP web requests, open the Agent gear and choose **Network**. Enter a domain and an optional path prefix such as `/images`. Choose **Add** to review the rule, then select **Include subdomains** only if needed. **Save** approves the list on this device. To revoke access, remove a rule or choose **Clear public sites**, then save. Closing the dialog discards unsaved changes. **Revoke** and **Clear session access** take effect immediately for temporary Agent permissions.

For a [private site](docs/desktop.md#private-sites-in-blood) on another computer, try `Read http://studio.lan:3000/demo` with your own server address. Check the warning, full address, port and IP before allowing access. HTTP is unencrypted. **Once** covers one request. **Session** and **Project** cover every path on that site for the built-in Agent only. Project access stays on this computer. Choose **Revoke** beside the private site in **Agent Settings → Network** to remove access immediately.

To use a local model, [set up OpenShell and Ollama](docs/desktop.md#ask-openclaw-from-the-native-panel), then use the model selector beside the send arrow or **Agent Settings → Models**. Pick an installed Ollama model. Your draft stays in place and Clawcut remembers the choice across projects. If the model is unavailable, start Ollama or reinstall the model and choose **Refresh**. You can still run local recipes and find pauses.

In an empty chat, choose **Summarize this cut** or **Suggest tighter trims**. Open **Prompts** for approved skills, timeline questions and clip prompts. Choosing a prompt adds it to your draft on a new line. Use **Shift+Enter** for another line and **Enter** to submit. If you scroll back to an earlier reply, choose **Latest** to follow new replies again.

To inspect existing video splits and trims locally, start with a blank message, choose **Review cuts** and press Enter. For a clipped opening, select a video and choose **Prompts → Fix clipped opening**. Clawcut proposes holding frame 3 over the first three frames. Compare the original with **Preview start** or **Play start** before applying. Audio and duration stay the same. You can undo the change or ask “Remove the opening hold.”

For a picture edit, select one timeline video or image up to ten seconds long. Try “Remove my name from this clip” or “Edit: blur the top left corner.” Clawcut inspects the picture locally and asks the selected model for a short edit. The [offline OpenShell renderer](docs/desktop.md#ask-openclaw-from-the-native-panel) prepares the preview. **Play comparison** shows the original on the left and the edit on the right. Check for missed text and changes to the background. **Keep editing** returns the request to chat so you can revise it against the original. **Apply changes** adds the render to Media and replaces that one picture. Undo restores both together.

To animate a still, select its timeline clip or attach the image in Agent. With an empty draft, choose **Prompts → Animate image**. Send the suggested zoom and pan or describe your own motion. **Play preview** opens the rendered MP4. **Keep editing** restores the request with the original image attached. **Add to Media** saves a separate video. Drag it onto the timeline when you want to use it. Undo and Redo affect the new asset and leave the original cut intact.

To create new shots, choose **Prompts → New video sequence** with an empty draft and no attachment. Try `Compose: 0:00-0:02 A red square moves right. 0:02-0:05 A blue circle grows. Black backgrounds. No captions or sound.` Use **Play preview** to check the sequence, then **Append scenes** or **Replace timeline**. Each shot becomes its own video clip. Replacement clears all tracks, notes and markers, keeps your Media and can be undone in one step.

For a plan first, ask for a storyboard. Send “Build it” as the next message to render that plan for review. Check the action above the send button: a direct request such as “Create a new video about a sunrise” **appends automatically**. “Start over and create a new video about a sunrise” **replaces the timeline automatically**. Start with `Compose:` to review before either change.

Drag **Referrals** from Assets into Agent, or choose **Add asset** in chat. Pick a different item to replace it, or use **×** to remove it. **Timeline context** shows the reference details a model can receive, including which clips use the asset. Attaching an asset keeps its name, path and file private.

Try “Add this at the beginning for 2 seconds.” **Local asset** means Clawcut checks the request on this device without a model. You can also name an image or video and ask to append it. Choose **Preview insertion**, **Play insertion** or **Show original** before deciding. **Apply changes** keeps the existing video in order and leaves voice and music at their original times. Undo removes the insertion.

To separate the soundtrack, start with no asset attached and type “Extract audio from Overview” in Agent. Look for **Local audio** and press Enter or choose the send arrow. Check the clip names, start times, stream and number of new WAV files. Choose **Extract audio** to mute the embedded sound and link each recording on **Clip audio**. **Dismiss** or Escape leaves the project unchanged. Undo and Redo cover the whole batch.

The built-in `/extract-audio` uses your selection. Add clip IDs separated by spaces or commas to choose specific cuts, or use `/extract-audio all` for the whole timeline. Clawcut skips silent clips and duplicates, and reuses a WAV for cuts from the same source and stream. These requests run locally without a model.

With Ollama selected, try “Cut Overview in half” or “Trim 1 second from the beginning of the video clip at the playhead.” **Local trim** means Clawcut can prepare the change without a model. Choose **Preview trim** to inspect the proposed first frame, **Play trim** to watch it, or **Show original** to return to the original playhead. Choose **Apply changes** to keep it or **Decline** to leave the timeline alone. Undo restores the clip and its linked audio together.

Chat shows which proposals you applied, dismissed or undid. After applying a trim, try “I mean 3 seconds” to revise the duration. If you trimmed the start, “Actually, make that one second” measures from the original start. Try “Take another 1 second off” to remove more from the current start. Check for **Local trim** before sending. You can preview and decline the correction without losing the first edit.

In the message field, press **Enter** to send. **Escape** or **Stop request** keeps your draft for another try. In an empty field, press **↑** to recall an answered question from this project and **↓** to move forward. Editing a question ends recall. Press Enter only when you want to send it again.

For an optional subscription, see [ChatGPT and GitHub Copilot in Blood](docs/desktop.md#use-a-subscription-in-blood). Pick **OpenAI** or **GitHub Copilot** in Models. Review what the provider receives before confirming a model. Check **Timeline context** before sending. Sign out from the same tab to remove that account’s local sign-in. Clawcut keeps the selected model unavailable until you reconnect or choose another model.

For [OpenAI API billing](docs/desktop.md#use-the-openai-api-in-blood), choose **OpenAI API · gpt-4.1-mini** beside the send arrow. You’ll need `OPENAI_API_KEY` in the environment that launches Clawcut. API usage is billed separately from ChatGPT. Each has its own transcript access setting.

For a remote question, choose the provider button below your draft to open **Sharing & send options**. Turn off **Send without asking** to review each send across projects and providers on this device. **Send once** submits the question. **Cancel** keeps the draft and sharing choice. Proposed edits still need your approval.

**Share Media names** starts off. Choose **This request only** or **Always for this project** to preview the names a provider can request. The project choice includes future additions and applies to all remote providers on this device. Choose **Off** to revoke it. A copy of the project starts with names off.

To reuse a workflow, discuss it with the Agent, then ask `Could you turn our intro workflow into a reusable skill?` Review the name, description and steps in chat. **Dismiss** discards the offer. **Save skill** installs the reviewed [Markdown instructions](docs/desktop.md#draft-a-project-skill) in this project. Type `/name` with a new request to use them. Saving leaves the timeline unchanged.

Open **Agent Settings → Skills** to inspect built-in and project skills. **Add a skill** copies a Markdown file or a folder containing `SKILL.md` into this project and enables it on this computer. Expand a skill that came with the project or changed on disk to review its instructions before enabling it. For skills that allow it, turn on **Use automatically** to match the current request. **Share over MCP** separately lets local clients read the instructions and settings. They may send them to their model.

Before you send, **Using** identifies a skill you named and **Auto-matched** identifies one Clawcut picked from your message. Open **Timeline context** to check the instructions, question and timeline. From the message field, press Tab twice for remote requests or once for local requests, then Enter or Space to open it. Escape returns to the draft. An unknown or unapproved command stays in the draft. If a skill changes before you send, review the updated context and try again.

The Agent panel opens with the chat field ready. **Summarize this cut** and **Suggest tighter trims** add text to the draft. You can edit it before sending. **Timeline tools** opens the local shortcuts, including **Project summary** and clip settings.

To try a recipe offline, select the Overview video and type `/clean-opening` in the Agent panel. Check **Local replay** and open **Timeline context** to inspect the saved steps. Close the preview and choose **Use skill**. Review the three-frame opening hold. Choose **Apply changes** to accept it or **Decline** to leave the clip unchanged. **Undo** restores the original opening.

**Review cuts** above the timeline stays disabled until you split or trim a video. Hover over it or tab to it for an explanation. Press Escape to hide the explanation.

Open **Review cuts** and choose **Play cut**. Pause and resume at the same frame, or choose **Replay cut** when it finishes. **Mute review** also mutes the main preview. Select a row on the right or use the arrow keys to play another cut. Home and End go to the first and last cuts. With more than ten cuts, enter a number in **Jump to cut** and press Enter, or select **Longest removals first**.

Press **M** to mark the current cut and play the next unreviewed one. Holding **M** marks only one cut. On the last unreviewed cut, **M** marks it and stays there. Choose **Mark unreviewed** to clear a mark. To reach the actions below the list with the keyboard, tab to **Skip to timeline actions** and press Enter.

The line below the picture shows playback progress. A short mark locates the edit in **Timeline**. In **With footage**, the striped section shows the frames you can restore. In **Removed only**, it spans the entire preview.

If detached **Clip audio** continues past the final picture, you can hear up to two seconds after the edit. Restoring footage leaves that audio in place.

Choose **Play all from start** to review the cuts in order. **Play next automatically** also works from the current cut. Pause to mark or restore a cut during automatic playback. The **With footage** comparison always stops after one example.

**Mark reviewed** and **Mark & next** remember your progress for this project folder on this device. Playing examples leaves the main playhead where it was. Choose **Go to timeline** to select the clip and move to the edit. Open the review again there to return to the same cut. Otherwise the review starts at the first unreviewed cut. Changing a source edge makes that cut unreviewed. Undoing the change brings its mark back.

When Clawcut can identify the missing footage, choose **Removed only** to play just the skipped recording and its linked sound. Timeline captions, narration and music stay out of this preview. Switch between **With footage** and **Timeline** to hear the edit both ways before you restore it. An opening hold can prevent restoring a trimmed start. Choose **Undo restore** to reverse the latest restoration and return to that cut, even if it was the last one in the list.

With OpenClaw enabled, **New chat** keeps the previous conversation under **Chat history**. The window keeps up to 20 turns per conversation and five earlier conversations. Closing or switching projects clears them. Reopening a conversation restores its context.

Before asking a follow-up, open **Timeline context**. **Recent discussion** shows excerpts from up to three answered turns. **Previous actions** shows the outcome of each reviewed edit in those turns. Older applied changes can also appear with the current timeline. The selected model can receive that text, even after you switch providers. Start a new chat to ask without earlier messages or outcomes.

For a recording with audible sound and no fade, choose **Find pauses** above the timeline. Shift-click to select several recordings or press Escape to clear the selection before scanning the whole timeline. Press Escape or **Cancel scan** to stop analysis. In the review, **Play proposal** previews one cut. Choose **Play all from start** to hear the proposals in order, or turn on **Play next** and start at any cut. **Original** always stops after one example. **Stop** or switching **Play next** off during the gap keeps you on the current cut. Only **Apply** changes the timeline.

## Packaged editor

The rest of this tour shows the [Electron editor](README.md#desktop-setup), including its Agent settings, MCP connection dialog and export controls. Use it for production projects while the [Blood port](docs/blood-handoff.md) is in progress.

Our example project, Orbit, has two shots. Saturn gets nine seconds, then Uranus gets
six. The last shot lingers a little too long. Here’s how to try a shorter
ending, check the timing and keep the original recording intact.

## Cut on the timeline

![Orbit in the desktop editor. The playhead is six seconds into Saturn, followed by a six-second Uranus clip.](docs/images/orbit.webp)

Drag a recording from **Assets** to the timeline. Move a clip to reorder
it, drag an edge to trim, or double-click for exact frame values. Use
<kbd>Space</kbd> to play and <kbd>←</kbd> <kbd>→</kbd> to find the cut one frame at a time.

| When you want to… | Try this |
| --- | --- |
| Leave feedback at the exact frame | Press <kbd>N</kbd>. Click the yellow flag later to jump back and update the note. |
| Check a moment after export | Press <kbd>M</kbd> to mark a story beat. Each export saves a reference frame. |
| Reuse an intro | Create a title in **Add card**. Edit its linked placements together or save a separate copy. |
| Keep narration in place | Put the voiceover on **Voice** and the soundtrack on **Music**. Both have independent start times. |
| Move recorded sound separately | Right-click a video and choose **Extract audio**, then **Unlink** the sound from the picture. |

Rearrange the workspace with **Agent panel layout**, drag a divider to resize a panel, or collapse it for a larger preview. Switch between light, dark and system appearance in **Global settings**.

[Organize media and edit the timeline →](docs/editing.md#organize-media)

## Preview a trim

> Keep the first 3 seconds of Uranus.mp4.

![The Agent panel proposes shortening Uranus from six seconds to three. Red hatching marks the three seconds that would be removed.](docs/images/trim.webp)

The red hatching shows exactly what would go. Choose **Preview trim** to
watch the 12-second cut, then **Show original** to compare it with the
15-second version. **Apply edits** makes one undoable change. **Dismiss**
keeps the original cut. The source file stays untouched.

This precise duration request runs locally without a model. In the starter
project, try *“Keep the first five seconds of Overview.mp4.”*

### Preview suggested pause cuts

Choose **Find pauses** above the timeline or ask the Agent to *“Remove pauses.”*
Both scan for interior pauses locally without a model. The Agent can also
request a scan that includes quiet starts and ends.

For an interior pause, Clawcut looks for at least half a second of quiet
between sounds. Room noise or music in the recording can hide a gap in
speech. To remove a missed pause, select the clip, move the playhead to
the start of the pause and press <kbd>S</kbd> to split. Then
[trim the start of the second clip](docs/editing.md#edit-the-timeline).

With no selection, reviews cover the whole timeline. Select a video or
Shift-click several to limit the review. Pause scans use the current source ranges
and skip videos with fades or unusable audio. Jump to any suggestion
to hear the join with up to two seconds on each side. **After cuts** plays
the result of your current selection, including nearby edits and pauses you
chose to keep. **Original** plays the unedited recording. **Removed only**
plays just what would go. For a kept pause, that control reads **Pause only**.
With an imported transcript, use the captions button beside the sound control.
Transcript markers keep their original timeline positions after cuts.

In the list, check a cut to include it or uncheck it to keep the footage.
Choose its timecode to preview it without changing the selection.
**Select all cuts** controls the entire list. A dash means only some cuts are
selected. Use **Restore selection** to recover the selection you had before
a bulk change. **Leave 0.4s** keeps a longer pause than the default **Leave 0.2s**.
For a quiet start or end, the choices leave 0.1s or 0.2s next to the sound.
**Cancel**, **Esc** and the close button ask before leaving a list of suggestions.
**Keep reviewing** preserves your choices. **Leave review** discards the choices
and leaves the timeline alone. To reopen the latest scan, restore the same
selection (or clear it for the full timeline) and choose the button showing
the pause count, such as **Review 8 pauses**.
Editing or closing the project clears the scan.

Use **←** and **→** to jump between suggestions, **O** to compare, **K** to
keep and **C** to cut. **Play all from start** previews the joins in order.
**Play next automatically** starts the next preview after the current one
finishes. Comparing the original pauses the sequence. Playback leaves your
choices unchanged. Tab past the master checkbox to **Skip to batch actions**
when you want to bypass a long list. In lists of more than ten cuts, type the
number in **Jump to cut** and press Enter. **Home** and **End** go to the first
and last cuts. When a batch exceeds the clip limit, you can select the longest
checked cuts that fit. **Restore selection** reverses that choice before Apply.

Check the time saved and the count on **Apply** below the list. One undo
restores the whole batch. Linked audio follows the video. Independent audio
stays at its original time.

If you ask an external agent to review cuts, a client that supports MCP forms
can show you how much time the cuts would save and let you choose **Review in
Clawcut** or **Apply**. Other clients open the review in Clawcut automatically.

### Review cuts already on the timeline

After you split or trim a recording, choose **Review cuts** above the timeline
or type “Review cuts” in Agent. Both open existing edits. Use **Find pauses**
to look for new suggestions.
Small triangles on the ruler mark edit points. You can play across each join
or choose **Go to timeline** to edit there. This works for manual edits and
applied suggestions alike. A plain split skips no frames.

When Clawcut can identify skipped frames, **Removed only** plays the source
footage. **With footage** previews how the moment would sound and look if you
restored it, including the surrounding video. **Restore** extends the clip
and its linked audio in one edit. The review stays open. **Undo restore**
reverses that edit in place. Pause automatic playback to mark or restore a cut.
If another video clip already uses any part of that source range, Clawcut
leaves the join available to review and hides Restore to avoid duplicating footage.
Independent audio stays put. Undo and Redo cover the current session. After
reopening a project, Clawcut rebuilds the list from the saved clips and their
source ranges. It needs the source media to play the footage and can’t
reconstruct an entire deleted clip from a missing timeline entry.

**Mark reviewed** remembers your place on this device for this project folder.
Choose **Mark & next** or press **M** to mark the current cut and play the
next unreviewed one. On long lists, **Longest removals first** moves the
largest gaps to the top. This changes only the order of the review.
After **Go to timeline**, reopening the review at that same edit brings you
back there. Otherwise you start at the first unreviewed cut. Changing the
frames at a join makes it unreviewed again. **Done** closes the list. Review is optional.
Export uses the current timeline regardless of review progress.

### Ask OpenClaw for help

The Agent starts with local Ollama. In **Agent Settings → Models** you can
connect [GitHub Copilot](docs/openclaw.md#optional-github-copilot-plan) or
[ChatGPT](docs/openclaw.md#optional-chatgpt-plan). Choose a model to use it
and review the text you’ll share in the composer.

For an edit that needs judgment, select a voiceover and ask *“Trim the dead
air from this clip.”* The local media worker measures quiet sections at
both ends. Check the suggested boundaries against the narration before
applying them. Pauses in the middle stay in place.

- **Fix an opening frame.** Select a video and use `/clean-opening`. Compare the original with a three-frame hold side by side. The sound and duration stay the same.
- **Assemble a cut.** Try `/assemble-video Start with a two-second title, then use the first five seconds of each recording.` Review the editable shots before applying them. A connected MCP agent can also [append a sequence](docs/editor-mcp.md#assemble-an-editable-timeline) for review. Undo restores the previous timeline in one step.
- **Work through feedback.** Pin a note, then ask the Agent to address it. Review the proposal against the same timeline.
- **Reuse a workflow.** Add Markdown instructions in **Agent Settings → Skills**. Invoke them by name and inspect the context before sending.

When a temporary file hits the default 64 MiB limit, Clawcut suggests a larger
limit if the sandbox has room. A known 100 MiB write gets **Increase to 128 MiB
and retry**. A 127 MiB write or a stream of unknown length gets **Increase to
256 MiB and retry**. Clawcut remembers your choice for this project on this
device. Each increase needs your approval. The Agent resends your prompt.
MCP retries the same preview.

Choose **Custom limits** or **Adjust render limits** to open **Project Settings →
Render limits**. Pick a preset, enter a file size in MiB or adjust render memory.
Choose **Save limits**, then resend your prompt or select **Retry preview**.
**Restore defaults** resets both values for this project on this device.
[How render limits work →](docs/animation.md#render-limits)

[Set up OpenClaw](docs/openclaw.md) · [Compare opening frames](docs/openclaw.md#repair-a-clipped-opening) · [Write a skill](docs/openclaw.md#skills)

## Bring your own agent

Connect a local Model Context Protocol (MCP) client to the open editor.
It sees the current cut, including unsaved changes. You can ask about
the timeline from your coding session and review the result in Clawcut.

| 1. Choose a client | 2. Explore the tools |
| --- | --- |
| [![Connect an agent dialog with client-specific guides and a generic MCP option](docs/images/connect.webp)](docs/images/connect.webp) | [![Tools tab showing timeline inspection, audio extraction and edit proposals with read and write hints](docs/images/tools.webp)](docs/images/tools.webp) |
| **MCP → Connect an agent** generates the command or settings for your running build. Keep Clawcut open and start a new client session. | **MCP → Tools** lists what your build supports. Search descriptions, filter by access, or expand a tool to see what it can change. |

Try *“Read my open notes and tell me which clips they refer to. Don’t change
anything.”* Then ask for a specific edit.

The screenshots show **Always allow**, an optional setting. Clawcut starts
in **Review**. Use **MCP → Access** to change or revoke direct control.
Clients running as your OS account can read project metadata and open or create
projects by path even in Review.

[Connect your client](docs/editor-mcp.md#manual-setup) · [Understand access modes](docs/editor-mcp.md#choose-how-to-review-requests)

## Choose what the agent can access

<p align="center">
  <img src="docs/images/network.webp" width="600" alt="Network settings showing a temporary session grant, a project path prefix and the Include subdomains checkbox">
</p>

The built-in Agent runs in an OpenShell sandbox. The editor keeps the
project folder on the host and handles media operations locally. When the
Agent needs network access, review the URL and allow it once, for this
project session or permanently for the project. Choose **Deny** to stop.
Use **Agent Settings → Network** to revoke temporary grants or edit saved
hosts, path prefixes and optional subdomain access.

A site on a private network needs separate explicit approval. Check the address and port before allowing access.

Ollama is the default. If you select a remote model, inspect **Timeline
context** for the text it will receive, including notes. External MCP
clients have their own model and sharing settings.

[Network permissions](docs/openclaw.md#network) · [Sharing media names](docs/openclaw.md#sharing-media-names)

## Export a version

<p align="center">
  <img src="docs/images/export.webp" width="424" alt="Export video dialog with 4K MP4 selected and options for SRT, WebVTT and a text transcript">
</p>

Press <kbd>⌘</kbd> + <kbd>E</kbd> to export an MP4 at 1080p, 1440p or 4K.
Choose **Transcript** in Assets to search spoken
words and jump to a moment before export. With [local Whisper](docs/editing.md#captions-and-transcripts)
installed, Clawcut transcribes recordings during idle time. Export can reuse
the timed dialogue, transcribe the finished mix or use imported phrases.
SRT, WebVTT and plain text files sit beside the video.

Open **Export history** to check the result. Each version keeps the
project snapshot, technical checks and story-beat frames. If the shorter
ending feels rushed, undo the trim and export another version. Both
renders stay in the project.

[Export and captions guide →](docs/editing.md#export-a-version)
