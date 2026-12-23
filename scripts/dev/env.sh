# Sourced by the dev scripts: which ports and database this checkout uses.
#
# The main checkout (and any plain clone) keeps server 3000, web 5173 and its own Postgres container,
# carrel-dev-pg on 55432. A linked git worktree gets a slot from 1 to 99, picked from its path, so its
# ports are 4000 + 10 x slot (server), +1 (web), +2 (librarian) and +3 (Metro), and a database of its own
# in a second container that all worktrees share, carrel-worktrees-pg on 55431.
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"
CACHE="${XDG_CACHE_HOME:-$HOME/.cache}/carrel" # per machine: port slots, the emulator's lease, test books

# In a linked worktree .git is a file; in the main checkout it is a folder.
is_worktree() { [ -f "$ROOT/.git" ]; }

# Claims this path's slot, or the next free one. A slot is a file holding the worktree's path; creating
# it with noclobber is atomic, and one whose worktree is gone can be taken over.
claim_slot() {
  local first=$(($1 % 99)) n slot file
  mkdir -p "$CACHE/worktrees"
  file="$(grep -lxF -- "$ROOT" "$CACHE"/worktrees/* 2>/dev/null | head -1)" || true
  if [ -n "$file" ]; then
    SLOT="${file##*/}"
    return
  fi
  for ((n = 0; n < 99; n++)); do
    slot=$(((first + n) % 99 + 1))
    file="$CACHE/worktrees/$slot"
    if [ -s "$file" ] && [ ! -d "$(cat "$file")" ]; then rm -f "$file"; fi
    if (set -o noclobber && echo "$ROOT" >"$file") 2>/dev/null; then
      SLOT="$slot"
      return
    fi
  done
  echo "error: all 99 worktree port slots are taken ($CACHE/worktrees)" >&2
  return 1
}

if is_worktree; then
  IS_WORKTREE=1
  HASH="$(printf %s "$ROOT" | cksum | cut -d' ' -f1)"
  claim_slot "$HASH"
  SERVER_PORT=$((4000 + SLOT * 10))
  WEB_PORT=$((SERVER_PORT + 1)) AGENT_PORT=$((SERVER_PORT + 2)) METRO_PORT=$((SERVER_PORT + 3))
  DB_CONTAINER=carrel-worktrees-pg DB_PORT=55431
  DB_NAME="carrel_wt_$(basename "$ROOT" | tr 'A-Z' 'a-z' | tr -c 'a-z0-9\n' _ | cut -c1-40)_$HASH"
else
  IS_WORKTREE=
  SERVER_PORT=3000 WEB_PORT=5173 AGENT_PORT="${AGENT_PORT:-3100}" METRO_PORT=8081
  DB_CONTAINER=carrel-dev-pg DB_PORT="${CARREL_DB_PORT:-55432}" DB_NAME=carrel
fi
DB_URL="postgres://carrel:carrel@localhost:$DB_PORT/$DB_NAME"

print_env() {
  echo "Checkout:  $ROOT ($([ -n "$IS_WORKTREE" ] && echo "worktree, slot $SLOT" || echo "main checkout"))"
  echo "Server:    http://localhost:$SERVER_PORT   (mise run dev; from the emulator http://10.0.2.2:$SERVER_PORT)"
  echo "Web app:   http://localhost:$WEB_PORT   (mise run dev:web)"
  echo "Database:  $DB_URL   ($DB_CONTAINER)"
  echo "Data:      $ROOT/data"
}
