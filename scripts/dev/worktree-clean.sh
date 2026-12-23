#!/usr/bin/env bash
# Removes what a git worktree leaves outside git: its dev database, its data/ folder and its port slot.
#   worktree-clean.sh          this worktree's (run it before `git worktree remove`)
#   worktree-clean.sh --gone   those of worktrees whose folder no longer exists
# It can't reach the main checkout's data: it refuses to run there without --gone, and the worktrees'
# databases are in a container of their own.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/env.sh"
RT="$("$ROOT/scripts/dev/container.sh")"
PG=carrel-worktrees-pg

sql() { "$RT" exec "$PG" psql -U carrel -d carrel -v ON_ERROR_STOP=1 -qtAc "$1"; }
drop() {
  [[ "$1" == carrel_wt_* ]] || { echo "error: $1 is not a worktree's database" >&2; exit 1; }
  sql "drop database if exists \"$1\" with (force)"
  echo "Dropped database $1"
}
has_pg() {
  "$RT" container inspect "$PG" >/dev/null 2>&1 || return 1
  "$RT" start "$PG" >/dev/null
  for _ in $(seq 1 120); do
    "$RT" exec "$PG" pg_isready -h 127.0.0.1 -U carrel >/dev/null 2>&1 && return 0
    sleep 0.5
  done
  echo "error: $PG did not become ready" >&2
  exit 1
}

if [ "${1:-}" = --gone ]; then
  if has_pg; then
    while IFS='|' read -r name path; do
      [ -z "$path" ] || [ -d "$path" ] || drop "$name" </dev/null
    done < <(sql "select datname, shobj_description(oid, 'pg_database') from pg_database where datname like 'carrel\_wt\_%'")
  fi
  for f in "$CACHE"/worktrees/*; do
    [ ! -s "$f" ] || [ -d "$(cat "$f")" ] || { rm -f "$f"; echo "Freed port slot ${f##*/}"; }
  done
  exit 0
fi

[ -z "${1:-}" ] || { echo "usage: worktree-clean.sh [--gone]" >&2; exit 2; }
[ -n "$IS_WORKTREE" ] || { echo "error: this is the main checkout; its database and data/ are never removed" >&2; exit 1; }
for port in "$SERVER_PORT" "$WEB_PORT"; do
  if (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then
    echo "error: something is still running on port $port; stop it first" >&2
    exit 1
  fi
done
if has_pg; then drop "$DB_NAME"; fi
rm -rf -- "$ROOT/data"
"$ROOT/scripts/dev/emulator-lease.sh" release >/dev/null
rm -f "$CACHE/worktrees/$SLOT"
echo "Removed $ROOT/data and freed port slot $SLOT"
