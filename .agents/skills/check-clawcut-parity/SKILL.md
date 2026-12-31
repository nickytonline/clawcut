---
name: check-clawcut-parity
description: Reproduce and verify Clawcut Blood editor regressions against Electron, especially incorrect clicks, focus, timeline gestures, playback, scrubbing and Agent UI. Use for Clawcut source development and review.
---

# Check Clawcut editor parity

## Establish the same starting point

1. Identify the exact app, Git revision and running build. Use Electron on the requested reference revision, usually current main during the port. Record its SHA. Check which checkout the Blood watcher actually uses. An older running build can survive a failed reload.
2. Use separate disposable copies of the same version 1 project, isolated settings and Global assets. Prefer synthetic clips with visible frame numbers, distinct cuts and an audio marker. Keep private recordings, session files and captures out of Git and external services.
3. Replay the reported steps in each editor before editing. For a GIF, recover the sequence of clicks, holds, movement, release and focus changes. Record what changed and what should have stayed put. A still image alone cannot show which action fired.

## Test the path that failed

For input bugs, reproduce through a rendered Blood scene. Locate the control with `scene.rect_of`, send pointer or keyboard input, and step the scene again after a focus or layout change. Calling `act` directly can miss overlapping hit targets and global shortcuts. Keep the smallest test that fails before the fix and passes after it. Use the relevant examples below.

| Symptom | Compare in both editors | Blood examples under `blood/studio/src/` |
| --- | --- | --- |
| Wrong item opens or text will not select | Click through the real menu. Double-click a word, copy or delete, then cancel. Check the project, target and unrelated text. | `field_selection_test.blood` |
| Picker or dialog jumps | Check the anchor and bounds, selection, Escape, outside click, keyboard focus return and a late catalog result. Preserve unsent text and provider consent. Exercise affected panel docks, sizes and themes. | `model_picker_test.blood`, `setup_test.blood` |
| Clip appears selected but drags incorrectly | Hit the body and each handle separately. Compare selection, linked audio, insert position, cancel and a single undo. Check narrow clips and zoom. | `clip_move_test.blood`, `clip_trim_test.blood` |
| Playhead and viewer disagree | Test playback, paused scrubbing, scrubbing during playback and release separately. Include both directions, cuts, holds, mute and an edit that invalidates the cache. | `scrub_frames_test.blood`, `scrub_audio_test.blood` |

For timing bugs, measure cold and warm runs separately on the same hardware. Compare the displayed clip and frame to the playhead, counting stale images and placeholders separately. Report seek latency, the longest stall and playback gaps. Distinguish a requested frame, a submitted image and a frame observed on screen. Dummy audio checks sample production only.

## Verify the handoff

Run the applicable [repository checks](../../../AGENTS.md#verify-the-change). Rebuild the native window and repeat the gesture with the same fixture. State which checks used a scene, a running editor or physical hardware. Record any remaining difference, including untested platforms. If updating a trial was requested, verify its branch, commit and live reload or restart separately. A green PR alone cannot establish what the person is testing.
