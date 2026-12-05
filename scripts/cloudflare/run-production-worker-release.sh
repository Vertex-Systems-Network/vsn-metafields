#!/usr/bin/env bash
set -euo pipefail
[[ $# == 2 && "$1" =~ ^[0-9a-f]{40}$ ]] || { echo "Exact served SHA and operation required." >&2; exit 1; }
case "$2" in audit-snapshot|audit-verify|refresh) ;; *) exit 1 ;; esac
# Invocation-local flags: do not enable production SDK hooks during build/CLI.
APP_ENV=production VSN_DB_TARGET=neon VSN_COORDINATED_OFFLINE_AUTH=1 \
  VSN_PRODUCTION_WORKER_AUDIT=1 VSN_PRODUCTION_WORKER_REFRESH=1 APP_COMMIT_SHA="$1" \
  node scripts/cloudflare/production-worker-release.mjs "$2"
