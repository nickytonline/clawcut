#!/bin/zsh -f
set -eu
# This launcher is copied into a private, single-use directory in the app's HOME.
dir=${0:A:h}
[[ ${dir:t} == .clawcut-login-* ]] || exit 1
target=$(<"$dir/target")
export CLAWCUT_SIGN_IN_HOME=${dir:h}
/bin/rm -- "$dir/target" "${0:A}"
/bin/rmdir "$dir"
exec "$target"
