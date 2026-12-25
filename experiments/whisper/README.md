# Local transcription experiment for [#43](https://github.com/nickytonline/clawcut/issues/43)

Keep the current production engine. Prioritize a persistent native worker for Electron on Windows, Linux and macOS. Require reliable word alignment before switching engines. Browser-only delivery is deferred. This experiment leaves the editor, cache and export defaults untouched.

## Observations on one M2 Max

Times are wall-clock milliseconds. The first two columns use the same 3.48 seconds of speech from the [live media test](../../desktop/transcript-media.test.mjs). The stress test places 24 copies with varying gaps into 120 seconds and runs that buffer three times in the same worker. Each copy says “deployment” once. The last column counts usable search hits after timing validation.

| Engine | First | Repeat | Median for 120 s | Hits |
| --- | ---: | ---: | ---: | ---: |
| Current CLI | 3,226 | 2,528 | 65,273 | 21–22/24 |
| OpenAI Whisper resident CPU | 2,864 | 492 | 21,286 | 17–21/24 |
| whisper.cpp CPU | 483 | 411 | 2,544 | 20/24 |
| whisper.cpp Metal | 241 | 87 | 1,143 | 20/24 |
| WASM CPU, four threads and SIMD | 10,558 | 8,983 | unmeasured | unmeasured |
| WASM with WebGPU | 1,671 | 312 | 2,984 | 20/24 |

These are observations from synthetic English speech, not general speed or accuracy estimates. Both Python stress runs overlapped for part of the test. The CLI starts a new process and converts PCM to a WAV per request. The resident Python control takes float PCM directly. The C++ builds use greedy decoding, auto language detection, four threads and the same converted multilingual base checkpoint. The native worker takes binary PCM over stdin. Browser timings include local fetch and copying, with startup measured inside the worker. Model downloads, initial media decode and Electron launch are excluded. First use of Metal can cost much more than the table suggests. A separate first run with shader compilation took about 9 seconds.

The native CPU uses Accelerate. The portable browser build has no native BLAS backend. Switching on WebGPU in the same Web Worker cut the repeat time to 312 ms. The log confirmed `using WebGPU backend`. Chromium reported 8 dropped frames of 119 in the short GPU run and 0 of 373 during the longer one. This was a looping 320×180 muted fixture in a hidden window without an idle playback control. Full editor playback at 4K still needs measurement. The existing scheduler should keep yielding to playback and scrubbing.

## Word timing and compatibility

- All four C++ builds (CPU, Metal, CPU WASM and WebGPU) produced identical raw text and times across six cases. The edited search for “deployment” landed at frame 124, one frame after the CLI. The harness uses Clawcut's [transcript view](../../desktop/transcript-view.mjs) and [caption writer](../../backend/captions.py). It checks repeated clips, mute, trim, move, SRT, VTT, TXT and the decision to fall back for missing coverage, music and simultaneous voices. The finished-mix recognizer itself still uses the CLI.
- The initial whisper.cpp run produced a 5 s word end for 3.48 s of audio. Keep the raw report, clamp ends to available samples and ignore empty segments and the literal `[BLANK_AUDIO]` marker before mapping windows. The CLI also hallucinated “You” on pure silence in one run and missed a boundary mention after a long silence. A nonempty transcript cannot establish speech presence.
- Tracing [the experimental timing code](https://github.com/ggml-org/whisper.cpp/blob/v1.9.2/src/whisper.cpp#L8640-L8674) showed the second sentence beginning at 5 s but interpolation starting at the preceding segment's 4 s end. “This” and “is” were assigned 4.00–4.37 and 4.37–4.55. Conversion to segment-relative samples clamped these starts to zero. Word wrapping then returned two 5.00–5.00 intervals. The [isolated trial](segment-start.patch) starts interpolation no earlier than the current segment and restored 5.00–5.29 and 5.29–5.43 on CPU, Metal and WASM. An additional CPU probe of DTW token alignment still produced tied timestamps.
- The trial failed to fix the longer case. Stock and trial Metal each recognized all 24 target words but four had zero duration. The median absolute difference in their raw starts from the standalone CLI start plus each known insertion offset was 1.27 s. This compares consistency, not human-labeled ground truth. Avoid inventing word times. Evaluate independent alignment or reprocess suspect ranges before enabling word-based edits.
- The scheduler interruption probe terminates a real CPU worker on a busy event and confirms a single write after resume. It uses an in-memory store. Joining a new engine to the editor would need model and engine version keys, checkpoint compatibility, bounded worker lifetime, cancellation during export, and the existing transcript access controls. Imported phrases remain separate. Test real multilingual speech, especially languages without spaces, and profile memory and playback before changing defaults.

## Electron worker

The `desktop` benchmark uses the [native worker machine](native.mjs). It launches an isolated executable for the host OS and architecture and waits for a matching backend name. It keeps the model loaded across windows. If a worker fails to start, crashes, times out or returns invalid output, it retries the outstanding window on the next backend. Cancellation ends the run. An explicit backend benchmark never falls back.

| Host | Probe order | Validation |
| --- | --- | --- |
| macOS | Metal, CPU | ARM64 CPU inference, GPU probe and recovery from a Metal worker crash |
| Windows | CUDA, Vulkan, CPU | x64 CPU cross-build using MinGW. Windows runtime and GPU tests pending |
| Linux | CUDA, Vulkan, CPU | Debian ARM64 CPU inference in Docker. Hardware GPU tests pending |

This order is a starting hypothesis. Benchmark CUDA and Vulkan on actual devices before choosing a default. CPU runs in its own binary without an accelerator runtime dependency. The desktop experiment does not load a browser or ask users to change Chromium flags.

### Build on a target machine

Use the local Node dependencies, CMake and a C++17 toolchain. Extract the whisper.cpp v1.9.2 release to `.clawcut/tmp/whisper.cpp-1.9.2`. Use a local multilingual `.clawcut/tmp/ggml-model.bin` and the synthetic `.clawcut/tmp/take.mp4` from the fixture setup below. The test harness also uses FFmpeg and Python. The executable receives mono 16 kHz float PCM. A Windows build uses binary stdin so control bytes in PCM survive intact.

```sh
# Build CPU everywhere. Add accelerator names only where the SDK is available.
mise exec -- node experiments/whisper/build-native.mjs
# macOS with Metal
mise exec -- node experiments/whisper/build-native.mjs metal
# Windows or Linux with the Vulkan SDK, glslc and SPIR-V headers
mise exec -- node experiments/whisper/build-native.mjs vulkan
# Windows or Linux with the CUDA toolkit and a compatible compiler
mise exec -- node experiments/whisper/build-native.mjs cuda

mise exec -- node experiments/whisper/compare.mjs desktop --stress
mise exec -- node experiments/whisper/interrupt.mjs
mise exec -- node_modules/.bin/vp test run experiments/whisper/native.test.mjs
```

Executables are under `.clawcut/tmp/desktop/<platform>-<arch>/<backend>/`. Compare devices explicitly by replacing `desktop` with a backend name. The original timings above used a host-optimized development build. The separate desktop builds avoid assuming the build machine's CPU instructions. The macOS setup, the helper packaging and the full editor still need validation on each supported desktop target.

## Reproduce the original comparison

Run at the repository root on macOS with the [existing test prerequisites](../../CONTRIBUTING.md), CMake, [local Whisper](../../docs/editing.md#captions-and-transcripts) and, only for the browser experiments, Emscripten 7.0.5. Set `WHISPER_PYTHON` to the interpreter with the OpenAI Whisper package. Use a fresh scratch folder for setup. All generated files stay under the ignored `.clawcut/tmp` folder except the temporary Electron profile and normal build outputs.

```sh
mise exec -- npm run build:desktop
CLAWCUT_WHISPER_POC=1 CLAWCUT_TEST_WHISPER=1 mise exec -- node_modules/.bin/vp test run desktop/transcript-media.test.mjs
d="$PWD/.clawcut/tmp"
src="$d/whisper.cpp-1.9.2"
curl -fLsS https://codeload.github.com/ggml-org/whisper.cpp/tar.gz/refs/tags/v1.9.2 -o "$d/source.tar.gz"
tar xzf "$d/source.tar.gz" -C "$d"
export WHISPER_PYTHON="$(head -1 "$(command -v whisper)" | cut -c3-)"
packages="$("$WHISPER_PYTHON" -c 'import whisper,pathlib; print(pathlib.Path(whisper.__file__).parents[1])')"
"$WHISPER_PYTHON" "$src/models/convert-pt-to-ggml.py" "${XDG_CACHE_HOME:-$HOME/.cache}/whisper/base.pt" "$packages" "$d"
mise exec -- node experiments/whisper/build-native.mjs metal
for mode in cli resident cpu metal; do
  mise exec -- node experiments/whisper/compare.mjs "$mode"
done
```

### Optional browser comparison

```sh
# Activate the SDK in this shell before using emcmake.
emcmake cmake -S experiments/whisper -B "$d/web" -DWHISPER_SOURCE="$src" -DCMAKE_BUILD_TYPE=Release
cmake --build "$d/web" -j 6
# Adapt the adapter callback to the SDK's pinned Dawn headers.
(cd "$src" && patch -p1 < "$OLDPWD/experiments/whisper/dawn.patch")
emcmake cmake -S experiments/whisper -B "$d/webgpu" -DWHISPER_SOURCE="$src" -DGGML_WEBGPU=ON -DCMAKE_BUILD_TYPE=Release
cmake --build "$d/webgpu" -j 6
for mode in browser webgpu; do
  mise exec -- node experiments/whisper/compare.mjs "$mode"
done
```

The WebGPU build needs the Emdawnwebgpu port, JSPI and a hardware adapter with `shader-f16`. The browser harness serves only the synthetic fixtures, model and worker code on ephemeral loopback with cross-origin isolation. Check the logged backend to confirm GPU selection. Add `--stress` for the longer run, `--replay` to inspect saved JSON or `--strict` to fail on observed quality gaps. The ordinary command reports those gaps and fails on integration errors.

To repeat the segment-start experiment, copy the unpacked source to `.clawcut/tmp/trial-src` and apply `segment-start.patch` with `patch -p1` there. Run `build-native.mjs --trial metal` on macOS or build the browser worker from that copy into `trial-web`, then add `--trial` to the CPU, Metal or browser command. Never apply either patch to Clawcut itself.

## Choosing a backend

For desktop, try the native GPU backend on supported hardware and retry on native CPU after a recoverable initialization failure. Show the active backend in diagnostics. On this Mac the GPU path needs no WebGPU setting. A production worker should survive device loss by relaunching from the last completed window.

For a browser build, probe the adapter and required features, then confirm model initialization and a usable result. This harness deliberately fails a requested GPU measurement if Chromium returns a fallback adapter, lacks shader-f16 or the engine does not confirm the WebGPU backend. Chromium availability depends on platform, driver and graphics settings. Machine age is insufficient. Electron exposes [GPU diagnostics](https://www.electronjs.org/docs/latest/api/app#appgetgpufeaturestatus) after the GPU info update event. Offer guidance only for a diagnosed, user-actionable setting.

The disposable test page opts into cross-origin isolation for threaded WASM. The editor's [current page policy](../../index.html) and loading path would need separate review before hosting this worker. No production security settings were changed.
