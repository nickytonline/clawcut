# Animate a still image

This walkthrough uses the Electron Agent panel. In the [Blood preview](desktop.md#ask-openclaw-from-the-native-panel), select a still or attach one and choose **Prompts → Animate image**. Use **Play preview**, **Keep editing** and **Add to Media** to review, revise and import. Blood runs camera and pixel effects in the offline sandbox. The skill drafting and Metal camera instructions below apply to Electron.

Select a still image on the timeline. Open **Agent → Prompts → Animate image** with an empty draft, or write a request such as “Animate this image with a slow zoom in and pan left over five seconds.” For a different effect, try “Animate this image with a ripple spreading from the center and a short chime.” For an unusual request, start with `Render:` and describe the result. For example, “Render: turn the shadows into a moving star field, then fade in a chime.”

For a talking stinger, select a still with one clear, front-facing subject. Try “Make the stinger talk with my mouth moving to say hello. Keep me in the same position, no zooming.” If asked for words, reply “Say Hello.” For a revision, try “Use a lower voice” or “Make it slower.” A voice choice like “At the start and just make up a voice” can continue the last speech request. Placement remains a separate timeline action after approval.

The speech helper uses a stock English voice, with low, neutral and high pitch options. Supply the words yourself, up to 180 characters within the ten-second limit. It detects mouth corners and moves a small region in time with speech sounds. Expect a stylized effect. It cannot clone a voice, use recorded dialogue or guarantee a convincing result on every face. Choose a clearer still if detection fails. The model receives text only. The agent can use speech by itself, supply its own mouth poses, or combine the two with other effects.

Sending an animation command authorizes one sandbox render. The provider writes a short Python program from the timeline text shown in the composer. The model cannot see the image or hear the result. Describe important positions in your request. For example, specify the location of a dog's jaw as a fraction of the frame. A script can synthesize sound from samples. There is no generative video model.

Play the result in **Animation preview**. Check framing, timing and sound. With the source clip still selected and an empty draft, **Revise prompt** lets you edit the original request and send it again. Each render starts from the original. A revised request replaces the pending preview.

**Add to assets** imports the reviewed MP4 under a fresh ID. Drag that asset to the timeline when you want to use it. The original still and its clips stay intact. Undo removes the new library entry and retains its file for redo. Dismiss discards the pending preview. Changes to the underlying project require a fresh proposal.

## Reuse the workflow as a project skill

After adding the result to Media, ask in the same chat, “Turn that into a reusable stinger skill.” The selected provider drafts Markdown using the recent conversation, the render request and settings. The draft appears in chat. Review it for project-specific words, names and details. No skill is installed until you choose **Save and approve skill**.

Use the displayed command with another selected image and an explicit new request, for example `/stinger Render: make this image say Welcome.` The command name comes from the draft. The agent writes a new program each time, so review each result. The project stores the instructions in `skills/<name>/SKILL.md`. The skill is manual, cannot overwrite another skill and can be removed in Agent settings. Its instructions alone cannot start a render.

## What the agent can combine

The broker supplies one normalized image and accepts one short video for review. It has no operation for a particular subject or effect. The provider receives an inventory of the sandbox and chooses the steps. A script can use Pillow, NumPy, OpenCV, the installed command-line tools, and these Python helpers.

- `synthesize(text, voice="neutral", speed=165)` returns a 48 kHz audio vector and two values per frame for mouth opening and rounding.
- `mouth_motion(image, poses)` detects the mouth once and returns a function that draws successive frames. Poses can come from speech or the program itself.

Every render uses the same contract. The program supplies camera coordinates or complete frames, plus audio samples when requested. Timing, words and visual quality depend on the generated program. Listen and watch before importing.

## Setup and verification

Run `./setup --no-launch` for the host tools, then follow the [OpenShell setup](../README.md#openshell-setup). Run `npm run setup:openclaw` after changing either image. It builds the agent image and a separate Debian media image with Python, Pillow, NumPy, OpenCV, ImageMagick, FFmpeg, FFprobe, DejaVu fonts, [eSpeak NG](https://github.com/espeak-ng/espeak-ng) and the [YuNet face detector](https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet). The media image is now `clawcut-media:7`. Rebuild it and restart the editor after upgrading. Projects share the installed images. Each render gets a new sandbox.

On macOS, setup tries to compile the trusted Core Image helper with Swift. Camera moves use Metal when available and Pillow otherwise. Custom pixel effects run in the Linux sandbox. Host FFmpeg tests a hardware-only H.264 encode and retries failed hardware jobs with libx264. This applies to animations, timeline previews and exports. Set `CLAWCUT_VIDEO_ENCODER=software` in the launching environment to force CPU encoding. The animation preview identifies the renderer and encoder actually used.

### Render limits

The defaults are **64 MiB per temporary file** and **2 GiB of memory**. When a render hits the file limit, choose the suggested increase to save that limit for this project on this device and retry once. Each further increase needs your approval. For other sizes or memory errors, choose **Custom limits** or **Adjust render limits**. You can also open **Project Settings → Render limits** at any time.

- For a known size, Clawcut suggests the smallest larger preset that the write fills to at most 80%. A 100 MiB write fits 128 MiB. Both 127 MiB and 129 MiB get 256 MiB.
- For a stream of unknown length, Clawcut goes up two presets, for example from 64 to 256 MiB or 128 to 512 MiB. If only one larger preset is available, Clawcut offers that one.
- Suggestions respect render memory and Docker storage. When no preset qualifies, there is no one-click increase.

The sandbox can detect a requested length on an explicit file resize or a large initial binary write through the script’s default `open`. It reports only the matching preset. Later chunks, external encoders and other writers can hit the limit before the final size is known. A source file’s size, download length or decoded MCP upload size cannot predict the size of a temporary render file. Imports, exports and your media library keep their own limits.

1. Pick a preset such as **128 MiB** or **512 MiB**, or type a whole number from **1 to 2048 MiB**. Each file must fit within the selected memory limit.
2. Choose **Render memory** from **256 MiB to 8 GiB**. Leave room for the editor, playback and other apps. Higher limits can slow them down.
3. Choose **Save limits** or press Enter in the custom size field. Closing with unsaved changes asks before discarding them. Clawcut remembers the saved values for this project folder on this device. A copy opened in another folder starts with the defaults. **Restore defaults** removes both overrides.
4. Close settings. In the Agent, resend the restored prompt to generate a new render. For an MCP proposal, choose **Retry preview** to run the same code again. You can retry after correcting a lower system limit even when project settings cannot help.

<img src="images/project-render-limits.webp" width="530" alt="Project render limits with six temporary file presets, a custom 384 MiB limit and 4 GiB of render memory.">

Each scene, still animation or custom clip edit runs in its own offline OpenShell sandbox. The local Docker engine must support Linux cgroup v2 controls. Clawcut looks for the Docker CLI on PATH and in standard installation directories. Configure it to use the same local engine as OpenShell. If a limit cannot be verified, Clawcut stops before sending pixels or the generated program.

| Resource | Limit per sandbox |
| --- | --- |
| CPU | Two cores shared across all processes. The kernel throttles extra work. Python also limits CPU time to 90 seconds per process. |
| Memory | Includes scratch files, with swap disabled. Clawcut checks requests above 2 GiB against Docker’s total memory before creating a sandbox. Set `CLAWCUT_RENDER_MEMORY_MIB` to an integer from 256 through 2048 to impose a stricter launch ceiling. |
| Processes | Up to 64 tasks including child processes and threads. A lower gateway limit stays in effect. |
| Temporary storage | `/sandbox` and `/tmp` share Docker’s `/dev/shm` tmpfs. The mount must provide at least 64 MiB, Docker’s usual default. Space in use is limited by the smaller of the mount capacity and the remaining memory budget. The per-file limit also respects the mount size and any lower system file limit. |
| Time | 120 seconds for script execution and 180 seconds overall including sandbox creation and transfer. Set `CLAWCUT_RENDER_TIMEOUT_SECONDS` to an integer from 5 through 120 to shorten the script deadline. |

A larger preset cannot expand Docker’s shared memory. For example, a 512 MiB setting on a 64 MiB mount still allows at most 64 MiB per file. Clawcut shows a warning in **Render limits** if the last sandbox in this session enforced a lower limit than your selection. Open **View → Project Logs** to see the limits applied to each render. Set any environment variables before launching Clawcut.

If the Agent reports a memory, process, storage or timeout error, try fewer simultaneous effects or a shorter scene. Filling a large tmpfs can trigger the memory limit first. A failed render leaves the cut unchanged.

Generate one frame at a time and avoid saving sequences of raw frames. To work across Docker installations, plan for less than 64 MiB of temporary files in total. Clawcut discards the render if the kernel kills a process for running out of memory or refuses a new process at the task limit, even if the script catches the error. It also withholds the result if it cannot confirm cleanup. Check **View → Project Logs** for the sandbox name in that case.

<img src="images/render-limit.webp" width="360" alt="The Agent shows a 64 MiB per-file limit with a one-click retry and a Custom limits button above the restored prompt.">

### How much disk space does a render need?

Sandbox limits apply to each render independently of free space in the project folder. Your existing project media does not count against them. For a video edit, Clawcut can also stage up to 1 GiB of compressed input in a read-only sandbox file. It removes the temporary host copy of that compressed file before writing output frames. This transfer cap stays fixed when you change the render limits.

Clawcut writes raw frames to your computer’s **system temporary directory**, which may be on a different drive from the project. A ten-second clip edit at 720p and 30 fps can hold two sets of 300 RGB frames there at once. That takes about **1.66 GB** (`2 × 300 × 1280 × 720 × 3` bytes) before audio, encoding and other temporary files. Leave extra space on that drive. Clawcut does not reserve or check that space in advance.

### Tests and evals

- `npm test` runs deterministic checks for request routing, reply validation, history, approval and undo. These checks use no live model.
- `npm run test:animation` uses the local gateway and real disposable sandboxes. It renders synthetic fixtures and decodes the MP4s to check camera and pixel effects, speech, mouth movement, stable framing, source preservation and rejection of missing faces or excessive speech duration. It also exercises memory, process, aggregate scratch, FFmpeg file size and time limits, verifies the CPU quota and project overrides, and checks for leftover containers and partial files. It needs no provider or API key.
- `npm run eval:animation` asks local Ollama to respond to synthetic prompts through the editor's model request and validation code. It checks a greeting, a voice follow-up, a missing line, an informational question and a camera request. It never runs returned Python or renders media. The default is `qwen3:8b`. Use `CLAWCUT_EVAL_MODEL=qwen3:14b npm run eval:animation` to compare another installed model. Expect some variation between runs.

## Data and execution boundaries

1. Electron verifies the current context and resolves the still locally. A direct animation command is required. A model response, previous turn, note or skill alone cannot start a render. The usual provider choice applies. Only the approved prompt and fixed instructions go to the model.
2. The host decodes one local still, applies orientation and fits it to an RGB canvas. It accepts single JPEG, PNG and WebP images up to 16 MiB and 16 megapixels. The canvas is 1280 × 720 or 720 × 1280 at 30 fps for 1–300 frames.
3. The broker starts a separate OpenShell sandbox with no project mount, provider credentials or project network grants. It verifies the effective sandbox policy and a denied file read before sending pixels or code. A global policy override or failed probe stops the job. The script receives normalized pixels and numeric canvas settings. It has no access to the project agent's workspace. Temporary files and caches default to `/sandbox/work`.
4. OpenShell sets CPU and memory limits. The broker uses the sandbox ID and workload labels to set the Docker PID and swap limits, then checks the effective kernel controls and scratch mounts inside OpenShell. The broker compresses source frames in private host scratch space and copies up to 1 GiB into the verified workload as `/clip.z` outside tmpfs. The renderer has read-only access to that input. Before accepting even a complete stream, the broker independently checks the same workload for kernel memory kills and process-limit events. The broker requests deletion on every exit, retries cleanup and checks that both containers disappear. If the broker exits unexpectedly, the sandbox’s main process expires after 185 seconds.
5. The host accepts a fixed byte count of RGB frames or camera coordinates and optional mono 48 kHz PCM. It validates camera ranges, constructs its own encoder arguments and decodes the finished MP4. No guest command, path or container format controls a host tool. Only fixed failure codes select local messages. Raw guest errors are discarded and the broker never forwards render data back to a provider. The original provider response can include code in private project log details.
6. The trusted host worker removes its private temporary directory at the end of the job. Clawcut keeps pending MP4s in memory, up to 32 MiB per scene and 96 MiB per composition. Approval consumes the pending result once. No generated script is saved as an executable project tool.

Generated code and output are untrusted. Keep the local gateway, Docker engine and both images under your control. Resource limits reduce the impact of runaway work. They do not guarantee availability, visual quality or safe audio levels. Preview at a comfortable volume.
