# ![Clawcut](docs/images/clawcut.svg)

**A local-first video editor for narrated software demos on Windows, Linux and macOS.**
Cut screen recordings, line up a voiceover and export an MP4 on your computer. Edit by hand, ask OpenClaw
in the editor, or connect your own agent over MCP.

[Try the Blood editor](FEATURES.md#try-the-blood-editor) · [Port handoff](docs/blood-handoff.md) · [Desktop setup](#desktop-setup) · [Built-in agent](#openshell-setup) · [Connect via MCP](#connect-an-agent-via-mcp)

**Choose an editor.** Electron is the default. The [Blood preview](docs/desktop.md#blood-editor-preview) runs the window and MCP server from one native executable. Both read version 1 projects and can autosave. Use separate copies when comparing the same project in both windows.

After [desktop setup](#desktop-setup), run `mise run dev:electron` or `mise run dev:blood`. Each uses its own development profile. The [Blood watcher](docs/desktop.md#reload-the-blood-editor-on-save) also works without an Electron install.

To try the integration branch from source, run

```sh
git clone --branch feat/blood-integration https://github.com/nickytonline/clawcut.git
cd clawcut
```

For production projects, use the packaged Electron editor. It remains the reference for the port. The screenshots, demo and desktop setup below show that editor.

[![Clawcut showing the “Made in Clawcut” title card above a multitrack timeline, with project assets on the left and the Agent panel on the right](docs/images/clawcut-editor.webp)](FEATURES.md)

## Demo

[![Watch the Clawcut demo on YouTube](https://img.youtube.com/vi/niwyfcQ-nbk/maxresdefault.jpg)](https://youtu.be/niwyfcQ-nbk)

## Desktop setup

Install [mise](https://mise.jdx.dev/), FFmpeg, [Blood 0.0.30](https://github.com/anomalyco/blood/releases/tag/v0.0.30) and [LLVM with WebAssembly support](docs/desktop.md#toolchain). Use a normal desktop session and a native shell. On Windows, use PowerShell without WSL.

| Platform | Prerequisites |
| --- | --- |
| Windows | Run `winget install jdx.mise` and `winget install Gyan.FFmpeg`, then reopen PowerShell. |
| Ubuntu 24.04 | Install mise and run `sudo apt install ffmpeg libgtk-3-0t64 libnss3 libasound2t64`. Check [AppArmor permissions](docs/desktop.md#ubuntu-sandbox) before launching. |
| macOS | Run `brew install mise ffmpeg`. Install Xcode command line tools for signing local builds. |

From the checkout above, review [mise.toml](mise.toml) before trusting it.

```sh
mise trust
cd blood
blood pkg fetch
cd ..
```

If Windows blocks scripts, review [setup.ps1](setup.ps1) and follow the [PowerShell execution policy guidance](docs/troubleshooting.md#powershell-blocks-setup).

Run `.\setup.ps1 -Dev` in [PowerShell](setup.ps1) or `./setup --dev` in a [macOS or Linux shell](setup). Setup installs the pinned runtimes, prepares a Python virtual environment with Pillow, runs `npm ci`, downloads Electron and opens the editor. Use `-InstallOnly` or `--install-only` to stop before launch. Quit Electron to stop the development server.

Timeline editing, preview, export and local MCP work without Docker, OpenShell or an AI model.

**Try it.** Press Space to play the starter project. Pause and press S to split
a clip, then Ctrl+Z or ⌘Z to undo. Choose **File → New Project** to start your own.

## OpenShell setup

In the Blood preview, [enable the local Agent at launch](docs/desktop.md#ask-openclaw-from-the-native-panel). For Electron, follow these steps:

To use the built-in **OpenClaw** agent, start Docker and [Ollama](https://ollama.com/).
If you skipped agent setup, quit the editor and run these commands from the checkout.
Already set up OpenShell? Skip the first command.

```sh
mise exec -- npm run setup:openclaw
ollama pull qwen2.5:7b
mise exec -- npm run dev
```

On Apple Silicon, setup can install NVIDIA OpenShell and start its gateway
as a Homebrew service. It builds both sandbox images. Open a saved project,
choose your local model in **Agent** and ask *“What’s on my timeline?”*
See [OpenShell setup and model options](docs/openclaw.md#openshell-setup) for details.

## Connect an agent via MCP

For Blood, [launch with `--connect`](docs/desktop.md#verify-the-native-client) and use the private command printed for that window. For Electron:

1. Open a saved project and choose **MCP → Connect an agent**. Skip this section for the built-in Agent.
2. Pick your client, such as Codex or Claude Code. Run the copied command or merge the configuration into your client settings.
3. Leave Clawcut open. Start a new client session and ask *“Describe my Clawcut timeline without changing it.”*

The dialog supplies the absolute path for the running build. If you switch
builds, update your client’s command and reconnect.

See [helper locations](docs/desktop.md#build-and-launch) for packaged builds.

**Review** is the default for edits. Local clients under your OS account can
read filenames, titles and notes, and can create or open projects by path
without a prompt. Check what your client sends to its model provider.
[See client commands, tools and permissions](docs/editor-mcp.md).

## Development

After setup, run these commands from the repository root. The [native window build and smoke test](docs/desktop.md#run-a-disposable-sample) are separate.

| Command | What it does |
| --- | --- |
| `mise exec -- npm run build:model` | Build the Blood engine, preview worker and shared model for both editors. |
| `mise run dev:electron` | Launch Electron with a separate development profile. |
| `mise run dev:blood` | Launch Blood with reload on save. Also available as `mise run dev`. |
| `mise exec -- npm run dev` | Launch Electron with the usual development settings. |
| `mise exec -- npm run build` | Package Electron with the production Vite bundle and MCP adapter. |
| `mise exec -- npm start` | Launch the existing Electron build without a Vite dev server or a rebuild. |
| `mise exec -- npm test` | Run Blood, Vitest and Python tests. |
| `mise exec -- npm run check` | Check types, lint and formatting. |

See [desktop builds](docs/desktop.md) for output locations, runtime dependencies and downloadable CI artifacts.

[Editing guide](docs/editing.md) · [Troubleshooting](docs/troubleshooting.md) · [Contributing](CONTRIBUTING.md) · [Coding agents](AGENTS.md) · [MIT license](LICENSE)
