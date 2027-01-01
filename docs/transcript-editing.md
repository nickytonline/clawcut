# Transcript-based editing in Clawcut

**Product requirements · Draft for review · January 2027**

**Target:** Electron desktop on macOS, Windows and Linux. [Parent PRD](PRD.md#transcript-based-editing-electron) · [Background transcription](PRD.md#background-transcription) · [Current editing guide](editing.md#captions-and-transcripts)

## Problem and outcome

A developer records a product walkthrough, starts a sentence twice, describes a command, then waits while it runs. Finding the bad take by scrubbing takes longer than spotting it in text. The word “Pulumi” also came out wrong in the captions. Fixing the spelling must leave the recording intact. Removing the false start must keep the screen action and narration together. The wait may contain an important result even if nobody speaks.

Make these jobs approachable for DevRel teams, educators and independent creators who know their material and have little experience with a timeline. The first success is a person who can remove a bad take, hear a clean join, fix a technical term and export a synchronized demo without learning how to split clips. Keep the timeline and viewer available for precision and visual context.

## Evidence and product decisions

These are qualitative reports and documented workflows. They do not establish prevalence or universal defects in current releases.

| Evidence | Requirement |
| --- | --- |
| [Descript users report clipped speech, laughter and crosstalk](https://descript.canny.io/feature-requests/p/shorten-word-gaps-should-analyze-audio-to-prevent-cutting-off-words) and [difficult timing repairs](https://descript.canny.io/feature-requests/p/correct-textaudio-alignment-errors). | Preserve time outside the selection, expose boundaries, play the join and allow frame adjustments. A missing word never proves silence. |
| [Screen recording and separate audio sync reports](https://descript.canny.io/feature-requests/p/link-synced-media-together) and [requests to see text and tracks together](https://descript.canny.io/feature-requests/p/edit-sequences-in-main-window-sync-transcript-and-sequence). | Keep the same playhead, highlight the interval on the timeline, show affected tracks and check sync after every edit. |
| [Premiere users report neighboring words removed](https://community.adobe.com/bug-reports-733/using-search-and-delete-in-text-based-editing-removes-more-than-requesting-905318) and [unnatural pacing](https://community.adobe.com/feature-requests-730/feature-request-allow-setting-fixed-pause-duration-after-deleting-pauses-in-text-based-editing-1328765). | Match whole words, review each occurrence, avoid silently deleting neighboring gaps. |
| [Kdenlive Speech Editor](https://docs.kdenlive.org/en/effects_and_filters/speech_to_text.html), [Premiere Text-Based Editing](https://helpx.adobe.com/premiere/desktop/edit-projects/edit-video-using-text-based-editing/overview-of-text-based-editing.html), [Descript](https://help.descript.com/getting-started/edit-like-a-doc) and [Camtasia Audiate](https://www.techsmith.com/learn/tutorials/audiate/camtasia-audio-sync/) support editing from speech. | Start with the assembled timeline, clearly separate text corrections from media edits and keep the basic workflow local. |

### Pain-point backlog

Research checked January 1, 2027. Prioritize the editing task and the cost of repairing a mistake, rather than copying a competitor's interface. Reports below are qualitative; repeated comments support prioritization, not a measured failure rate. A resolved report remains useful regression evidence.

| Priority and pain point | Evidence and status | Clawcut response and acceptance check |
| --- | --- | --- |
| P0 · Editing is hidden or unexpectedly stops working | [Premiere, November 2025](https://community.adobe.com/questions-729/cannot-edit-transcript-in-text-based-editing-1621595) and [February 2026](https://community.adobe.com/questions-729/text-based-editing-transcript-selection-no-longer-creates-timeline-selection-in-26-0-1-ripple-delete-broken-1551706): both authors confirmed a faint in/out toggle was the cause. These were mode-discovery problems, not established deletion-engine failures. | Visible **Edit transcript** entry, no hidden enable-editing mode, explicit recovery states. Test a new, unsaved, silent and ready project. Selecting words must produce the corresponding timeline range. |
| P0 · Selection and correction take too many steps | [Descript's April 2026 request](https://descript.canny.io/telethon/p/reduce-steps-needed-to-correct-transcript-errors) has several reports of fiddly selection/corrections; marked **shipped June 17, 2026**. [Current correction documentation](https://help.descript.com/script-editing/correct-your-transcript) describes Correct/Correct All and a continuous correction mode. | Immediate passage deletion, retained cursor, visual-line navigation, scoped select-all/copy, and inline one/all corrections. Automated checks cover selection across a rendered page boundary. Continuous multiword correction remains a follow-up. |
| P0 · A cut removes neighboring speech or laughter | [Descript gap-cutting thread](https://descript.canny.io/feature-requests/p/shorten-word-gaps-should-analyze-audio-to-prevent-cutting-off-words): repeated reports and a July 2026 staff explanation of alignment errors. [Premiere search/delete report](https://community.adobe.com/bug-reports-733/using-search-and-delete-in-text-based-editing-removes-more-than-requesting-905318): neighboring words removed. These reports do not establish current release-wide behavior. | Keep transcript gaps separate from measured silence, reject overlap with unselected words, preserve surrounding gaps, and use the shared preview with frame adjustments. Domain checks are implemented; real speech, laughter, crosstalk and export listening remain release gates. Transcript timing alone cannot guarantee clean syllable boundaries. |
| P0 · Replace-all changes parts of unrelated words | [Descript whole-word request, November 2025](https://descript.canny.io/feature-requests/p/correct-all-function-should-default-to-whole-words), a single concrete report. | Whole-token matching by default, an explicit **All matches** checkbox and count, punctuation preservation, one Undo. Check `Meta`, `Meta,` and `metadata` together through UI, Agent and MCP. |
| P0 · Keyboard access is mistaken for full accessibility | [Descript accessibility request, September 2026](https://descript.canny.io/feature-requests/p/accessibility) asks for start/end selection without holding Shift. This is a specific requested workflow, not an accessibility audit. | Retain logical focus through cuts and page changes; expose selected words, playhead, named controls and selection time to assistive technology. Test keyboard-only operation and high-contrast focus. VoiceOver on macOS and NVDA on Windows, including long selections and correction fields, remain required human checks. Start/end marking without held modifiers is a follow-up. |
| P1 · Recovery becomes a guessing game | [Descript undo-history thread](https://descript.canny.io/feature-requests/p/undo-history): multiple requests, including January 2026, distinguish named action history from timestamped project snapshots. | Existing one-step Undo/Redo covers every accepted edit. Next: named transcript history and restoring one removed passage without undoing later work. Verify restored source offsets, linked audio and captions. |
| P1 · Long recordings are hard to navigate and slow to reopen | [Descript long-selection request, April 2026](https://descript.canny.io/feature-requests/p/timeline-navigation); [Premiere transcript-size thread](https://community.adobe.com/feature-requests-730/provide-a-way-to-delete-a-transcription-1329726) contains repeated requests to clear transcripts and reports of slow projects. | Bound rendered words, keep recognition in the local cache rather than copying the whole transcript into project history, and preserve focus at page transitions. Next: continuous long-document navigation and deliberate cache management. Measure cached open, p95 keyboard latency, memory and playback stalls on an hour-long recording; record hardware and results. No performance claim before measurement. |

**Release gate:** first-use discoverability, keyboard behavior, adjacent-speech preservation, synchronization, one-step recovery and transcript permissions come before additional automation. User-selected exceptions must survive review. No model is required for literal correction or filler matching. Keep remaining work in the milestones below; this research does not expand into publishing, scheduling or social writing.

## Scope and sequencing

| Milestone | Deliverable |
| --- | --- |
| 1. Edit the current cut | Timed words in the library, seek and playback indication, contiguous selection, text-only corrections, preview and ripple deletion, deterministic filler and literal phrase review, Agent and MCP entry points, undo/redo and save/reopen. |
| 2. Refine the transcript | Multiword spelling corrections, find/replace with exceptions, reusable technical vocabulary, manual alignment repairs, speaker labels, explicit gaps, improved long-recording navigation and selective recovery of previous cuts. |
| 3. Assemble by text | Cut/copy/paste, reorder passages, choose between repeated takes, assemble highlights from sources and use a transcript selection as a future Short. |

Separate decisions: native Blood UI, automatic highlight ranking, portrait layouts, branded captions, social posts, scheduling and publishing. Voice synthesis, rewriting spoken words, translation, remote transcription and generative repairs are outside this feature. Existing timeline and export workflows remain available without Whisper or a model provider.

## Experience

### Open and navigate

1. Open the visibly labeled **Transcript** tab beside Assets and Notes, including at narrow panel widths. **Edit by transcript** in the project menu opens the same panel. Keep the tab visible before saving; show save/add-speech guidance inside the Transcript panel. Keep Assets focused on asset management, without a transcript promotion block. Explain why silent video, muted audio and Music tracks provide no editable words. Keep access to the existing background transcript dialog for search, source browsing, progress, pause/resume, retry, import and sharing permissions. Keep the panel resizable and collapsible; allow up to 720 CSS pixels where the window has room, reserving at least 350 pixels for the viewer and 264 for an open Agent panel. No setup wizard or automatic edits.
2. Show the current audible timeline in reading order, with short paragraphs and timecodes. Include audible Voice, Clip audio and embedded speech in the render plan. Exclude muted audio, unused takes and Music. Source search stays read-only. Imported phrases have no reliable word timing; keep them separate from editable timed words.
3. Click a word to pause and seek. Indicate the playing word, including after scrubbing or timeline edits. Keep the reader near the current passage across edits. Leave gaps unhighlighted. Navigation must not create history, change the cut or send text to a provider.
4. Distinguish no dialogue, incomplete processing, paused recognition, unavailable Whisper, failed processing and completed audio with no recognized words. Link to recovery controls. Allow navigation through available text. Disable destructive review until timeline dialogue coverage is complete. Unused sources still being indexed must not block a complete timeline.

### Select and edit

- Drag, Shift-click or use Shift+arrows to select a contiguous range in either direction. Up/Down follow rendered lines and retain the desired column. Home/End move to line boundaries; Ctrl+Home/End or Command+Up/Down move to transcript boundaries; Shift extends these moves. Command/Ctrl+A selects the whole transcript, including unmounted words, only when focus is in its reader. Copy copies selected words as plain text. Cut copies the text and performs the same media deletion as Delete; pasting/reordering media is a later milestone. Correction fields retain native text-editing shortcuts.
- Show the matching time span as a shaded band with a short ruler marker behind the playhead, not a second full-height cursor. Distinguish the playhead underline, selection shading and keyboard focus ring in light and dark themes. Escape clears selection. Provide named buttons for essential actions. Keep shortcut descriptions in accessible descriptions and tooltips rather than persistent instructional paragraphs.
- **Correct text** edits spelling and punctuation for one timed word. Prefill the original text; default to this source word. Offer an unchecked **All matches in transcript (count)** option for repeated whole tokens, covering the current audible timeline. Explain that every use of each corrected source word in this project reflects the correction. Enter saves, Escape cancels. Backspace and Delete in the field edit text only. Reject empty or excessive corrections. Offer a separate removal action. Never change recorded audio, video, timing or the shared speech cache. One Undo restores either correction scope.
- **Remove from timeline** or Delete/Backspace with focus on selected words applies the whole deliberate selection immediately as one undoable edit. Keep a word-boundary cursor at the join and retain keyboard focus, including when focus is on the transcript panel itself. Delete then removes the next word; Backspace removes the previous word. Arrows move the cursor and Shift+arrows extend a passage. Block repeat deletions until fresh words arrive. Do not open a review modal for every deletion. Show the time range, all-track ripple behavior and intervening gaps beside the selection before deletion. Offer **Preview cut** as an optional route to the shared cut editor.
- Search and source browsing must never turn filtered, noncontiguous hits into a continuous time selection. After an edit, undo, redo, replacement, project switch or transcription change, resolve words from the current cut again. Stale selections cannot silently retarget another passage.

### Review cuts and fillers

- **Find fillers** runs only on request. Default to English hesitation sounds such as “um”, “umm”, “uh”, “uhh”, “ah” and “ahh”. Normalize case and surrounding punctuation. Match entire tokens, never substrings in technical identifiers or words such as “summary”, “Ubuntu” or “ahoy”. Do not infer that “like”, “so”, “well”, “right” or “you know” are disposable. A literal phrase request can target them. Do not claim to detect sounds Whisper omitted.
- Show a scope control beside **Find fillers**. Default to the selected passage, otherwise selected clips, otherwise the whole transcript; the person can explicitly choose the whole transcript without clearing their selection. A passage scopes the scan, never authorizes deleting all words within it. Selection is a shortcut, not a prerequisite.
- Show individual results in timeline order, with context, timecode and include/exclude controls. Support all/none, reviewing one at a time and applying a subset. Flag ambiguous “ah” reactions for opt-in when doing general cleanup. Keep a count and total duration visible. State when there are no matches. Never automatically delete everything after a scan.
- Use the same cut-review workspace, player, comparison modes, navigation, queue and batch actions as pause review. Transcript words identify the candidates; they do not need a separate review UI. Bulk cleanup and Agent/MCP suggestions still require a human Apply.
- For each candidate, offer playback of the original and proposed join with approximately two seconds of context on each side, clipped to project bounds. Use the same player and compiled draft that Apply uses, including other included cuts nearby. Let the person adjust edges a frame at a time. Keep preview disposable, stop it on cancellation, choice changes or project changes, and reject late completions.
- Protect unselected dialogue. If another recognized word overlaps the requested interval, require the person to narrow the range or explicitly select all affected speech. Explain concurrent voices. Keep unclear detections out of automatic selection. Gaps around individual fillers remain intact. Use **Find pauses** for actual silence detection.
- Apply only included, valid intervals as one undoable action. Return the playhead to the first join, clamped to the last remaining frame. Save through normal project autosave. Cancel, empty selection, failed validation or stale approval create no edits or history entries.

## Timing and data contract

- Resolve the live project revision and transcript version against the saved session. Derive timeline words from cached source milliseconds using the same audible clip offsets, trims and midpoint ownership as transcript search and caption export. A split must not cause duplicate words. Use integer 30 fps half-open intervals `[start, end)` independent of export fps. Round shared word boundaries consistently and retain at least one frame per selectable word.
- Compute all cuts on the original timeline, sort intervals, merge touching intervals, then close each removed gap once. Never insert zero-length segments. Keep stable IDs where possible, mint unique IDs for new segments, and preserve offset, layout, opening holds, mute and linked audio relationships. Handle a linked track stored before its video. A split that would repeat a fade or invalidate a card needs a clear recovery message.
- First release: a timeline deletion removes the same time on **all tracks**, including independent Voice, Clip audio and Music. Show this beside a manual selection and before batch Apply. Shift subsequent starts by removed time, preserving gaps. Keep still offsets at zero. Preserve clip notes on surviving targets, detach deleted targets at the join, map time notes, ranges and beats through the edit. Remove imported phrase markers inside the deletion and shift later markers. Other editing operations retain their current marker behavior. Never modify original files.
- Validate the full result, including the 500-clip ceiling. On failure, keep the original and let the person exclude cuts. Avoid partial application. Use normal project history for text corrections as well as media edits. A fresh edit after undo clears redo.
- Keep version 1 projects readable. Persist only explicit spelling overrides keyed by project asset and source word times. Remove obsolete entries when an asset leaves the project. Keep original recognition results device-local. Apply overrides to display, authorized search and sidecars generated from cached words. Finished-mix retranscription and imported captions have different timing sources; disclose that they may omit corrections. Do not silently copy words into notes or markers.

## Agent and local MCP

All entry points use the same matching, range resolution, draft validation and application guards. These are local editing operations. A person's explicit Delete applies their selection directly; bulk scans and Agent/MCP suggestions require human Apply in the shared review, even when an MCP client has direct access.

| Request | Expected behavior |
| --- | --- |
| “Remove ums and ahhs.” / “Cut out the filler words.” | Open the local filler review for the selection, otherwise the whole timeline. No model request. |
| “Remove the ums from the entire timeline.” | Honor explicit scope even if a clip is selected. |
| “Remove ‘let me start again’.” | Review literal whole-word matches. Keep repeated occurrences individually controllable. |
| “Don’t remove the ums.” / “What are filler words?” | Never trigger deterministic removal. |
| “Rename Meta to Moota everywhere in the transcript.” / “Replace all occurrences of Meta with Moota throughout the transcript.” | Route locally to text correction; honor the explicit timeline scope even when a clip is selected. Show matched source-word count and one undoable correction. Never propose replacing or muting audio. |
| Select a word and correct a product name | Change only that recorded word's spelling. All uses of that source word in the project reflect the correction. |

- Advertise `review_transcript` in Electron `tools/list`. Require a fresh revision from `get_editor_state` on the same connection. Accept a bounded literal phrase or a constrained filler list and an optional explicit scope or clip. Reject contradictory parameters, raw frame edits, regexes and unknown targets. Return `pending_review` when the review opens. No tool argument authorizes Apply.
- Advertise `correct_transcript` for whole-token spelling/name replacements, case-insensitive with surrounding punctuation preserved. Accept `search`, `replacement` and optional `scope` or `clipId`. Check full coverage and effective Agent/MCP transcript permission at request and application time. The internal Agent and MCP Review mode show a text-only approval; MCP direct mode can apply it. Apply all matched source corrections atomically, without changing media, and return a count rather than transcript text. An explicit command parser precedes the general planner; broader small-model routing is separate future work.
- Default scope follows the selection; an explicit timeline or clip wins. Restrict candidates to complete matches in scope; the playhead alone never selects a clip. If the requested selection is missing, ask for a selection without exposing IDs in chat. Show all tracks affected by closing time even if a single clip supplied the words.
- Check transcript permissions at request and review time. Local MCP sharing is blocked by default. Respect local Agent access separately. Never use a denied route to retrieve words. Keep words out of status updates, public editor state, diagnostics and automatic conversation history. Present the local route before sending. Never send media to a provider. No new filesystem access, shell, network permission or sandbox bypass.

## State and recovery

Use the existing transcription actor, TanStack Query, editor dialog, project store and preview engine. The interaction states below describe allowed transitions. User-facing commands must follow the same rules regardless of entry point.

| State | Events and transitions |
| --- | --- |
| Reading | Seek/play without editing. Selecting a word establishes an anchor. A scan can open a review. |
| Selected | Extend or replace the selection. Correct a single word, delete the valid selection once, explicitly preview it, or clear. Successful deletion waits for words at the committed revision; rejection preserves the selection. |
| Awaiting words | Keep focus on the transcript panel. Reject repeated deletion and stale loads. Resolve the join only against the committed revision; unrelated changes reset to reading. |
| Cursor | Delete the next word, Backspace the previous word, move with arrows or extend a selection with Shift. Start/end boundaries are no-ops. |
| Correcting | Save a valid correction once or cancel. Media shortcuts cannot run while typing. |
| Reviewing | Include/exclude, adjust timing, audition, cancel or apply a valid draft. No edits while coverage or permissions are missing. |
| Playing example | Stop on completion, dismissal, target or choice change. Ignore stale playback events. |
| Changed or unavailable | Discard stale approvals. Show the reason and how to reload, resume, grant access or retry. Do not silently reapply the request. |

The transcript loading actor owns loading, failure and invalidation. Once words are available, the shared cut-review actor owns selection, timing adjustments, comparison playback, exit confirmation and application. Apply is accepted only while paused or finished with a valid draft and live revision, coverage and access. Failed application returns to paused for retry. Cancellation and invalidation stop the child player; late results cannot resume it. Direct manual deletion uses the same validation/application actor without mounting the review UI.

Text correction has its own loading → ready → applying → applied workflow. Direct MCP transitions from ready to applying; other callers wait for Apply. Empty results, cancellation, loading failures and invalidation produce no edit. Late loads or approvals cannot revive a finished correction.

## Acceptance and evaluation

1. With a synthetic screen recording and narration, remove “let me start again” across a video cut. Check the actual screen frame, audio samples, duration, notes, caption times and undo/redo. Preview and exported joins must agree at 30 and 60 fps.
2. Select a word in a trimmed, reused clip with extracted audio. Cut once, check links and source offsets on both sides and undo once. Repeat with unlinked sound, a still, music and an opening hold. Test timeline start, end, adjacent intervals, silence and overlapping voices.
3. Correct a technical name. Check duration and media are identical, the correction survives save/reopen and appears in cached SRT, VTT and text exports, and a second project with the same recording sees the original cache. Verify no disclosure to denied clients.
4. Compare UI, Agent and a real stdio MCP client on the same cut with “Um, summary, UH, ahh” and repeated phrases. Compare targets, candidate count, excluded reactions and final frames. Exercise denied access, revocation, stale revision, cancellation, empty result, explicit scope, busy editor and clip limits. Direct mode still waits for Apply.
5. With only a keyboard, select backwards and vertically through wrapped lines, select all across rendered pages, copy/cut, navigate line/document boundaries, delete consecutively, correct spelling, review and cancel, apply a subset and undo. Check focus, screen reader names and behavior, contrast, narrow and expanded panels and long words. Confirm the Agent and correction inputs retain their own select-all behavior. Test missing Whisper, partial coverage, retry, project switch and interrupted playback.
6. Before release, compare a short narrated demo, a multi-speaker session and an hour-long technical stream with the existing manual workflow. Measure time to first editable words, time to remove five mistakes, clipped adjacent syllables, false positives, repair time, memory and playback stalls. Require zero silent data loss, permission leaks or sync drift. Publish observed results and platform coverage; collect no footage or transcript telemetry.

### Verification snapshot · January 1, 2027

Electron development build on macOS arm64, rebased onto `origin/main` at `dbe8359`, including the packaged icon fix in [#210](https://github.com/nickytonline/clawcut/pull/210) and Project tabs in [#211](https://github.com/nickytonline/clawcut/pull/211):

- `npm run check` passed TypeScript, lint and formatting.
- `npm test` passed 45 Blood checks, 973 Vitest tests (2 skipped) and 67 Python tests.
- `npm run test:mcp` passed 47 tests; `npm run test:conversation` passed 140 tests plus the two targeted broker checks.
- A separate Electron profile with a disposable synthetic video and cached timed words passed mouse-drag passage deletion, repeated Delete/Backspace, focus retention, Undo, wrapped-line selection, transcript-only Command+A, sidebar resizing, light/dark focus, playhead layering, shared preview/cancellation, contextual All matches, passage-scoped filler review and the exact local Agent rename request. The integrated run also checked all four text-only tabs and keyboard navigation into Transcript. Its assertions passed, but the disposable window stalled during shutdown and required forced termination; clean window shutdown remains unverified in this harness. The test processes and Vite server were stopped.
- The 220-word integration fixture verifies select-all/copy and deletion beyond the mounted page, repeated select-all, end-boundary handling, document navigation and one-step Undo. UI/Agent/real-stdio MCP tests compare correction results and check review/direct mode, stale state and revoked access.

The window fixture uses silent synthetic media: it establishes interaction behavior, not speech-cut quality. Real-recording listening/export comparison, hour-long performance measurements, VoiceOver/NVDA sessions, Windows/Linux graphical checks and native Blood parity remain outstanding. Focus-ring contrast against both the panel and selected background is above 4.4:1 in both themes; this is a color calculation, not a full accessibility audit.

### Project sidebar polish · integrated

The visual/accessibility pass merged separately in [PR #211](https://github.com/nickytonline/clawcut/pull/211). This branch applies it to Transcript too:

- Assets, Global assets, Notes and Transcript are peer project views.
- Text-only tabs consistently use content-sized labels and tighter spacing. They stay in one row when it fits and wrap when the panel is narrow.
- A thin label-width underline marks the active view. Keyboard focus uses an inset outline with the app's shared focus color.
- The existing accessible tab primitive supplies tab/tabpanel relationships and standard keyboard navigation. Note drafts survive switching views. Asset-filter and transcript-scroll persistence remain follow-up checks.
- Light/dark themes, minimum width, resizing and keyboard use were checked in Electron on macOS arm64. Screen-reader announcements remain part of the accessibility evaluation.

## Open decisions for later iterations

- Should users be able to leave a music bed continuous or lift a selected voice without closing time on other tracks?
- Which languages and user-defined filler lists are useful? How should a local waveform assist with uncertain word boundaries?
- Can repeated takes be compared without a model? Which selection and paste semantics feel predictable for independent tracks?
- How should a project carry corrections across a new transcription engine with different word boundaries?
