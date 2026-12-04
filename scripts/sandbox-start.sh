#!/usr/bin/env bash
# Start Quiet Web Notes on an instabox sandbox with a persistent vault.
set -euo pipefail
cd "$(dirname "$0")/.."

export NODE_ENV=production
export VAULT_PATH="${VAULT_PATH:-/data/workspace/mynotes-vault}"
export PORT="${PORT:-3000}"
export NOTES_PASSWORD="${NOTES_PASSWORD:-quietnotes}"

mkdir -p "$VAULT_PATH"
npm run build

fuser -k "${PORT}/tcp" 2>/dev/null || true
nohup npx tsx server/index.ts > /data/tmp/opencode/quiet-notes.log 2>&1 &
sleep 2

echo "Quiet Notes 已启动：http://127.0.0.1:${PORT}"
echo "仓库目录：${VAULT_PATH}"
echo "如需公网地址：instabox-port publish ${PORT}"
echo "日志：/data/tmp/opencode/quiet-notes.log"
