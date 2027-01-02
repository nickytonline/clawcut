# AT-SPI for a Blood desktop window

This Linux package lets a screen reader such as Orca find a Blood window, read controls, follow focus and request actions. It targets Blood **0.0.30**, which leaves its own Linux AT-SPI support off. The [example](example/src/main.blood) runs independently of the video editor. No changes to Blood or its cached packages are needed.

## Try the example

Use the Linux dependencies for Blood's `ui` renderer. On Ubuntu 24.04 install `build-essential pkg-config libatk1.0-dev libatk-bridge2.0-dev at-spi2-core` as well. From the `blood/` workspace:

```sh
blood pkg fetch
mkdir -p ../out/reader
sh pkg/atspi/build.sh ../out/reader
blood --frozen build reader_example.main -o ../out/reader/example
../out/reader/example
```

In a desktop session with Orca running, Tab to **Search**, enter some text, select part of it, then Tab to **Next page** and activate it. Check that the page number changes and the text stays intact.

## Use in another app

1. Copy this directory into `pkg/atspi/` in a Blood 0.0.30 workspace. Include `pkg/atspi` in the workspace. The example has a separate [manifest](example/package.blood); register it only if you want to build the example. The package uses `ui` and `ui.app` from the same Blood release as your app.
2. Add `Dep { name: "atspi", source: .Path { path: "../pkg/atspi" }, allow_ffi: true }` to your app's dependencies, adjusting the path relative to its manifest. Provide `atspi.Native` at the program entry point alongside `ui.WindowHost`.
3. For a single-window `ui.app.Runner`, open a reader with a public application name, defer `reader.close()` and call `reader.tick(mut runner, mut state, screen, handle)` after each successful `runner.next`. See the example for the two callback signatures. Keep the same handlers for ordinary input and accessible actions. If the host already reports `ui.CAP_A11Y`, use its built-in support.
4. Run `sh pkg/atspi/build.sh <executable-directory>` and distribute `libblood-atspi.so` beside the executable. Keep both in a trusted installation directory. The loader uses `/proc/self/exe`, ignores symlinks and never searches the working directory for the module. A missing module, missing ATK libraries, missing session bus or `NO_AT_BRIDGE` leaves the reader closed. `Reader.closed()` also gives the app an explicit opt-out.

### Lifetime and privacy

Use one reader on the UI thread. It owns the process's ATK root and drives the default GLib context. It cannot be combined with another in-process toolkit that owns ATK. `tick` sets the runner's idle wait to 16 ms and briefly reduces it to 1 ms during activity. A custom loop can call `poll(scene, focused)` instead and immediately route its optional `ui.Input` through that scene.

**The local accessibility bus can read labels and field values in the committed semantic tree.** Keep secrets out of it. Use stable, unique IDs for live controls. Before replacing a scene or reusing IDs for different records, close the reader, then open a new one. Closing clears outstanding actions, retires the old controls and removes their text and names. The application must validate actions again when handling them.

### Coverage and limits

- Publishes control names, roles, states, window-relative bounds, focus events, button activation, entry text, caret and selection. Blood's UTF-8 byte offsets are converted to character offsets.
- Targets one window. Screen coordinates assume a window origin of `(0, 0)`. There is no remote text editing, character geometry or automatic announcement of arbitrary live regions. ATK's bridge can acknowledge an action request even when the target refuses it; verify the state change.
- The `ui.engine.A11yNode` layout, roles and flag values are version-specific. Check them on each Blood upgrade. This library provides no browser, macOS or Windows adapter.

## Automated checks

After building the example, install `python3-gi gir1.2-atspi-2.0 dbus-daemon xvfb xauth xdotool`. Run from `blood/`:

```sh
blood --frozen test -k AT-SPI
dbus-run-session -- xvfb-run -a /usr/bin/python3 pkg/atspi/tests/example.py ../out/reader/example
gcc -Wall -Wextra -Wshadow -Werror -fsanitize=address,undefined -fno-omit-frame-pointer \
  pkg/atspi/tests/lifetime.c -o ../out/reader/lifetime $(pkg-config --cflags --libs atk atk-bridge-2.0)
dbus-run-session -- ../out/reader/lifetime
```

The private-bus test uses a real Linux window, independent AT-SPI client and X11 input. It checks registration, focus, Unicode selection, activation, the missing-module fallback, symlink rejection and `NO_AT_BRIDGE`. The C test retains old objects across replacement and checks that they lose their names, text and ability to act.

License: MIT. See [LICENSE](LICENSE).
