#!/bin/zsh -l
set -e
cd "${0:A:h:h}"
if command -v mise >/dev/null; then
  exec mise exec -- npm run setup:chatgpt
fi
exec npm run setup:chatgpt
