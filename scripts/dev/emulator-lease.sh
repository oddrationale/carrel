#!/usr/bin/env bash
# The machine has one Android emulator, so one checkout uses it at a time. `mise run emulator` and
# `mise run emulator:ui` take the lease on their own and keep it; it runs out 20 minutes after its last use.
#   emulator-lease.sh take | release | status
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"
CACHE="${XDG_CACHE_HOME:-$HOME/.cache}/carrel"
LEASE="$CACHE/emulator-lease" MINUTES=20
mkdir -p "$CACHE"

# The lease is a file holding the checkout's path; its modification time is the last use.
if [ -e "$LEASE" ] && [ -n "$(find "$LEASE" -mmin "+$MINUTES")" ]; then rm -f "$LEASE"; fi
(set -o noclobber && [ "${1:-}" = take ] && echo "$ROOT" >"$LEASE") 2>/dev/null || true
owner="$(cat "$LEASE" 2>/dev/null || true)"

case "${1:-status}" in
  take)
    if [ "$owner" != "$ROOT" ]; then
      echo "The emulator is in use by ${owner:-another checkout}. It is free once that checkout runs" >&2
      echo "\`mise run emulator:release\` or hasn't used it for $MINUTES minutes. Do other work and try again." >&2
      exit 1
    fi
    touch "$LEASE"
    ;;
  release)
    if [ "$owner" = "$ROOT" ]; then rm -f "$LEASE"; owner=; fi
    echo "The emulator is ${owner:+in use by }${owner:-free}"
    ;;
  status) echo "${owner:-free}" ;;
  *) echo "usage: emulator-lease.sh take|release|status" >&2; exit 2 ;;
esac
