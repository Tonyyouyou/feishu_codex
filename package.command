#!/bin/zsh
set -euo pipefail
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

ROOT_DIR="${0:A:h}"
exec node "$ROOT_DIR/scripts/package.mjs" "$@"
