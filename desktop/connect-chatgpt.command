#!/bin/zsh -l
set -e
cd "${0:A:h:h}"
export CLAWCUT_LOG_LEVEL=info
if [[ ${1:-} == --debug ]]; then
  export CLAWCUT_LOG_LEVEL=debug
fi
if command -v mise >/dev/null; then
  exec mise exec -- npm run setup:chatgpt
fi
exec npm run setup:chatgpt
