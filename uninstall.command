#!/bin/zsh
set -eu
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
ROOT="${0:A:h}"
exec node "$ROOT/plugins/feishu-local/scripts/manager.mjs" uninstall "$@"
