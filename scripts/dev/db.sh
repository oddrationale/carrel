#!/usr/bin/env bash
# This checkout's dev Postgres (pgvector) database, in a container; user and password "carrel".
#   db.sh up | down | reset | status | psql [psql options]
# The main checkout has a container to itself. Worktrees share one, with a database each (see env.sh).
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/env.sh"
RT="$("$ROOT/scripts/dev/container.sh")"
VOLUME="$DB_CONTAINER-data"
IMAGE=docker.io/pgvector/pgvector:pg17

sql() { "$RT" exec "$DB_CONTAINER" psql -U carrel -d carrel -v ON_ERROR_STOP=1 -qtAc "$1"; }

start() {
  local out
  if ! "$RT" container inspect "$DB_CONTAINER" >/dev/null 2>&1; then
    out="$("$RT" run -d --name "$DB_CONTAINER" -p "127.0.0.1:$DB_PORT:5432" -v "$VOLUME:/var/lib/postgresql/data" \
      -e POSTGRES_USER=carrel -e POSTGRES_PASSWORD=carrel -e POSTGRES_DB=carrel "$IMAGE" 2>&1)" ||
      # Another worktree may have created it at the same moment.
      "$RT" container inspect "$DB_CONTAINER" >/dev/null 2>&1 || { echo "$out" >&2; return 1; }
  fi
  "$RT" start "$DB_CONTAINER" >/dev/null
  # Over TCP: while the image sets itself up, Postgres listens on its socket only.
  for _ in $(seq 1 120); do
    "$RT" exec "$DB_CONTAINER" pg_isready -h 127.0.0.1 -U carrel -d carrel >/dev/null 2>&1 && return 0
    sleep 0.5
  done
  echo "error: Postgres did not become ready" >&2
  return 1
}

exists() { [ "$(sql "select 1 from pg_database where datname = '$DB_NAME'")" = 1 ]; }

create() {
  exists || sql "create database \"$DB_NAME\" template template0" || exists
  # The path tells `worktree:clean -- --gone` whether the worktree still exists.
  sql "comment on database \"$DB_NAME\" is '${ROOT//\'/\'\'}'"
}

case "${1:-up}" in
  up)
    start
    [ -z "$IS_WORKTREE" ] || create
    echo "Postgres is up: $DB_URL ($RT, $DB_CONTAINER)"
    ;;
  down)
    if [ -n "$IS_WORKTREE" ]; then
      others="$(sql "select count(distinct datname) from pg_stat_activity where datname like 'carrel\_wt\_%' and datname <> '$DB_NAME'" 2>/dev/null || echo 0)"
      if [ "$others" != 0 ]; then
        echo "Left $DB_CONTAINER running: $others other worktree(s) are using it"
        exit 0
      fi
    fi
    "$RT" stop "$DB_CONTAINER" >/dev/null 2>&1 || true
    echo "Postgres stopped"
    ;;
  reset)
    if [ -n "$IS_WORKTREE" ]; then
      start
      sql "drop database if exists \"$DB_NAME\" with (force)"
    else
      "$RT" rm -f "$DB_CONTAINER" >/dev/null 2>&1 || true
      "$RT" volume rm "$VOLUME" >/dev/null 2>&1 || true
    fi
    exec "$0" up
    ;;
  status) "$RT" ps -a --filter "name=$DB_CONTAINER" ;;
  psql)
    shift
    [ -t 0 ] && tty=-it || tty=-i
    exec "$RT" exec "$tty" "$DB_CONTAINER" psql -U carrel -d "$DB_NAME" "$@"
    ;;
  *) echo "usage: db.sh up|down|reset|status|psql" >&2; exit 2 ;;
esac
