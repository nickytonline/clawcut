---
name: extract-audio
description: Extract audio from the selected video, a list of timeline clip IDs, or all video clips. Use /extract-audio all for the whole timeline.
disable-model-invocation: true
---

When explicitly requested, read the current editor state. Resolve the requested video clip IDs from the current selection or named clips. Ask if the target is unclear. Call `extract_audio` once with `clipIds` and the current revision. Omit `stream` for the normal soundtrack or pass the requested zero-based audio stream index. Review skipped clips. The editor adds reusable WAV assets, mutes embedded sound and links each audio clip below its video. Wait for review before claiming completion.
