#!/bin/zsh
set -eu
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
ROOT="${0:A:h}"
if ! command -v node >/dev/null 2>&1; then
  echo "需要 Node.js 18 或更高版本。安装后重新运行此文件。" >&2
  exit 1
fi
exec node "$ROOT/plugins/feishu-local/scripts/manager.mjs" install "$@"
