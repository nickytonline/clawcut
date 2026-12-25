# Native desktop builds

Use the [setup instructions](../README.md#desktop-setup) in a normal user account. Setup uses [mise.toml](../mise.toml) for Node, Python and Go, installs [Pillow](../requirements.txt) in the checkout's virtual environment and installs locked npm dependencies including Electron. Use an x64 or arm64 toolchain matching the host. Native CI covers Windows x64, Ubuntu x64 and macOS arm64. Other combinations need their own native checks.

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

Run `mise exec -- npm run build` with the previous copy of the app closed. This checks the media tools, builds the shared model, Go helper and renderer, and packages them with Electron and the Python worker. Build again to replace that platform's output. Launch with `mise exec -- npm start` to use the checkout's Python environment without rebuilding or starting Vite.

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

Pull requests to `main` require all nine platform jobs below and **All native desktop artifacts**. The existing Go helper, conversation regression and OpenShell isolation checks are also required.

| Native runner | Full Vitest and Python suites | Live Whisper | Desktop build and MCP |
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
