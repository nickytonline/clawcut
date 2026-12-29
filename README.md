# ![Clawcut](docs/images/clawcut.svg)

**A local-first video editor for narrated software demos on Windows, Linux and macOS.**
Cut screen recordings, line up a voiceover and export an MP4 on your computer. Edit by hand, ask OpenClaw
in the editor, or connect your own agent over MCP.

[Feature tour](FEATURES.md) · [Run the editor](#desktop-setup) · [Built-in agent](#openshell-setup) · [Connect via MCP](#connect-an-agent-via-mcp)

[![Clawcut showing the “Made in Clawcut” title card above a multitrack timeline, with project assets on the left and the Agent panel on the right](docs/images/clawcut-editor.webp)](FEATURES.md)

## Demo

[![Watch the Clawcut demo on YouTube](https://img.youtube.com/vi/niwyfcQ-nbk/maxresdefault.jpg)](https://youtu.be/niwyfcQ-nbk)

## Desktop setup

Install [mise](https://mise.jdx.dev/), FFmpeg, [Blood 0.0.25](https://github.com/anomalyco/blood/releases/tag/v0.0.25) and [LLVM with WebAssembly support](docs/desktop.md#toolchain). Use a normal desktop session and a native shell. On Windows, use PowerShell without WSL.

| Platform | Prerequisites |
| --- | --- |
| Windows | Run `winget install jdx.mise` and `winget install Gyan.FFmpeg`, then reopen PowerShell. |
| Ubuntu 24.04 | Install mise and run `sudo apt install ffmpeg libgtk-3-0t64 libnss3 libasound2t64`. Check [AppArmor permissions](docs/desktop.md#ubuntu-sandbox) before launching. |
| macOS | Run `brew install mise ffmpeg`. Install Xcode command line tools for signing local builds. |

Clone the repository and review [mise.toml](mise.toml) before trusting it.

```sh
git clone https://github.com/nickytonline/clawcut.git
cd clawcut
mise trust
cd blood
blood pkg fetch
cd ..
```

To try the separate native window with a synthetic project, follow the [Blood editor preview](docs/desktop.md#blood-editor-preview).

If Windows blocks scripts, review [setup.ps1](setup.ps1) and follow the [PowerShell execution policy guidance](docs/troubleshooting.md#powershell-blocks-setup).

Run `.\setup.ps1 -Dev` in [PowerShell](setup.ps1) or `./setup --dev` in a [macOS or Linux shell](setup). Setup installs the pinned runtimes, prepares a Python virtual environment with Pillow, runs `npm ci`, downloads Electron and opens the editor. Use `-InstallOnly` or `--install-only` to stop before launch. Quit Electron to stop the development server.

Timeline editing, preview, export and local MCP work without Docker, OpenShell or an AI model.

**Try it.** Press Space to play the starter project. Pause and press S to split
a clip, then Ctrl+Z or ⌘Z to undo. Choose **File → New Project** to start your own.

## OpenShell setup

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

After setup, run these commands from the repository root.

| Command | What it does |
| --- | --- |
| `mise exec -- npm run dev` | Launch Electron with hot reload. |
| `mise exec -- npm run build` | Package the native app with the production Vite bundle. |
| `mise exec -- npm start` | Launch the existing build without a Vite dev server or a rebuild. |
| `mise exec -- npm test` | Run Vitest and Python tests. |
| `mise exec -- npm run check` | Check types, lint and formatting. |

See [desktop builds](docs/desktop.md) for output locations, runtime dependencies and downloadable CI artifacts.

[Editing guide](docs/editing.md) · [Troubleshooting](docs/troubleshooting.md) · [Contributing](CONTRIBUTING.md) · [Coding agents](AGENTS.md) · [MIT license](LICENSE)
