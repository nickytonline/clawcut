#!/bin/zsh -l
set -e
exec "${0:A:h}/connect-chatgpt.command" --debug
