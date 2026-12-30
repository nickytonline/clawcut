---
name: assemble-video
description: Assemble an editable Clawcut timeline from recordings, rendered shots, stills, title cards and audio in one undoable edit.
---

Always construct the timeline with Clawcut tools. Never generate or run a custom assembly script, edit project.json, copy files into project media or flatten the cut into a single render. Creative tools can produce individual assets. Keep their sources intact.

1. Inspect the current cut. For a new video over local MCP, confirm the format with get_editor_state and prepareVideo before generating assets. Stop on cancellation. Use timeline fps for all frame counts, even when the export rate differs.
2. Use list_media in the built-in Agent or get_editor_state over local MCP. Match assets by listed ID. Resolve ambiguous matches before proceeding. For missing media use an available import tool. Over local MCP use request_action with action import for files above the upload limit. Wait for the import and refresh the list.
3. Use propose_sequence for assembly. Send 1–24 shots in order. Each shot needs frames and either an assetId or card text. Use offset for the source start of a video. Add an optional beat label at a shot boundary. Use voiceId and musicId for separate audio covering the sequence. Mute embedded audio when a finished mix replaces it. Respect the tool's limits. Report a blocked step instead of scripting around it.
4. Over local MCP read get_editor_state before every write and use its revision. The sequence appends to the existing picture. Wait for review and verify the resulting order, duration, markers and audio before continuing. Never retry an append blindly. Use propose_edits for targeted changes to an existing cut.
