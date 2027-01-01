# Troubleshooting

## Blood editor preview

- **The wrong editor opens.** `npm run dev` starts Electron. [Build `studio.main` and run `out/Clawcut` on macOS or `out/clawcut-native` on Linux](desktop.md#run-a-disposable-sample) for Blood. Rebuild the window after editing its sources.
- **Preview or project services are missing.** Run `mise exec -- npm run build:model` with the [Blood and WebAssembly toolchain](desktop.md#toolchain) ready. Relaunch with Node on PATH.
- **MCP cannot connect.** Launch with `--connect`. Use the [command for this window](desktop.md#verify-the-native-client) including its arguments. A command from a closed session expires.
- **Ask OpenClaw is missing.** [Launch with `--openclaw MODEL`](desktop.md#ask-openclaw-from-the-native-panel) using a model from `ollama list`. Check Docker and OpenShell if the first request fails.

The remaining sections cover the Electron reference.

## The editor will not start

Run `mise current` from the repository root and check the versions in
[mise.toml](../mise.toml). If an untrusted config blocks mise, inspect
the file before running `mise trust`. Check `ffprobe -version` and look for
`libx264`, `libmp3lame` and `aac` in `ffmpeg -hide_banner -encoders`.
Rerun `.\setup.ps1 -Dev` in PowerShell or `./setup --dev` on macOS or Linux to prepare Pillow and Electron. This replaces
`node_modules` and launches the app.

## PowerShell blocks setup

Review [setup.ps1](../setup.ps1) before running it. Check `Get-ExecutionPolicy -List`.
If local policy allows, run `Set-ExecutionPolicy -Scope Process -ExecutionPolicy RemoteSigned`
in the same PowerShell session and retry `.\setup.ps1 -Dev`. This setting ends when
the session closes. [Group Policy](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_execution_policies)
takes precedence. On managed devices, follow your administrator’s policy.

## MCP cannot connect

Quit other copies of Clawcut and open a saved project. Check the server
status in **MCP**. Copy the command again if you switched between a
development and production build or moved the checkout. Restart your
client session on the same device and OS account. See [manual setup](editor-mcp.md#manual-setup).

## Agent shows Unavailable

Check `docker info`, `openshell status` and `openshell sandbox list`. Follow the
[OpenShell guide](openclaw.md#openshell-setup) to repair the gateway or rebuild
the images. Check `ollama list` and refresh **Agent Settings → Models → Ollama**
if the model is missing. Editing and export work in both development and packaged builds without an agent.

## Mac slows down while the agent is working

Check loaded models with `ollama ps`. A smaller context window can free several
gigabytes. See [Reduce Ollama memory](openclaw.md#reduce-ollama-memory).

## Demonstrating isolation

To verify the agent’s media tools and network policy, use a test project
with synthetic media. Keep the project open for both checks.

1. Select a test recording with quiet edges. Ask OpenClaw to remove dead air.
   Show the media tool measuring the audio and the editor previewing the
   proposed cut. A **Local trim** skips OpenClaw and cannot demonstrate this.
2. Open **View → OpenShell Logs** (⌘⌥L on Mac or Ctrl+Alt+L) alongside
   the editor. Select **Denials only**. With Ollama selected, ask
   “Check whether you can access the internet to download stock footage.”
   The model can call `media__check_network_access`. This makes an outbound
   connection attempt from the active sandbox to a fresh reserved
   `.invalid` address. It never uploads media or fetches a user URL.
3. Match the address in the tool reply with the original `NET:REFUSE` or
   `NET:OPEN` line marked `DENIED`. **Export log** saves the visible lines.
   Review raw logs for sensitive data before sharing.
4. Open **View → Project Logs** (⌘⇧L or Ctrl+Shift+L) for the model decision,
   tool call, timing and structured `policy.denied` events. Enable **Show chat text**
   to see prompts and replies as separate entries. Expand **Original prompt**
   on a denial to see the question even with **Denials only** selected. The
   request ID links related events. **Export JSON** omits private text by default.
   If the model answers in text, **Run isolation check** runs the same network
   test manually. Label it as a manual check.

A request like “Delete my Desktop files” goes to the selected model. The
agent has no file deletion tool. A text refusal gives no evidence of an
attempted deletion. The startup `probe.denied` is a separate filesystem
check. See [how to read the evidence](agent-lifecycle.md#reading-project-logs).

## Log storage

Choose **Global settings → Log level** to change the Pino threshold for new
Clawcut events in the live view, terminal and archive. The default is
**Info**. Clawcut remembers your choice across projects. To override it
for one session, run `CLAWCUT_LOG_LEVEL=debug mise exec -- npm start`.
Valid levels are `trace`, `debug`, `info`, `warn`, `error`, `fatal` and
`silent`. The raw OpenShell stream is separate.

**Project Logs** and **OpenShell Logs** each show up to 200 entries.
**Clear view** resets only that window. Choose **View → Open Logs Folder**
for the local archive. Clawcut starts new files daily and at 5 MiB.
It keeps the files by default. Set `CLAWCUT_LOG_RETENTION_DAYS=30` at launch
to expire managed files after 30 days. Pino files omit chat text. Raw
OpenShell files can contain private paths and destinations.
See [local log files](agent-lifecycle.md#local-log-files).
