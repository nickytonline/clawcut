#!/bin/sh
# Linux only. Put the optional bridge beside the executable, even when
# rebuilding a package that's in use by a running process.
set -eu
out=${1:?pass the executable directory}
src=$(dirname "$0")
flags=$(pkg-config --cflags --libs atk atk-bridge-2.0)
temp=$(mktemp "$out/.atspi.XXXXXXXX")
trap 'rm -f "$temp"' EXIT
set -f
${CC:-cc} -Os -shared -fPIC -Wall -Wextra -Wshadow -Werror -Wl,-z,defs \
    "$src/bridge.c" -o "$temp" $flags
chmod 755 "$temp"
mv -f "$temp" "$out/libblood-atspi.so"
