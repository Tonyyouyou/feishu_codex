#!/bin/zsh
set -euo pipefail
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

ROOT_DIR="${0:A:h}"
node "$ROOT_DIR/plugins/feishu-local/scripts/manager.mjs" validate
node "$ROOT_DIR/scripts/check-repo.mjs"
for test_file in manager-smoke.mjs overlay-sync.test.mjs repo-checks.test.mjs helper-scripts.test.mjs package.test.mjs claude-cli.test.mjs; do
  node "$ROOT_DIR/tests/$test_file"
done
echo "全部测试通过。"
