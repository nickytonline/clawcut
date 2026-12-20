# Animate a still image

Select a still image on the timeline. Open **Agent → Prompts → Animate image** with an empty draft, or write a request such as “Animate this image with a slow zoom in and pan left over five seconds.” For a different effect, try “Animate this image with a ripple spreading from the center and a short chime.” You can also start a direct request with `Animate:`.

Sending the request authorizes one sandbox render. The provider writes a short Python program from the timeline text shown in the composer. The model cannot see the image or hear the result. Describe important positions in your request. For example, specify the location of a dog's jaw as a fraction of the frame. A script can synthesize sound from samples. There is no sound library or generative video model.

Play the result in **Animation preview**. Check framing, timing and sound. With the source clip still selected and an empty draft, **Revise prompt** lets you edit the original request and send it again. Each render starts from the original. A revised request replaces the pending preview.

**Add to assets** imports the reviewed MP4 under a fresh ID. Drag that asset to the timeline when you want to use it. The original still and its clips stay intact. Undo removes the new library entry and retains its file for redo. Dismiss discards the pending preview. Changes to the underlying project require a fresh proposal.

## Setup and verification

Run `./setup --no-launch` for the host tools, then follow the [OpenShell setup](../README.md#openshell-setup). Run `npm run setup:openclaw` after changing either image. It builds the agent image and a separate Debian media image with Python, Pillow, NumPy, OpenCV, ImageMagick, FFmpeg, FFprobe and DejaVu fonts. Projects share the installed images. Each render gets a new sandbox.

On macOS, setup tries to compile the trusted Core Image helper with Swift. Camera moves use Metal when available and Pillow otherwise. Custom pixel effects run in the Linux sandbox. Host FFmpeg tests a hardware-only H.264 encode and retries failed hardware jobs with libx264. This applies to animations, timeline previews and exports. Set `CLAWCUT_VIDEO_ENCODER=software` in the launching environment to force CPU encoding. The animation preview identifies the renderer and encoder actually used.

Run `npm run test:animation` with the local gateway and images ready. It creates a synthetic image, runs camera and pixel scripts in real disposable sandboxes and decodes both videos to check frame count and motion. It needs no provider or API key.

## Data and execution boundaries

1. Electron verifies the current context and resolves the still locally. A direct animation command is required. A model response, previous turn, note or skill alone cannot start a render. The usual provider choice applies. Only the approved prompt and fixed instructions go to the model.
2. The host decodes one local still, applies orientation and fits it to an RGB canvas. It accepts single JPEG, PNG and WebP images up to 16 MiB and 16 megapixels. The canvas is 1280 × 720 or 720 × 1280 at 30 fps for 1–300 frames.
3. The broker starts a separate OpenShell sandbox with no project mount, provider credentials or project network grants. It verifies the effective sandbox policy and a denied file read before sending pixels or code. A global policy override or failed probe stops the job. The script receives normalized pixels and numeric canvas settings. It has no access to the project agent's workspace. Temporary files and caches default to `/sandbox/work`.
4. The sandbox requests two CPUs and 2 GiB of RAM. Python applies process, CPU, open-file and per-file limits. The render command has a 120-second timeout. The broker requests deletion on every exit and the sandbox's main process expires after 210 seconds. The 64 MiB individual file limit does not cap aggregate sandbox disk usage.
5. The host accepts a fixed byte count of RGB frames or camera coordinates and optional mono 48 kHz PCM. It validates camera ranges, constructs its own encoder arguments and decodes the finished MP4. No guest command, path or container format controls a host tool. Guest errors are discarded and the broker never forwards render data back to a provider. The original provider response can include code in private project log details.
6. The trusted host worker uses a private temporary directory for the source copy and raw data, removed at the end of the job. Allow about 1.2 GB of free scratch space for a ten-second render. Pending MP4s up to 32 MiB stay in memory. Approval consumes the pending result once. No generated script is saved as an executable project tool.

Generated code and output are untrusted. Keep the local gateway, Docker engine and both images under your control. Resource limits reduce the impact of runaway work. They do not guarantee availability, visual quality or safe audio levels. Preview at a comfortable volume.
