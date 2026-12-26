#!/bin/zsh -f
set -e
cd "${0:A:h:h}"
provider=--chatgpt-only
if [[ ${1:-} == --copilot ]]; then
  provider=--copilot-only
fi
export CLAWCUT_LOG_LEVEL=info
if [[ ${1:-} == --debug ]]; then
  export CLAWCUT_LOG_LEVEL=debug
fi
# macOS login shells can put Homebrew ahead of mise again. Pin both the
# setup process and the node used by npm and its lifecycle scripts.
node_path=node
if command -v mise >/dev/null; then
  node_path=$(mise which node)
  export PATH="${node_path:h}:$PATH"
fi
# Resolve the installed toolchain in Terminal's home before switching profiles.
if [[ -n ${CLAWCUT_SIGN_IN_HOME:-} ]]; then
  export HOME="$CLAWCUT_SIGN_IN_HOME"
fi
exec "$node_path" desktop/install-openclaw.mjs "$provider"
