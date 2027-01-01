# Editing a demo

For the **Blood preview**, follow the [Flight analytics walkthrough](../FEATURES.md#try-the-blood-editor). **Save copy** writes a separate project file. Reopen that file to see your edits.

The steps below cover the **Electron editor**. Its desktop demo uses generated video and audio. The browser demo runs
a silent Orbit tour with illustrations and example waveforms. Browser edits
last until you close or reload the page.

## Start a project

On first launch, Clawcut opens a saved demo project in `Documents/Clawcut`.
Later launches reopen your last project, falling back to the demo if needed.
Change the projects folder in **Global settings**. Use **File → New Project** to pick
another folder, or **Open Project** for an existing project.

## Organize media

Import recordings, images, voiceover and music. Clawcut copies originals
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

## Edit the timeline

Drag to reorder video, drag a selected edge to trim, or double-click a
clip to enter exact frames, change layout, fade, mute, or replace a take.
Video runs continuously at 30 fps.

### Title cards

Choose **Add card** in Assets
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

### Extract audio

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

## Playback and notes

Space toggles playback. Arrow keys step one frame. Hold either frame
button to step slowly, or hold rewind or forward to jump five seconds
at a time. Release to stay paused there. You can also hold Space or
Enter on a focused button. S splits at the
playhead, N adds a review note, M adds a story beat, and ? shows shortcuts.
Right-click the timeline or press Shift+F10 on a focused clip or ruler
to add a note or story beat. A clip’s menu also offers split, settings,
and delete. Click a note in the sidebar or its yellow flag to jump to it and
edit it inline. The selected note and flag stay highlighted. Choose **Save note**
(⌘/Ctrl+Enter) to apply the text and status together, or Escape to cancel.
Use Cmd/Ctrl+Z and Shift+Cmd/Ctrl+Z to undo and redo.

In **Assets**, choose **Transcript** and then **Import transcript** to load a
text file or paste lines such as
`4.5 Open the dashboard`, with times in seconds. **Toggle preview captions**
beside the sound control follows the playhead. This only affects playback.

## Save the project

Clawcut saves `project.json` two seconds after your last edit. Undo, redo
and applied agent edits count. Playback and selection changes don't.
Turn off **Global settings → Autosave** for all projects on this device, or
press ⌘/Ctrl+S to save immediately. If the file changes outside Clawcut,
the editor offers to reload it and refuses to overwrite it. Replace
media inside the editor so metadata stays current.

## Export a version

Choose **Export** (⌘/Ctrl+E). Select **1080p**, **1440p** or **4K**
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

From a local MCP client, use [`export_video`](editor-mcp.md#export-a-video)
with a destination folder or MP4 path. Omit the path to choose a location
when prompted. The tool offers the same resolutions and optional files.

Quitting during an export asks first. Choosing **Cancel export and quit** stops
the render and removes the unfinished video.

Open **Export history** to review checks and story-beat frames. Clawcut
keeps a numbered copy of each render in the project, starting with
`exports/v001/video.mp4`, alongside a snapshot and checks in `report.json`
and a JPEG for each story beat. **Show in folder** reveals the project copy.
The checks flag potential issues with duration, dimensions, audio loudness,
color, cropping, dark frames and flashes. Inspect the video before sign-off.

When a preview or export has more than 50 video clips or more than 50
clips with sound, Clawcut renders the picture in groups of up to 25 clips
to reduce memory use. The final encoder takes the picture and up to 24
audio inputs. Clawcut first combines adjacent sounds. If there are still
too many inputs, it mixes overlapping sounds in timeline order and restores
long gaps during the final mix. Temporary audio takes about 23 MB per
minute of combined audio and is removed when rendering finishes.

## Playback files

Press Play after a trim or reorder to review the new cut immediately. The
viewer cues the next clip on each track and holds images and title cards
for their timeline duration. If the desktop cannot decode a source, FFmpeg
prepares a local playback copy of that asset. The first playback may take
longer. Later edits reuse the copy for the rest of the project session.

Temporary playback copies and render files live in `.clawcut/tmp/`.
With Clawcut closed you can remove the scratch directory.
Keep the other project files together when moving a project.

## Captions and transcripts

### Edit by transcript in Electron

Choose the **Transcript** tab beside Assets and Notes, or **Edit by transcript** in the project menu. Save your project in a folder, then add a recording with speech or a voice track to the timeline. Silent videos, muted audio and Music tracks do not supply editable words. The panel explains what is needed when no words are available. Drag the panel divider or focus it and use the arrow keys to widen the reader; it can grow to 720 pixels where the window has room.

This panel follows the audible timeline. Choose **Search & settings** to search a recording, check progress, resume Whisper or change sharing permissions. Imported timestamped phrases remain separate.

Click a word to seek. Drag or Shift-click to select a passage. Left/Right move between words; Up/Down follow the displayed lines. Hold Shift to extend the selection. Command/Ctrl+A selects this transcript, including words beyond the visible page. Home/End navigate the line; Ctrl+Home/End or Command+Up/Down navigate the transcript. Copy copies only your selected words. Cut copies the words as text and removes their time from the timeline; pasting text does not insert media.

**Correct text** changes a single timed word by default. For repeated words, optionally check **All matches in transcript (count)**. Matching uses whole words, so correcting “Meta” does not change “metadata”. Corrections affect every use of each matched source word in the project and are saved for cached captions. Audio, video and timing are unchanged; one Undo restores the correction. Imported captions and a new transcription of the finished mix can have different text.

You can also ask the built-in Agent, “Rename Meta to Moota everywhere in the transcript.” Explicit whole-word renames run locally and open text-only approval. Local MCP offers the same operation as `correct_transcript`, with its normal review/direct access rules.

After timeline dialogue has finished processing, press Delete or Backspace on the selected words or choose **Remove from timeline**. This applies the selection immediately as one undoable cut, without interrupting you with a modal. The cut includes any intervening gaps and closes time on all tracks, including Music. The reader keeps a cursor at the join: Delete removes the next word and Backspace removes the previous word. Undo restores each deletion.

Choose **Preview cut** if you want to check a selection first. **Find fillers** and Agent/MCP suggestions also open the shared cut-review workspace: the same player, After cuts / Original / Removed only comparisons, navigation and selection queue as pause review. Adjust transcript boundaries a frame at a time, then apply or cancel. An accepted batch is one undoable edit. The transcript selection appears as a shaded timeline band behind the playhead.

**Find fillers** shows its scope beside the button: the selected passage, selected clips, or the whole transcript. You can choose **Whole transcript** even with words selected. It matches recognized English hesitations such as “um”, “uh” and “ah”; it does not remove the whole passage. Reactions like “ah” start unchecked. The built-in Agent can also open review with “Remove ums and ahhs”, “Cut out the filler words from the whole timeline” or `Remove "let me start again"`. Agent/MCP requests default to selected clips or the whole timeline, and honor an explicit whole-timeline scope. These commands run locally with local transcript access. Check the words and listen for clipped syllables. Missing text alone does not mean the recording was silent.

### Search and export

In a saved desktop project, choose **Transcript → Search & settings** or **Background
transcript** in the project menu. Search the current cut and choose a phrase
to jump to the matching words. The browser sample opens the importer directly.
Choose an original recording to find unused takes. The percentage measures
how much of the audible dialogue tracks has been processed. A missing match
in partially processed audio is inconclusive.

With Whisper installed, Clawcut starts automatically after a short idle
period. It prioritizes Voice, Clip audio and embedded sound, then other
recordings. Sources used only on Music are skipped. Playback, scrubbing,
media preparation and export interrupt work. On macOS and Linux, playback,
scrubbing and media preparation hold the current two-minute window and let it
continue afterward. The tool keeps its memory while held. Time spent on
hold does not count toward its timeout. If Clawcut exits unexpectedly, the
worker stops the tool and removes temporary audio and recognition files.
On Windows the window starts over. **Pause** stops new work until you resume
or reopen the project.
**Pause** and export cancel the current window on every platform. Completed
windows stay cached. Use **Retry** after fixing a missing
installation or an unreadable recording.

Opening a project restores saved words without waiting for idle time.
Clawcut reads each recording in full the first time to match it to its saved
words, so large files take longer. It then remembers the match and skips that
read until the file is changed, moved or replaced. Recordings on exFAT, FAT,
HFS+, Windows or network drives are read each time because their change times
aren't reliable enough. An external drive may be read again after you reconnect
it. If playback or scrubbing interrupts a read, it starts over after the
editor is idle.

Timed words are stored locally in `clawcut.sqlite` under Electron’s user
data directory. Identical recordings can reuse completed work across
projects. Removing a recording from the project leaves its cache on this
Mac. The cache does not travel with the project folder.

### Transcript access

In **Global settings → Transcript access**, choose **Allow** or **Block**
separately for **Local Ollama agent**, **ChatGPT plan**, **GitHub Copilot**, **OpenAI API** and
**Local MCP clients**. Local Ollama starts allowed. Remote providers and
MCP clients start blocked. Existing choices are preserved.
In **Project Settings → Transcript access**, select **Use global default**,
**Allow** or **Block** for each. The same controls appear in **Assets →
Transcript** so you can change access without leaving your search. Changes
take effect immediately.

Clawcut remembers overrides on this device for the original project folder.
A copied project starts with the global defaults. Access includes unused
takes. Remote providers can receive requested words and timings. Audio and
video stay on this device. MCP clients may retain or forward results.
Direct editing access is a separate permission.

The audio export option reuses complete local timings mapped to the current
cut. Whisper transcribes the finished mix once for all selected files if
Music is audible, processing is incomplete, speech overlaps across tracks
or no cues are available. Check the words and timing before uploading SRT
or WebVTT. The TXT file omits timestamps.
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

On Windows and Linux, the [live CI jobs](../.github/workflows/app.yml) use
Python 3.12 for Whisper and CPU-only PyTorch. To use the same versions locally,
install Python 3.12 alongside Clawcut’s pinned Python. Keep Whisper in its own
environment so it does not change the editor’s media worker.

In Windows PowerShell with the Python launcher, run

```powershell
py -3.12 -m venv "$HOME\.clawcut-whisper"
$env:Path = "$HOME\.clawcut-whisper\Scripts;$env:Path"
python -m pip install torch --index-url https://download.pytorch.org/whl/cpu
python -m pip install openai-whisper==20250625
python -c "import whisper; whisper.load_model('base', device='cpu')"
```

In a Linux shell with Python 3.12 and its venv module, run

```sh
python3.12 -m venv "$HOME/.clawcut-whisper"
export PATH="$HOME/.clawcut-whisper/bin:$PATH"
python -m pip install torch --index-url https://download.pytorch.org/whl/cpu
python -m pip install openai-whisper==20250625
python -c "import whisper; whisper.load_model('base', device='cpu')"
```

Start Clawcut from that shell. Repeat the PATH line in new sessions. If you
launch a downloaded build, set [`CLAWCUT_PYTHON`](desktop.md#run-an-artifact-outside-the-checkout)
to the absolute path of the media worker’s Python with Pillow.
To check that the CLI is visible, run `whisper --help` before launching.

If you already imported timestamped phrases, choose **Imported transcript**
under **Caption source** to skip Whisper. Clawcut uses those timeline times
as supplied, so check them after editing. Each phrase ends at the next
phrase, six seconds later or the end of the video, whichever comes first.
With no audible clips, an imported transcript is used automatically.
