---
name: clean-opening
description: Replace the first three pictures of a video with its fourth frame to hide a short opening glitch. Keep the sound and duration.
compatibility: Requires a selected Clawcut video clip of at least four frames.
disable-model-invocation: true
metadata:
  clawcut-recipe: '{"version":1,"steps":[{"op":"holdOpening","frames":3}]}'
---

Use this only when the person requests the opening repair. Read the current editor state and check that a video clip is selected. Call `propose_skill` with that clip ID, the current revision, this skill's URI and the digest of its SKILL.md resource. Ask the person to compare the opening. The entire picture freezes briefly. Only the person can judge whether the fourth frame is clean.
