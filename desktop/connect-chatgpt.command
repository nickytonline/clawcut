#!/bin/zsh -l
set -e
cd "${0:A:h:h}"
export CLAWCUT_LOG_LEVEL=info
if [[ ${1:-} == --debug ]]; then
  export CLAWCUT_LOG_LEVEL=debug
fi
# macOS login shells can put Homebrew ahead of mise again. Pin both the
# setup process and the node used by npm and its lifecycle scripts.
if command -v mise >/dev/null; then
  node_path=$(mise which node)
  export PATH="${node_path:h}:$PATH"
  exec "$node_path" desktop/install-openclaw.mjs --chatgpt-only
fi
exec node desktop/install-openclaw.mjs --chatgpt-only
