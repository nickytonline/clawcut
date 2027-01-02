# Clawcut desktop builds

| To work on… | Start here | What runs |
| --- | --- | --- |
| The Blood port | [Build the preview](#blood-editor-preview) | `studio.main` runs the window and serves external MCP clients in stdio mode. |
| Apple Silicon development build | [Build and verify the Blood DMG](#apple-silicon-development-dmg) | Install `Clawcut Blood.app` alongside the Electron reference. |
| The packaged reference | [Desktop setup](../README.md#desktop-setup) and [packaging](#build-and-launch) | Electron runs the React renderer. Its MCP adapter uses Blood on macOS and Linux, Go on Windows. |

## Blood editor preview

Both editors use the [Blood workspace](../blood). The native window and media worker link the editing engine directly. In Electron, the React renderer loads WebAssembly and the Python media worker loads a native library. See the [port handoff](blood-handoff.md) for prior work and platform limitations.

### Toolchain

Install [mise](https://mise.jdx.dev/), FFmpeg and the matching [Blood 0.0.30 compiler and standard library](https://github.com/anomalyco/blood/releases/tag/v0.0.30). If you already use Blood, run `blood toolchain install 0.0.30` from the repository root. Run `blood --version` inside `blood/` to verify the workspace selected 0.0.30. The [CI installer](../.github/actions/blood/action.yml) records release checksums and tool paths.

On Apple Silicon, use Apple Clang 17 or newer, or upstream Clang 18 or newer. Linux arm64 requires Clang 18 or newer. Set `BLOOD_CC` to a compatible compiler if needed.

The shared model build needs Clang with a `wasm32` target and `wasm-ld`. It checks PATH and the Rust toolchain for the linker. On macOS with Homebrew, use these settings if the system Clang or linker lacks WebAssembly support.

```sh
brew install llvm lld
export BLOOD_CC="$(brew --prefix llvm)/bin/clang"
export BLOOD_WASM_LD="$(brew --prefix lld)/bin/wasm-ld"
```

For a **fresh checkout of `feat/blood-integration`**, review [mise.toml](../mise.toml) before trusting it. Run these steps from the repository root for Blood development or headless checks. They install the pinned runtimes, locked packages and [Python dependencies](../requirements.txt) without downloading the Electron binary or installing the commit hook. Skip this block if the checkout already has its dependencies. `npm ci` replaces `node_modules`.

```sh
mise trust
mise install
cd blood
blood pkg fetch
cd ..
mise exec -- npm ci --ignore-scripts
mise exec -- python -m venv .venv
mise exec -- node desktop/python.mjs -m pip install -r requirements.txt
```

### Choose a trial build

**Desktop builds** produces independent Electron and Blood downloads from the same commit. Electron remains the default package. Choose **Clawcut-Blood-arm64** for the [Apple Silicon DMG](#apple-silicon-development-dmg). On x64 Windows and Ubuntu, choose **Clawcut-Blood-win32-x64** or **Clawcut-Blood-linux-x64**. These portable builds use the system media tools. Install FFmpeg with `ffmpeg`, `ffprobe` and `ffplay` on PATH. Windows uses .NET Framework, Direct3D 12 and DirectWrite. Ubuntu 24.04 needs GTK 3, json-c, a Vulkan driver and wgpu-native v29.0.1.1 in the system library path. See the pinned [Linux renderer setup](../.github/workflows/desktop.yml) for the exact archive and checksum.

Extract the downloaded artifact. Check the inner archive against its adjacent SHA-256 file with `sha256sum -c` on Linux or compare `Get-FileHash` on Windows. Run `tar -xzf` with the archive filename. Keep the whole extracted directory together. Start `app/out/clawcut-native` on Linux or `app\out\clawcut-native.exe` on Windows. The [archive check](../tests/archive-blood.mjs) stages only the native runtime and notices. CI runs the stdio contract against a freshly extracted copy and exercises the Linux window under Xvfb. These are development builds. Test the real desktop, GPU, audio, input and accessibility on the intended machine.

For source comparisons, use [desktop setup](../README.md#desktop-setup) once. `mise run dev:electron` uses `out/electron-dev` for Electron settings. `mise run dev:blood` uses the [native development watcher](#reload-the-blood-editor-on-save). Each editor autosaves. Close one before opening its working folder in the other, or use separate copies. On the same sample and display, compare typography, keyboard focus, selection, dragging and playback. Record whether a smaller Blood control reproduces a discrepancy.

### Apple Silicon development DMG

On an Apple Silicon Mac, use the [toolchain](#toolchain) above, Xcode Command Line Tools and Homebrew’s `ffmpeg` formula (including `ffplay`). You can skip the Python environment and Pillow installation for this build. A [Blood build tool](../blood/artwork/src/main.blood) prepares the editor controls. The app and Dock use the same [icons](../desktop/icons/) as Electron. Node generates the HTML entity table from the locked `character-entities` package. The development app uses the build host’s macOS version as its minimum.

```sh
mise exec -- npm run build:blood-dmg
```

This writes `release/Clawcut-Blood-arm64.dmg` and, after verification, `release/Clawcut-Blood-arm64.dmg.sha256`. Check a downloaded pair with `shasum -a 256 -c Clawcut-Blood-arm64.dmg.sha256` in the download folder. Open the DMG, drag **Clawcut Blood** to **Applications**, then eject the disk. The app has its own identifier, `com.clawcut.blood`. It is ad hoc signed for development. Developer ID signing and notarization remain release work. `npm run build` still packages Electron.

Open **Clawcut Blood** to resume the last project or choose a project folder. For a disposable [Flight analytics sample](#run-a-disposable-sample), run this after creating `$sample` and `$demo` below:

```sh
open -n -a "/Applications/Clawcut Blood.app" --env "CLAWCUT_STUDIO_HOME=$sample/settings" \
  --args "$demo" --global-assets "$sample/library" --connect
```

Omit `--connect` to leave MCP off. With it enabled, follow [Verify the native client](#verify-the-native-client) in the installed window. Keep its session command private.

The [launcher](../desktop/blood-macos/launcher.m) starts the bundled `Clawcut` executable. The [packager](../desktop/package-blood.mjs) includes the Blood binaries, an AppKit helper, FFmpeg, FFprobe and FFplay. The app runs offline without Python, Node or Electron for editing, preview, export, built-in skills and cached transcript access. Media licenses and source locations are in `Contents/Resources/Licenses/media/`. Settings and cache data live outside the bundle.

The [Blood skill loader](../blood/studio/src/project_skills.blood) reads plain Markdown and the scalar YAML headers and visual recipes written by Clawcut. It skips unsupported YAML features. Use [Agent Settings → Skills](../FEATURES.md#try-the-blood-editor) to install up to 64 KiB of Markdown per skill, review changes and manage automatic use and sharing. Folder imports keep supporting files in the project. Only the instructions and settings go to the isolated workspace. The broker checks the directory identity, file content and sharing grant again on each MCP list, read or replay. Removing an override restores the built-in skill.

Blood handles Agent and MCP domain approvals and web tools without a host Node installation. Fetching requires [OpenShell](openclaw.md#openshell-setup), Docker and the Clawcut agent image. Set `CLAWCUT_OPENSHELL` to the absolute CLI path if the launcher cannot find it. Each request starts a disposable sandbox. The fixed GET program uses Node **inside that image**. The project and its media stay on the host.

Blood also handles offline MCP previews without host Node or Python. [OpenShell setup](openclaw.md#openshell-setup) builds the media image that runs the proposed program. The editor invokes `docker` on the same local engine as the OpenShell gateway. On macOS, OrbStack can supply that command. Check `docker context show` if the renderer cannot find the workload. Clawcut stops the render if it cannot verify the sandbox or its limits.

The optional built-in Agent also works without host Node. Install [OpenShell and the agent image](openclaw.md#openshell-setup) and a local Ollama model separately. With the disposable sample below, run `"/Applications/Clawcut Blood.app/Contents/MacOS/Clawcut Blood" "$demo" --global-assets "$sample/library" --openclaw MODEL`. OpenClaw and its JavaScript bridge run inside the external image.

**Verification:** [Desktop CI](../.github/workflows/desktop.yml) runs [the installer check](../tests/blood-dmg.mjs) on macOS arm64. It verifies and mounts the DMG, copies the app to a path with spaces, ejects the image, checks signatures and library paths, exercises the bundled runtimes with a system-only `PATH` and compares the installed stdio contract with Electron. It uploads the DMG and checksum together in a separate artifact.

On a graphical desktop, run `mise exec -- node tests/blood-dmg.mjs --window` on the existing DMG, or append `-- --window` to the build command. This also tests `open`, media import, preview, playback with dummy audio, two clients, cached speech and revocation, review, project switches, undo, save and a 60-frame 1080p export at 30 fps. Check picker selection and cancellation by hand: cancel the opening folder prompt, reopen the sample, cancel **Add media**, then import an image and check save and reopen. Check actual sound on a physical device.

### Run a disposable sample

Start at the repository root with the [toolchain](#toolchain) ready. The native editor uses [AppKit](../desktop/blood-macos/panels.m), [GTK 3 and Pango/Cairo](../desktop/blood-linux/panels.c) or [Windows Forms and GDI+](../desktop/blood-windows/Panels.cs) for dialogs and title artwork. On Ubuntu install `build-essential pkg-config libgtk-3-dev libjson-c-dev` before building. On Windows x64 use the system .NET Framework 4 compiler. `mise exec -- node desktop/build-panels.mjs` rebuilds the helper separately. Install Inter locally for matching metrics. See the [native build checks and UI limits](blood-handoff.md#blood-ui-support).

On Linux, the build also uses `libatk1.0-dev` and `libatk-bridge2.0-dev`. To try Orca, set `CLAWCUT_LINUX_ACCESSIBILITY=1` when starting the native editor in your desktop session. This lets local assistive technology read control names and field text. The optional [AT-SPI bridge](../blood/pkg/atspi/README.md) loads from beside the executable. With the variable unset or the bridge unavailable the editor uses Blood's standard host.

Build the shared model, engine, preview and transcript workers, then the separate window executable:

```sh
mise exec -- npm run build:model
editor=clawcut-native
if [ "$(uname -s)" = Darwin ]; then editor=Clawcut; fi
cd blood
blood --frozen test
blood --frozen build studio.main -o "../out/$editor"
cd ..
```

Rebuild `studio.main` after changing `blood/studio/`. Rebuild both the model and window after changing `blood/src/`. For changes confined to `blood/transcripts/`, run `mise exec -- npm run build:blood`.

<details>
<summary>Build the native editor, Agent and MCP server without the TypeScript model</summary>

To skip the TypeScript model, build the workers, AppKit helper and resources from the repository root, then build the window:

```sh
mise exec -- npm run build:blood
editor=clawcut-native
if [ "$(uname -s)" = Darwin ]; then editor=Clawcut; fi
cd blood
blood --frozen build studio.main --release --opt s -o "../out/$editor"
cd ..
```

Use the full build above for verification commands that compare against Electron.

</details>

Create [Flight analytics](../FEATURES.md#try-the-blood-editor) with its own settings and empty Global assets folder. Omit `--connect` to leave external MCP off.

```sh
sample="$(mktemp -d)"
demo="$sample/Flight analytics"
mkdir "$sample/library"
.venv/bin/python -m tests.studio_project "$demo"
CLAWCUT_STUDIO_HOME="$sample/settings" mise exec -- "out/$editor" \
  "$demo" --global-assets "$sample/library" --connect
```

To reopen the same sample in this shell, repeat only the launcher command. Launching without arguments reopens the last project in this profile. On first use, Blood can read the Electron last-project setting. If the project is missing or invalid, the folder picker opens. Pass a project explicitly to override history. Use `--new` for an empty project and repeat `--import FILE` to bring in local media. For launch options, run `out/Clawcut --help` on macOS or `out/clawcut-native --help` on Linux. On Windows use `out/clawcut-native.exe`. The macOS executable name also appears in Command–Tab. The sample generator and the older `python -m backend.studio` forwarding command still use Python.

The menu beside the project name offers **New project**, **Open project**, **Save** and **Save a copy**. Use ⌘ or Ctrl with N, O or S. Choose an empty folder for a new project. When leaving with unsaved edits, choose **Save**, **Discard** or **Cancel**. MCP clients must provide a folder path and can only switch from a saved project.

**File** offers the same commands plus settings, project summary, **Add media** and **Export video**. Press **⌘,** for Global settings, **⇧⌘L** for Project logs or **⌘/** for Keyboard shortcuts. On Windows and Linux use **Ctrl+,**, **Ctrl+Shift+L** or **Ctrl+/**. Press **Alt+F**, **Alt+V** or **Alt+H** on Windows and Linux to open File, View or Help. The menu bar follows the active project window. While a dialog or edit review is open, finish or dismiss it to use the project commands again.

On Linux the menu bar sits above the project toolbar. Press **F10** to open File. Use **Left** and **Right** to switch menus, **Up** and **Down** to move through commands, or **Home** and **End** to jump to the first and last available command. **Enter** runs the command. **Escape** returns focus to the menu button.

**Save** updates the opened manifest (`project.json` when opening a folder). If the manifest changed externally, save a copy before reopening. **Save a copy** writes `project-<uuid>.json` beside the manifest and keeps the current project open. Pass the copy as the launch argument to edit it separately. **Export** writes a version in `exports/`.

The gear beside the project name opens **Global settings**. Use it to change appearance, autosave, the default export resolution and the default transcript access for local MCP clients. A project can override transcript access. **Use system** follows macOS appearance changes while the window is open. On Windows and Linux, choose **Light** or **Dark** manually.

**Project settings** in the project menu shares the same autosave and appearance preferences. Autosave starts on. It waits two seconds after the last edit, including undo and redo, and defers during review and other file operations. Selection, playback and suggestions do not trigger a save. After a failure the same revision waits for a manual retry.

### Project logs in Blood

Choose **View → Project logs** or open **Project logs** from the project menu. Each tab holds up to 200 entries for this project session. **Denials only** filters the current tab. Confirm **Clear view** to clear that tab, including filtered entries. New arrivals, the other tab, chat and archived files stay intact.

- **Project** shows event times, request numbers and durations. Expand **Prompt** or **Reply** to inspect available text. A verified web denial can show its original prompt while it is available. **Copy logs** and **Export…** include only JSON event metadata. **Export with text…** includes available private text.
- **OpenShell** follows the current Agent sandbox and includes verified denials from the Agent’s web requests. Raw lines can reveal paths, commands and network addresses. Use **Export raw logs…** only for a trusted destination.

Each export uses the current filter and freezes the selected entries when you start. Private exports require confirmation before you choose a folder. Cancel either step to leave files unchanged.

With the Agent ready and the log stream live, choose **Run isolation check** on the Project tab. The editor requests only the headers of a random `.invalid` address inside the current sandbox, without following redirects. A matching OpenShell decision confirms the test denial. A timeout or connection error alone is inconclusive. Closing the dialog cancels the check.

Choose **Global settings → Log level** for new structured events. The default is `info`. A valid `CLAWCUT_LOG_LEVEL` overrides it for this session. Raw lines are independent of this level. The editor keeps separate `blood-*.jsonl` metadata and `blood-openshell-*.log` raw files in the device profile’s `logs/` folder. They rotate on project open, at midnight UTC and at 64 KiB. By default, files stay until you remove them. Set `CLAWCUT_LOG_RETENTION_DAYS` to a whole number from 1 to 9999 before launch to delete older native archives in this profile on open and daily. This leaves manual exports intact.

### Export in Blood

**Export** (⌘/Ctrl+E) opens MP4 settings. Pick 1080p, 1440p or 4K at 30 or 60 fps. The dimensions follow the project orientation. Choosing a different resolution reveals a checkbox to make it the default after a successful export. Add SRT, WebVTT or plain text alongside the video. If both audio and an imported transcript are available, selecting a file reveals **Caption source**. Clawcut reuses complete local speech timings for non-overlapping dialogue without music. Otherwise it transcribes the finished audio locally. Select **Choose location…** and confirm any replacements or upscaling. Close during encoding and confirm **Cancel export and quit** to stop the worker and clean up before exiting. **Edit history** lists this session’s exports.

Right-click an asset or a timeline position to open its actions. Shift+F10 opens actions for a focused thumbnail or clip. Drag the playhead anywhere on the ruler to scrub. The magnet snaps to cuts, notes and beats within six points. Use the zoom slider for quarter steps between 1× and 8×. The first embedded audio stream is available through Extract audio.

When zoomed in, scroll horizontally or use Shift+wheel over the timeline to pan without seeking. Page Up and Page Down move one visible span when the ruler has focus. Panning pauses during a scrub, clip drag or trim. Stepping or playing beyond the visible range brings the playhead back into view. The [Linux host](blood-handoff.md#platform-checks) currently requires Shift+wheel or the page keys.

Install `ffplay` on PATH for sound. Use the play button on an audio asset to listen, pause and resume. The preview speaker only silences monitoring. The lane speakers edit the cut and support undo. Linked clip audio has its own lane. Preview uses the export sample ranges and music level. It handles up to 500 cues by sending successive FFmpeg mixes to one player. Each pass opens at most 24 inputs. Silent editing and export work without an audio device. Monitor latency depends on the decoder and output device.

The shared library defaults to **Documents/Clawcut/global-assets**. Clawcut uses the folder chosen in desktop settings when one is configured. To isolate a test session, pass an existing folder with `--global-assets DIR`. If a configured folder is offline, the project still opens.

The book button on a thumbnail moves the asset to **Global assets** after confirmation. Existing clips keep using the project’s media. To keep the thumbnail in both libraries, right-click and choose **Copy to Global assets**. Moving back saves the opened project before removing the global entry. Removing a global entry leaves its media on disk. Undo applies to project edits. Changes to the shared library persist.

### Reload the Blood editor on save

From a trusted checkout, install [Blood and FFmpeg](#toolchain) and the [native panel dependencies](#run-a-disposable-sample).
The development editor needs no npm install, Node runtime or Python environment.
Fetch both pinned workspaces once and launch the editor.

```sh
(cd blood && blood pkg fetch)
(cd desktop/watcher && blood pkg fetch)
mise run dev
```

With no argument, the watcher reopens the last project used in this checkout. On first launch or when that project is unavailable, it starts in an empty Untitled folder. The watcher stores just the last manifest path in `out/blood-recent/last-project`. It keeps the previous path when a drive is unavailable. Open another project to replace it.

Run `mise run dev "$demo"` for the disposable sample above. Relative paths start at the repository root.
The existing `npm run dev:blood` command forwards to the same mise task.
The [Blood watcher](../desktop/watcher/src/main.blood) listens for filesystem events with the
`watch` package, batches rapid saves, and invokes the compiler directly. The watcher builds
the native workers, platform dialogs and icons. It reads [checked-in data](../blood/dev/data/README.md)
for the built-in skills, entities and network rules. CI compares those tables to the Electron reference.

The watcher prints its directory under `out/blood-dev-*`. It keeps settings, Global assets
and development builds there. Edits to a supplied project still autosave in that project.
Close the editor to stop watching. Run `blood --frozen test` in `desktop/watcher/` to test the watcher separately.

On macOS and Linux, save a change to the toolbar in `blood/studio/src/view.blood`
to see it in the same window. The watcher builds a Blood frame module for view,
panel, workspace, menu, export, setup, scrubber and track changes. Compiler errors
leave the last working window open. Fix the error and save again to retry.

Host and shared engine changes, incompatible state, Windows builds and the next
change after 32 module loads use a fresh executable. The watcher waits for the
project to be saved and idle, then reopens it and restores the playhead and valid
clip selections. A restart clears undo history. The regular `studio.main` build
and the DMG omit the module loader.

### Verify the native client

Launch with `--connect`. Choose **MCP → Connect an agent** in the toolbar, or **Connect an external agent via MCP** in Agent Settings or an empty chat. Pick your client and copy the command or configuration. **Other MCP client** shows the generic stdio settings. The launcher also prints the command array. Keep the session path private. Replace the entry when you restart Clawcut.

Start a new client session and try the read-only prompt in the guide. **Server available** describes the editor. A response about your cut verifies that the client connected. Use **Tools** to search the server’s catalog and inspect its hints. For a scripted client, discover tools with `tools/list`. Use `get_editor_state` with empty arguments before each command and pass its revision on the same connection. Media paths stay out of the state response.

**MCP → Access** controls all local clients of this window. **Review** is the default. With `--connect`, **This session** or `--direct` lets clients split clips, apply ordinary `propose_edits` batches and save without asking for each change. This grant expires on project switch or quit. **Always allow** saves direct access across projects and restarts on this device. Choose **Review** to revoke direct access. A failed save can leave an older choice on disk. Retry before switching or quitting.

Under **Transcript access**, choose **Allow**, **Block** or **Use device default** for this project folder. The default starts blocked. Allowing access shares speech and timings from unused takes as well as the timeline. These choices stay on this device and are separate from command access and built-in Agent approvals.

Proposals such as `propose_sequence` still require review. When the reply says `pending_review`, inspect the steps in Clawcut. **Apply changes** commits an edit batch in one undo step. **Decline** or Escape leaves the cut unchanged. The client can read `pendingReview`. It cannot approve its own proposal.

For `propose_composition` or `propose_clip_edit`, review the program and choose **Render preview**. Escape cancels an active render. If a resource limit is reached, review the limit and choose **Retry preview**. Select **Play preview** for a composition or **Play comparison** for a clip edit. Only **Apply changes** imports the rendered clips. Undo restores the prior cut and Media list.

After [building the model and window](#run-a-disposable-sample), run these from the root. The test harness uses Node and Python. The contract tests use local CLI fixtures and require no live OpenShell gateway.

| Command | Coverage |
| --- | --- |
| `mise exec -- node --test tests/studio-contract.mjs` | Checks worker isolation, cleanup, speech, web access and offline preview staging. Launches the native stdio server with an empty PATH and compares its advertised tools with [Electron MCP](editor-mcp.md). |
| `mise exec -- node desktop/python.mjs -m unittest tests.test_studio` | Checks file operations, preview and export without a display. |
| `mise exec -- node_modules/.bin/vp test run desktop/studio-transcripts.test.mjs desktop/recording-hashes.test.mjs desktop/transcription.test.mjs` | Exercises the Blood worker and Electron store with disposable SQLite databases, including restart, contention and cache damage. |
| `mise exec -- .venv/bin/python -m tests.studio_smoke` | Requires a graphical session. Checks two clients, session expiry on project switch, transcript sharing, revocation, edits, stale revisions, history, seeking, previews and review protection with synthetic projects. |

`npm test` includes the Python broker tests. Run the contract and graphical checks separately. For local diagnostics, add `--capture NEW_DIR` to the native launch command. Capture pauses in Settings, MCP setup and Timeline context to avoid recording private paths and skill instructions. Only capture disposable projects for publication.

### Ask OpenClaw from the native panel

Use the [OpenShell setup](openclaw.md#openshell-setup) and an installed local Ollama model. In the [sample window](#run-a-disposable-sample), open **Agent Settings → Models**. The [model chooser](../blood/studio/src/models.blood) reads local tags at `127.0.0.1:11434` and skips cloud aliases and duplicate names. The first available model is the session default. Choosing a model saves its name in the device settings directory and opens chat. The model selector beside the send arrow returns to the same list. Refresh after installing a model or restarting Ollama. Sending pauses while the selected model is unavailable.

The window starts OpenShell on the first model request. To start it at launch instead, close the sample window and run the following command in the same shell. Substitute the model name from `ollama list`. The launch override lasts until you select a model or quit. Add `--connect` to test external MCP alongside the panel.

```sh
CLAWCUT_STUDIO_HOME="$sample/settings" mise exec -- "out/$editor" \
  "$demo" --global-assets "$sample/library" --openclaw qwen2.5:7b
```

In the Agent panel, try `How long is this cut?` or `Switch to portrait` and choose **Ask OpenClaw**. The [Blood host](../blood/studio/src/agent_host.blood) checks the local model, starts one project Gateway in OpenShell and waits for MCP discovery. You can ask while it starts. If startup fails, check the model and sandbox, then ask again. Editing remains available offline.

Use [Prompts](../blood/studio/src/prompts.blood) throughout a chat. Navigate with the arrow keys, choose with Enter or Space and close with Escape. Choosing a prompt never sends it. Timeline questions append to your single-line draft with a space. Choosing an approved skill replaces the previous approved slash command and keeps the rest. Review the updated draft and context before submitting.

Start with an empty field for **Find pauses** or **Review cuts**. Review cuts opens the same dialog as the timeline button when a video has splits or trims. Clip prompts refer to the selection or to the video under the playhead. **Remove dead air** is available with Ollama.

For [public web requests](../blood/studio/src/agent_web.blood), enter `Read https://example.org`, `discover_web_assets example.org`, `Import https://example.org/banner.png` or `Search the web for product demos`. These commands bypass the model. Search sends the query to DuckDuckGo. With a bare address or no available model, choose **Read**, **Find media** or **Import** locally.

For a question like “What is example.org about?”, the [selected model](../blood/studio/src/agent_research.blood) sees “What is [URL] about?” and can choose one action or none. A direct media address appears as `[media URL]`. The editor supplies the address to OpenShell. A page answer uses the masked question, final host, title and up to 4,000 UTF-16 units of untrusted page text. Ollama processes this locally. All remote providers require separate confirmation for the masked question and the excerpt, even with **Send without asking** on. **Keep local** retains the results without sending the excerpt.

A storyboard request ends with a text reply. Send “Build it” next with the same model to preview that storyboard. A direct video request can continue to production in the same turn. For a remote model, **Create video** authorizes sharing the excerpt once and sending the resulting brief, masked question and canvas settings to that model. Only your request determines placement. The generated program runs offline. Web turns stay out of general chat context.

For public HTTPS, **Once** covers only that request, including its exact query. **Session** and **Project** cover the host and optionally a matching path prefix such as `/images`. Session access belongs only to the built-in Agent. Public project grants also apply to MCP and require approval on each device. Change the list in **Agent Settings → Network**. Only saved public rules can include subdomains. Returned links and media require a separate request. Downloads up to 8 MiB need review before import, even if MCP has direct access.

#### Check network access in Blood

With Ollama selected, try `Can you check whether the sandbox has internet access?` The local model can request the [isolation check](#project-logs-in-blood) or answer without running a tool. A confirmed denial applies to that reserved address. It tells you nothing about availability of an approved site.

To check a specific site, ask `Is https://example.org/guide reachable?` The model sees `Is [URL] reachable?` The editor keeps the hostname from this question and drops the path, query and fragment. The check uses a single `HEAD` request to `https://example.org/` in OpenShell. It reports the HTTP status, including redirects and errors. It never follows a redirect, downloads a page or imports an asset.

Without an existing grant for the root, choose **Deny** or **Allow once**. Choosing **Session** or **Project** can also allow future reads and downloads across the host. Project access extends to external MCP clients. The check itself is available only to the built-in Agent with a local model. Use **Project logs → Denials only → Prompt** to inspect a linked denial. A timeout alone cannot establish that OpenShell blocked a site.

#### Private sites in Blood

Use a server you trust on another computer. For example, replace the address in `Read http://studio.lan:3000/demo` with your server’s URL. The desktop checks the hostname you supplied. A private site can expose data or control a device. HTTP sends data without encryption. Check the URL, port and resolved IP in the warning. **Deny** keeps your draft. An unanswered warning expires after two minutes.

- **Once** allows one GET through OpenShell. A redirect on the same site needs another decision. A change of protocol, host or port stops the request.
- **Session** allows all paths at that exact site and IP until you close or switch projects.
- **Project** remembers the same access for this folder on this computer. Copying the project does not transfer it. External MCP clients cannot use private permissions, even with direct access.

To approve without reading a page, open **Agent Settings → Network → Allowed sites**. Enter a private IP or LAN hostname and optional port without a path. HTTPS is the default. Keep `http://` for HTTP. Choose **Review**, check the address, then **Allow for project**. For an ordinary HTTPS domain that resolves privately, send the URL in the Agent panel. **Revoke** removes a private permission immediately and leaves public drafts alone.

See **Global settings → Agent web access** for the default IP restrictions. Only private IPv4 and unique local IPv6 addresses qualify. Every DNS answer must qualify. Clawcut checks the IP again before the request. Loopback, link-local, this computer’s interfaces, Docker gateways and reserved service ports stay blocked. If verification fails, check Docker and OpenShell. The editor never retries a GET from the host.

#### Clip inspection and generation

Select a timeline image or video up to ten seconds long. From an empty draft, choose **Prompts → Inspect clip** and send the request. Without a selection, the prompt targets the picture at the playhead. To look for a word, try “Where does Sample appear in this clip?” with the clip selected. Blood samples up to six rendered frames, reports the area with the largest change in brightness and uses local Tesseract with English data when available to estimate text positions. It reports approximate coordinates and matches, never the detected words. The check needs no model, leaves the cut untouched and can be stopped. An absent detection does not rule out text between samples.

For a [visual edit](../blood/studio/src/agent_visual.blood), select a single timeline image or video and describe the change, for example `Edit: mask the top right corner`. Split longer clips first and unlink extracted clip audio before replacing a picture. The model receives approximate text bounds, match flags and motion estimates from local inspection. Recognized words, pictures and sound stay local. A selected editable title with a separate credit can use a local title change instead.

Sending the request starts a temporary render if the model supplies a program. Install the [OpenShell media image](openclaw.md#openshell-setup), Docker, FFmpeg and FFplay. The renderer shares the MCP limit of 300 frames at 30 fps, 720p, up to 32 MiB. External MCP requests require an extra **Render preview** decision. **Play comparison** uses FFplay to show the original beside the actual rendered MP4. **Decline** discards the preview. In the Agent, **Keep editing** restores the brief for revision. **Apply changes** preserves the clip’s duration and sound. Check the result before accepting, especially around movement and fades.

For [still animation](../blood/studio/src/agent_animation.blood), select one still clip or attach a project image. An attachment takes priority. Choose **Prompts → Animate image** with an empty draft or try “Slowly pan right across this still over two seconds.” For custom effects, start with `Render:`. The selected model receives text only. **Timeline context** shows the brief, including any previous request used for a revision. Sending authorizes a temporary preview under the same offline render limits. Camera transforms use Pillow in the sandbox. The native encoder tries hardware acceleration where supported.

Choose **Play preview** to check the MP4 in FFplay. **Keep editing** discards the preview and returns the request with the source image attached. **Decline** or Escape discards it. **Add to Media** imports the reviewed video in one undo step. The timeline stays unchanged. Immediately after adding it, try “Make it slower” in the same chat with the same model to request another version from the original. Use a fresh request after other edits, Undo or a chat change.

For [generated scenes](../blood/studio/src/agent_scenes.blood), leave the attachment empty and choose **Prompts → New video sequence**. After `Compose:`, describe the shots in order. Contiguous `0:00-0:02` and `0:02-0:05` ranges specify 60 and 90 frames. Include the exact English line to narrate in each shot and describe any additional sound. Captions and audio are rendered into the individual videos. Each scene runs in a fresh offline sandbox. Allow up to 10 shots at 30 fps, 300 frames per shot, 1,800 frames and 96 MiB in total, and 64 MiB for the combined preview.

**Timeline context** shows the brief, frame rate and orientation sent to the model. A storyboard request stops after the text reply. An immediate “Build it” sends the full previous request and storyboard with the current message and canvas settings. It requires review, as does `Compose:`. **Play preview** opens the joined MP4. **Append scenes** keeps the existing cut. **Replace timeline** clears the tracks, notes and markers. Both keep the original Media. Escape discards the draft.

Check the action in the composer before sending a direct creation request. “Generate a new video about a rocket launch” appends automatically on success. “Start over and make a video about a sunrise” replaces the timeline on success. The model cannot choose placement or read existing assets in this workflow. Undo reverses the whole change. External MCP `propose_composition` still needs approval to render and a second approval to append, even in direct mode.

With the local provider selected, [direct trims](../blood/studio/src/direct_trim.blood) use the project broker and work even when the model is offline. Ask to keep a duration or the first half, or to remove time from the beginning. Use the selected clip, the video under the playhead or an exact media name. When several clips use the same source, select the intended one. More complex requests, unmatched targets and discussion go through OpenClaw. Approved skills retain their own routing. Check the label before sending.

For an editable sequence, try `/assemble-video Build a video from my Media library. Start with a short title.` The Agent lists project Media before using its IDs. Review up to 24 shots of up to 10 seconds each and one minute total. Voice and music each need to cover the whole sequence. **Play shots** previews the proposed picture and audio. **Apply changes** appends the sequence in one undo step. **Decline** or Escape leaves the current cut untouched. External MCP sequence proposals use the same preview and keep their existing duration limits.

A [single trim proposal](../blood/studio/src/trim_review.blood) shows the source range and original and proposed durations. Preview and playback use the pending cut and its linked audio. Tab and Shift+Tab move among preview, playback and the decision buttons. Escape declines. The original playhead stays in place during review. The MCP review setting still applies to external clients.

[Chat outcomes](../blood/studio/src/outcome.blood) follow the edit through Undo and Redo, including when its conversation is in History. A [local correction](../blood/studio/src/trim_correction.blood) can revise a single applied trim in the last three answered turns of this chat. A more recent proposal supersedes it. The same clip, source and current range must still match. The project broker receives the previous range and original bounds for that request. The editor independently checks the proposed edit before offering restored frames. Model and external MCP requests receive no extra trim authority.

Press Enter in the message field to submit once. The field stays read-only until the request finishes. Escape in the field or **Stop request** stops the current request, keeps the draft and leaves earlier answers in place. The editor ignores late proposals. If a pause scan has already started, use the scan’s own cancel control.

With an empty field, press ↑ to [recall](../blood/studio/src/recall.blood) answered questions across the project’s chats in this window. Press ↓ to return to a newer question or a blank draft. Editing the text ends recall. Stopped and failed requests are skipped. Recalling a question never sends it. Open Timeline context to check the current selection and skill before submitting.

The [composer](../blood/studio/src/composer.blood) loads project skills through the local broker when you enter chat or return from settings. It matches the current draft in memory. **Timeline context** shows the first request, including any matching instructions. Opening the preview makes no model request. The host and offline broker recheck the project identity, skill contents and approvals at submission. A mismatch keeps your draft and reloads the list. Review it before sending again.

The [chat context](../blood/studio/src/conversation.blood) uses the last three answered turns in this chat. Discussion excerpts are limited to 500 characters per question and 700 per answer. Reviewed edits contribute descriptions and decisions. The original commands, executable edits and local trim bounds stay out of this history. Up to 12 older applied changes can provide context, with clip references limited to clips still present. Only the current question can authorize an operation. Stopped and failed turns, other chats and diagnostic notices stay private. Local operations receive no discussion.

Check **Timeline context** after switching providers. Discussion can include text you typed or a model returned earlier. **New chat** clears this context. Opening an earlier chat restores its context.

#### Draft a project skill

In a chat with a selected model, describe an editing workflow or apply an animation. Ask `Save that as a stinger skill.` Check **Timeline context** to see what the model will receive. This request includes your question, available discussion excerpts, edit summaries and settings from the last applicable animation. It omits the project snapshot, media list and render code. Text you typed can still include private details. For a remote provider, check the recipient and text before confirming, even if you normally send directly.

Review the proposed name, description and steps in the same chat. Choose **Dismiss** or **Save skill**. Only saving writes `skills/<name>/SKILL.md` and approves it on this computer. Existing skills cannot be overwritten. If the list changes, check **Agent Settings → Skills** before retrying. Unsaved drafts last only in this project window.

Use the new skill with `/name` in a request. Drafted skills are manual only. The usual edit review still applies. To let local MCP clients read the instructions, separately enable **Share over MCP**. Changed instructions and copies in another project need fresh review.

#### Agent requests and review

The [Gateway bridge](../blood/studio/src/gateway.blood) accepts one decision per turn. Only after authenticated discovery does Blood send the [current question and limited context](../blood/studio/src/planner.blood) to the selected model. Ollama runs at `127.0.0.1:11434`. This includes clip timing, selection, notes, beat positions, requested media metadata and the instructions of a selected skill. Only the current request can select an approved skill. Manual visual recipes run through the local broker even when the selected model is unavailable. Chat labels these replies **Local skill**. Review the proposed edits before applying them. The host resolves names locally. Clawcut omits media files, source paths, gateway messages and credentials from the prompt. The model supports cut questions, pause reviews and proposed timeline and picture edits. Web requests and offline renders run in separate disposable OpenShell sandboxes. The model has no access to files or the global library. Each question allows eight decisions and three minutes. Cancelling, switching models or switching projects retires the sandbox.

For an offline review, type `Find pauses in the selected clip` or `Find pauses across the whole timeline` in the Agent panel and choose **Find pauses**. With no target, Blood uses the selection or, if nothing is selected, the whole timeline. These commands work without `--openclaw`, Node, Ollama or OpenShell. Review the proposed cuts before applying them. Undo restores the whole batch.

A response can suggest timeline edits. Only **Apply changes** commits those suggestions. Cancel a question or change the cut to discard a late reply. Each question uses a fresh snapshot. **History** reopens recent chats in this window. Use **Add note** or **Add card** in the library to open an editor dialog without leaving chat. The gear opens **Agent Settings** with the launch model, [project network rules](../FEATURES.md#try-the-blood-editor), skills and read-only folder paths. You can manage rules and skills without a model or connected client. The separate `--connect` flag controls external MCP clients.

### Use a subscription in Blood

Ollama remains the default. A saved project and [OpenShell setup](openclaw.md#openshell-setup) are required for the built-in Agent. The optional [ChatGPT](openclaw.md#optional-chatgpt-plan) and [GitHub Copilot](openclaw.md#optional-github-copilot-plan) adapters use Clawcut’s dedicated OpenClaw profiles. Your plan and organization determine model access and usage charges.

1. Open **Agent Settings → Models**. Select **OpenAI** for ChatGPT or **GitHub Copilot**. On macOS in a source checkout, choose **Connect** and confirm **Open Terminal**. The setup helper installs the pinned OpenClaw provider CLI if needed. Approve plan sharing in your browser or enter the GitHub device code privately. No project text is sent during setup.
2. Keep settings open while checking access. Switching tabs preserves progress. **Stop waiting**, closing the dialog or waiting ten minutes ends the checks. Terminal can finish independently. Choose **Refresh** afterward. **Check connection** runs setup again.
3. Choose a model, read the disclosure and confirm the subscription. This saves the choice across projects. Inspect **Timeline context** before asking. The provider receives the current question, recent discussion and edit outcomes, timeline and notes, matching skill instructions and any requested media details as text. Media files stay on this computer.
4. To remove one profile, choose **Sign out** on its tab. If that plan is answering, confirm **Stop and sign out**. Clawcut stops the request first and keeps the draft. The selected model stays unavailable. There is no automatic fallback to another account or API billing.

Open [Sharing & send options](../blood/studio/src/sharing_view.blood) from the plan button in the composer. **Send without asking** defaults to on. Turn it off for an inline confirmation before each remote request. **Cancel** or Escape preserves the draft. Choosing a new model or opening another chat clears one-request name sharing. A submitted request consumes that choice even if you stop it.

The [project broker](../blood/studio/src/sharing.blood) stores the send preference on this device and binds saved Media name access to the project folder and its original `.clawcut` directory. A failed save pauses remote sending until you retry or reload the saved choices. The initial timeline projection has no Media name list. When names are enabled, the host checks the list against the current project snapshot and only includes labels in requested Media pages. Global asset names, file paths and transcript permissions are separate. Anything you type into the message or notes is part of that text.

**Setup without a Terminal button.** Run `mise exec -- npm run setup:chatgpt` or `mise exec -- npm run setup:copilot` in this checkout, then refresh. The development DMG does not include the provider CLI or its setup scripts. To try a configured subscription from that build, launch the installed executable from the checkout with Node on PATH and `CLAWCUT_OPENCLAW_PROVIDER_CLI` set to the absolute path of `.clawcut/runtime/npm-2026.12.14/node_modules/openclaw/openclaw.mjs`. Only this optional provider CLI needs host Node.

The [Blood adapter](../blood/studio/src/subscriptions.blood) verifies the selected profile, inventory and device choice. It sends the projected text to the CLI on standard input only after authenticated Gateway discovery. It accepts a single stateless response for the selected provider and model. Credentials stay on the host. The editor validates proposed edits and requires review.

### Use the OpenAI API in Blood

1. Save the project and [set up OpenShell](openclaw.md#openshell-setup). Launch Clawcut with `OPENAI_API_KEY` in its environment. Keep the key out of project files, prompts and command arguments. The [native API client](../blood/studio/src/openai.blood) needs the system curl at `/usr/bin/curl` or `%SystemRoot%\System32\curl.exe` and trusted root certificates.
2. Choose **OpenAI API · gpt-4.1-mini** in the composer. This saves the choice on this device. OpenAI bills API usage separately from ChatGPT. **Manage models** opens the OpenAI tab for ChatGPT subscription management. Choose a different model in the composer to change billing routes.
3. Check **Timeline context** before sending. The provider receives the question and relevant text, including discussion, edit summaries, timeline, notes and matching skill instructions. The same [sharing options](#use-a-subscription-in-blood) apply across remote providers. Transcript access for **OpenAI API** is independent and starts blocked. A `Transcript:` search runs locally.

The host checks the saved choice before each model request. It passes the authorization header and projected text to curl over a private pipe. Requests use the fixed HTTPS chat completions endpoint with redirects, curl configuration files and environment proxies disabled. If the key is missing, set it and restart Clawcut. If the saved provider changed in another window, select the intended model again. A failed API request keeps the draft and never switches to a subscription or local model automatically.

### How the native window communicates

The [window](../blood/studio/src/window.blood) owns the editor state. Buttons, context menus and shortcuts dispatch typed [actions](../blood/studio/src/main.blood) in the same process. The packaged Electron build still uses [preload IPC](../desktop/preload.cjs).

- [Blood startup](../blood/studio/src/launch.blood) creates a private session directory, starts the same executable with `--media-worker` for the chosen project and waits for the validated manifest before advertising MCP. On a project switch it stops the old worker and service hosts, clears project data and opens the next project on the same connection. Startup imports and `--direct` apply only to the first project. On exit Blood removes the session directory.
- An external client speaks JSON-RPC over stdio to [the Blood server](../blood/studio/src/server.blood) in the same executable. It publishes a uniquely named request in the window’s private temporary directory. The window validates the revision, applies or stages the operation and publishes the matching reply. The [client bridge](../blood/studio/src/mcp.blood) checks for a reply every 25 ms for about ten seconds. File and service jobs allow up to 30 minutes. After a timeout, read the current state before retrying. A request already taken by the editor can still complete.
- The [project broker](../blood/studio/src/broker.blood) validates the local source and sends a bounded request to the [Blood preview worker](../blood/preview/src/main.blood). The native viewer samples 60 pictures per second while edits, seeks and timecode stay on the 30 fps project grid. Picture numbers `2n` and `2n + 1` belong to editing frame `n`. Pausing shows `2n`. FFmpeg publishes each complete 1280 × 720 RGBA picture atomically into the private session. The broker decodes up to one second at a time, stops at the cut and keeps up to 72 editing frames plus one in-flight run. It can serve audio and commands during decoding. A seek acknowledgement confirms that the playhead moved. The picture can arrive later.
- The broker owns [media preparation](../blood/studio/src/media.blood), [pause scans](../blood/studio/src/analysis.blood), [monitoring](../blood/studio/src/mixer.blood), [encoding](../blood/studio/src/encoder.blood) and [version publication](../blood/studio/src/publish.blood).
- Each [preview task](../blood/studio/src/render_task.blood) verifies the [offline policy and workload](../blood/studio/src/offline.blood) before sending the program and selected pixels. The host accepts [fixed-size RGB and optional PCM](../blood/studio/src/render_stream.blood), verifies resource counters, removes the sandbox and [encodes the MP4](../blood/studio/src/scenes.blood) in the private session. Original clip audio stays local.
- [MCP network approvals](../blood/studio/src/permissions.blood) bind the domain list to this device and the current `.clawcut` directory. Review mode requires a decision in the editor. Direct access can add domains to an approved list. A copied list or an external change to either permission file blocks access. Open **Agent Settings → Network** to review and save the current rules. If the files change during review, close and reopen the dialog before saving. Blood supports persistent public HTTPS rules only. The [web worker](../blood/studio/src/web_task.blood) checks the effective policy and filesystem isolation before sending a URL, checks every redirect against the approved rules, and deletes the sandbox on completion. It returns [inert page text](../blood/studio/src/web.blood) and labeled links. Downloads go through the usual import controls.

The native window is experimental. OpenClaw and OpenShell integration, project skills, device-level audio synchronization, shortcuts and platform coverage still need work. If the media worker stops, save your edits and reopen the project. Keep using the packaged Electron editor for production projects.

### Native transcript cache

With `--connect`, the [Blood scheduler](../blood/studio/src/scheduler.blood) restores timed words and prioritizes audible dialogue for missing two-minute windows. [Recognition](../blood/studio/src/recognition.blood) uses a separately installed Whisper CLI and an existing `whisper/base.pt` checkpoint in the user's cache. Cached speech and [search](../blood/studio/src/speech_search.blood) work without Whisper. The [SQLite worker](../blood/transcripts/src/main.blood) uses the pinned `bsqlite` package to open `clawcut.sqlite` under `CLAWCUT_STUDIO_HOME`. The packaged Electron editor keeps its [Node worker](../desktop/transcript-db.mjs) and its own user data directory. Version 1 project files stay unchanged.

The cache contains timed words, recording fingerprints and content hashes. Keep it private. On POSIX the worker sets mode `0600`; on Windows use a private profile directory so the database inherits its access controls. For compatibility tests use a disposable copy of a closed database. A live database can have uncheckpointed changes in sidecar files.

On macOS and Linux, Blood can reuse a saved hash for recordings of at least 16 MiB on the same device as the cache. The file must have a usable identifier and a precise change time at least two seconds old. Blood matches the device, inode, size, modification time and change time against the same fingerprint format Electron uses. It hashes the file again on a miss, on Windows or when these checks fail. It rechecks file identity before returning words.

Each request releases its database lock before returning. Speech requests allow three seconds of lock contention. A damaged cache is left in place. The worker does not retry a write after a connection failure. Local MCP clients receive coverage only until transcript access is allowed in the editor.

## Ubuntu sandbox

[Ubuntu 24.04 restricts user namespaces](https://documentation.ubuntu.com/release-notes/24.04/), which Chromium needs for sandboxing. If Electron reports that its sandbox helper is incorrectly configured, have an administrator allow user namespaces for the exact trusted executable paths. For a standard x64 checkout, review the following profile and run it from the checkout root. Use only a trusted directory you control. For an extracted app, use only the second profile and substitute its absolute executable path.

```sh
sudo apparmor_parser -r <<EOF
abi <abi/4.0>,
profile clawcut-dev "$PWD/node_modules/electron/dist/electron" flags=(unconfined) {
  userns,
}
profile clawcut-app "$PWD/release/Clawcut-linux-x64/Clawcut" flags=(unconfined) {
  userns,
}
EOF
```

This loads the profiles for the current boot. Repeat after reboot or ask your administrator to persist the reviewed profiles under `/etc/apparmor.d/`. Keep Chromium’s sandbox enabled.

## Build and launch

For the **Electron reference**, complete [desktop setup](../README.md#desktop-setup) and close the previous copy of the app. Run `mise exec -- npm run build` to check media tools, build the shared model, [platform MCP adapter](../desktop/build-mcp.mjs) and renderer, and package them with Electron and the Python worker. Build again to replace that platform's output. Launch with `mise exec -- npm start` to use the checkout's Python environment without rebuilding or starting Vite.

| Platform | Executable under the extracted directory or `release/Clawcut-<platform>-<arch>/` | MCP helper |
| --- | --- | --- |
| Windows (`win32`) | `Clawcut.exe` | `resources/clawcut-mcp.exe` |
| Linux (`linux`) | `Clawcut` | `resources/clawcut-mcp` |
| macOS (`darwin`) | `Clawcut.app/Contents/MacOS/Clawcut` | `Clawcut.app/Contents/Helpers/clawcut-mcp` |

### Run an artifact outside the checkout

Keep the whole directory together. The builds include Electron, the native MCP executable and the application files. They require a graphical desktop, FFmpeg and ffprobe on PATH (including libx264, libmp3lame and AAC), and Python 3.15 with Pillow 13. Linux needs GTK 3, NSS, ALSA and support for Chromium's sandbox. The macOS app is ad hoc signed for testing. These are developer builds without installer signing or notarization.

From the extracted directory, use an existing Python environment with Pillow or create one outside the app. For example, on macOS or Linux with Python 3.15 on PATH, run

```sh
python3 -m venv "$HOME/.clawcut-python"
export CLAWCUT_PYTHON="$HOME/.clawcut-python/bin/python3"
"$CLAWCUT_PYTHON" -m pip install 'Pillow>=13,<14'
./Clawcut                              # Linux
# ./Clawcut.app/Contents/MacOS/Clawcut  # macOS
```

In Windows PowerShell with Python 3.15 on PATH, run

```powershell
python -m venv "$HOME\.clawcut-python"
$env:CLAWCUT_PYTHON = "$HOME\.clawcut-python\Scripts\python.exe"
& $env:CLAWCUT_PYTHON -m pip install 'Pillow>=13,<14'
.\Clawcut.exe
```

Use an absolute path for `CLAWCUT_PYTHON`. Without it, the packaged worker uses `python` on Windows or `python3` elsewhere. No separate Node, Go, Docker or model installation is needed to edit. Optional Whisper and [OpenShell](openclaw.md#openshell-setup) have separate prerequisites. A packaged app does not include a checkout's private configuration or agent credentials.

## Native verification

The desktop jobs below exercise Electron on native runners. Check the [Blood window and its MCP server](#verify-the-native-client) separately. Pull requests to `main` require all nine platform jobs below and **All native desktop artifacts**. The existing Go helper, conversation regression and OpenShell isolation checks are also required.

| Native runner | Blood, Vitest and Python suites | Live Whisper | Electron build and MCP |
| --- | --- | --- | --- |
| Windows x64 | `app (windows-latest)` | `whisper (windows-latest)` | `desktop (windows-latest)` |
| Ubuntu 24.04 x64 | `app (ubuntu-24.04)` | `whisper (ubuntu-24.04)` | `desktop (ubuntu-24.04)` |
| macOS arm64 | `app` | `whisper` | `desktop (macos-latest)` |

The [app workflow](../.github/workflows/app.yml) runs the default tests and [live speech recognition](../CONTRIBUTING.md#transcript-timing-checks) in separate jobs. Test counts differ by OS. For example, Unix checks socket ownership and permissions, while Windows checks the named pipe’s access control list and server identity. Live OpenClaw model conversations are opt-in.

The [desktop workflow](../.github/workflows/desktop.yml) runs `npm run build` twice and tests both development and packaged Electron with their own native helpers. The combined check requires all three uploads. These checks automate editing through the running editor. Verify native pickers and hot reload interactively.

Quit other editors first. From the checkout run these commands on the native desktop. Linux CI uses `dbus-run-session -- xvfb-run -a` for the two windowed checks.

```sh
mise exec -- npm run test:mcp
mise exec -- npm run test:desktop -- --dev
mise exec -- npm run build
mise exec -- npm run build
mise exec -- npm run test:desktop
```

The [smoke test](../tests/desktop-smoke.mjs) uses a disposable profile and synthetic media. It starts the development command or launches the package directly from a separate working directory. It connects through that edition's stdio executable, lists tools, loads a shared skill, imports a video, edits the timeline, checks playback, saves and reopens the project, exports and probes a 1080p MP4 and waits for shutdown. Only the disposable profile opts into direct control. Keep Review on for your own projects unless you trust every client running as your account.

For interactive verification, use a disposable account or project. In each edition, import a synthetic MP4 using the picker, drag it onto Video, watch playback, split the clip, undo, save, reopen and export. Verify a renderer edit refreshes in development, quit and relaunch, then check that the package launches with Vite stopped. Record the commit, OS, architecture, commands, visual results and any unavailable optional features separately from the automated checks.

## Artifact retention and promotion

[Desktop builds](../.github/workflows/desktop.yml) runs on pull requests, pushes to main and manual dispatch. Each job uses the same source SHA and uploads its tested directory as a tar archive to preserve permissions and symlinks. Download the corresponding Actions artifact and unzip it. The archive name includes the platform, architecture and source commit. The JSON manifest also records the source run, attempt and SHA-256. Check the archive before extracting it with `tar -xzf <archive>`. Use `shasum -a 256 -c <archive>.sha256` on macOS, `sha256sum -c <archive>.sha256` on Linux or compare `Get-FileHash <archive> -Algorithm SHA256` with the recorded digest on Windows.

The workflow requests 90 days of retention, subject to repository limits. Future releases must match the tag's commit to a successful run and promote all three archives from that run byte for byte with their checksums and provenance. Stop if any file expired, is missing or fails verification. Publishing is disabled.
