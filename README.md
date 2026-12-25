# ![Clawcut](docs/images/clawcut.svg)

**A local-first video editor for narrated software demos.** Cut screen recordings,
line up a voiceover and export an MP4 on your Mac. Edit by hand, ask OpenClaw
in the editor, or connect your own agent over MCP.

[Feature tour](FEATURES.md) · [Run the editor](#set-up-on-macos) · [Built-in agent](#openshell-setup) · [Connect via MCP](#connect-an-agent-via-mcp)

[![Clawcut showing the “Made in Clawcut” title card above a multitrack timeline, with project assets on the left and the Agent panel on the right](docs/images/clawcut-editor.webp)](FEATURES.md)

Clawcut started as a hackathon project. The Electron app targets Windows, Linux and macOS. So far, the desktop app has been tested only on macOS.

## Set up on macOS

Install [mise](https://mise.jdx.dev/) and FFmpeg, then launch the editor in development mode.

```sh
brew install mise ffmpeg
git clone https://github.com/nickytonline/clawcut.git
cd clawcut
./setup --dev
```

If mise asks you to trust the checkout, review [mise.toml](mise.toml), run
`mise trust` and retry. [Setup](setup) installs the pinned toolchain, prepares
the Python worker, runs `npm ci` and opens Electron. You can skip the OpenShell
prompt and use the timeline, export and local MCP without Docker or a model.

**Try it.** Press Space to play the starter project. Pause and press S to split
a clip, then ⌘Z to undo. Choose **File → New Project** to start your own.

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

| Running editor | MCP executable relative to the checkout |
| --- | --- |
| Development (`npm run dev`) | `out/clawcut-mcp` |
| Local production (`npm start`) | `out/production/Contents/Helpers/clawcut-mcp` |

**Review** is the default for edits. Local clients on your Mac account can
read filenames, titles and notes, and can create or open projects by path
without a prompt. Check what your client sends to its model provider.
[See client commands, tools and permissions](docs/editor-mcp.md).

## Development

After setup, run these commands from the repository root.

| Command | What it does |
| --- | --- |
| `mise exec -- npm run dev` | Launch Electron with hot reload. |
| `mise exec -- npm run build` | Build locally without launching. |
| `mise exec -- npm start` | Build and launch the production editor. |
| `mise exec -- npm test` | Run Vitest and Python tests. |
| `mise exec -- npm run check` | Check types, lint and formatting. |

Production builds require Docker, OpenShell and both sandbox images, even
if you edit manually. From a fresh checkout, run `./setup` to build and
launch or `./setup --no-launch` to build only. The app runs from the checkout.

[Editing guide](docs/editing.md) · [Troubleshooting](docs/troubleshooting.md) · [Contributing](CONTRIBUTING.md) · [Coding agents](AGENTS.md) · [MIT license](LICENSE)
