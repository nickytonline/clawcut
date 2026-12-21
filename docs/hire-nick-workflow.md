# What the Hire Nick reel taught us

This 28-second cut uses seven four-second scenes at 30 fps. A question about teaching access control leads to a pixel dog opening a gate. The second half connects that example to open source, speaking and a closing invitation. The source material came from [Nick’s projects](https://www.nickyt.co/projects/), [bio](https://www.nickyt.co/about/), [talks](https://www.nickyt.co/) and local copies of his site assets.

## What worked in Clawcut

- The [local stdio client](editor-mcp.md) read the current revision, supplied each filename and its bytes, and checked the returned ID and name against Media. No native media picker was needed. All eight project copies matched the originals byte for byte.
- One undoable placement batch put the seven videos on the video track and the 28-second score on Music. Undoing placement leaves the sources in Media. The editor prepared thumbnails, waveforms and a playable preview.
- After dispatching Save, the client checked that the same revision reported `unsaved: false`. The saved cut and the standalone export used equivalent render plans.

## What still needed outside work

The client rendered the typography, staged photos, game illustration and branching diagram locally. It synthesized a 120 BPM score and timed sounds. The scenes can be trimmed, rearranged and muted in Clawcut. Their text, percussion and effects are baked into each MP4. The melodic backing is a separate WAV. The standalone file needed an extra pass to fill in missing BT.709 color tags.

## What to try next

| Priority | Observed friction | Small editor operation to test |
| --- | --- | --- |
| 1 | Creating a project requires choosing a folder even when the person has specified the destination. A development restart also reopened the demo. | Allow an explicit destination on local `create_project`. Use the folder basename as the title, reject occupied destinations, retain Save, Discard and Cancel, and keep the current project on failure. Keep the picker when the path is omitted. Treat reopening an existing project as a separate action. |
| 2 | The score alone used 8,064,102 bytes of the 8 MiB limit. Each import took another state read. | Test a bounded, cancellable batch with per-file progress, a single review and a list of imported IDs and names. Stream larger files in chunks and clean up incomplete transfers. |
| 3 | Changing the closing invitation requires rendering the scene again. | Try one editable title layout with a local image, two lines of text, accent colors and a frame-based reveal. Let preview and export use the same parameters. |
| 4 | Moving the gate earlier would separate it from the chime at frame 300. | Let the editor snap a sound cue to a beat marker, audition it and adjust its level independently. At 120 BPM each beat spans 15 frames. |
| 5 | The client had to inspect the preview and export outside MCP. | Report preview readiness, export completion and existing render checks for the current revision. Include missing color tags, frame count and integrated loudness. |

These are follow-up ideas. A useful first editing test would be changing the closing text and retiming the gate sound without re-rendering either source scene.

## First repair in the editor

The first imported MP4 already contains a clipped word on frames 0, 1 and 2. The original draw routine moved the name upward behind a fixed mask. Frame 3 is the first complete “NICK”. The editor was showing the whole frame at Fit. A timeline description alone could tell the agent the layout, but it could not reveal which pixels were missing.

A local test held frame 3 across the preceding three frames. Comparing all 120 decoded frames before encoding showed only frames 0–2 changed. This holds the whole picture for 100 ms, including the subtle motion on the right. The clip should remain four seconds long, all sound should keep its original timing and the next scene should still start at frame 120.

Clawcut now supports this through the [opening hold](editor-mcp.md#repair-the-opening-of-a-video-clip). The Agent and a single MCP edit in Review can show a local side-by-side comparison, step both sides in sync and apply a video-only hold. The person judges the first clean frame.

### Where to take the workflow next

1. Resolve the clip and playhead from the live revision. Compare a short range of source frames with the same range in the rendered cut. Show the strip in the editor. Keep pixels on the device. If no local analysis is available, let the person point to the first good frame. The agent should say what it actually checked.
2. If Fit or Fill caused the clipping, offer a layout preview. If the pixels are absent from the source, check for an editable title or linked source. For a flat video with a nearby clean frame, offer a short hold. If the motion matters or no clean frame exists, offer to replace the take while keeping its timing.
3. Show exactly what will change and loop the boundary at reduced speed. Allow frame stepping, compare, apply and undo. Keep the original asset untouched. Expose the same validated edit through the broker for both clients.
4. For future motion titles, store the text, font, box, reveal timing, photo reference and template version with the project. Render locally from those fields. A change to the name’s start time should leave the other elements moving.

The first useful test is a request in ordinary language with the intro selected. The editor should propose a concrete repair or show the frames it needs help choosing. A statement that the clip is already set to Fit does not resolve the request.
