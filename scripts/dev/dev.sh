#!/usr/bin/env bash
# Runs the dev server (server + worker) or the web app's dev server on this checkout's own ports.
#   dev.sh server | web [vite options]
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/env.sh"
print_env
case "${1:-}" in
  server)
    mkdir -p "$ROOT/data/library" "$ROOT/data/sources"
    export DATABASE_URL="$DB_URL" PUBLIC_URL="http://localhost:$SERVER_PORT" PORT="$SERVER_PORT"
    export SESSION_SECRET=dev-only-not-secret LIBRARY_DIR="$ROOT/data/library" SOURCES_DIR="$ROOT/data/sources"
    [ -z "$IS_WORKTREE" ] || export AGENT_PORT
    cd "$ROOT/apps/server"
    exec pnpm dev
    ;;
  web)
    shift
    export CARREL_SERVER="${CARREL_SERVER:-http://localhost:$SERVER_PORT}"
    cd "$ROOT/apps/web"
    # In a worktree, fail rather than move to another port than the one printed above.
    [ -z "$IS_WORKTREE" ] || set -- --port "$WEB_PORT" --strictPort "$@"
    exec pnpm dev "$@"
    ;;
  *) echo "usage: dev.sh server|web" >&2; exit 2 ;;
esac
