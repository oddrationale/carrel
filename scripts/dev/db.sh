#!/usr/bin/env bash
# Local dev Postgres (pgvector) in a container: carrel-dev-pg on localhost:55432, user/password/db "carrel".
#   db.sh up | down | reset | status | psql
set -euo pipefail
RT="$("$(dirname "${BASH_SOURCE[0]}")/container.sh")"
NAME=carrel-dev-pg VOLUME=carrel-dev-pg-data PORT="${CARREL_DB_PORT:-55432}"
IMAGE=docker.io/pgvector/pgvector:pg17

ready() {
  for _ in $(seq 1 60); do
    "$RT" exec "$NAME" pg_isready -U carrel -d carrel >/dev/null 2>&1 && return 0
    sleep 1
  done
  echo "error: Postgres did not become ready" >&2; return 1
}

case "${1:-up}" in
  up)
    if "$RT" container inspect "$NAME" >/dev/null 2>&1; then
      "$RT" start "$NAME" >/dev/null
    else
      "$RT" run -d --name "$NAME" -p "127.0.0.1:$PORT:5432" -v "$VOLUME:/var/lib/postgresql/data" \
        -e POSTGRES_USER=carrel -e POSTGRES_PASSWORD=carrel -e POSTGRES_DB=carrel "$IMAGE" >/dev/null
    fi
    ready && echo "Postgres is up on localhost:$PORT ($RT)"
    ;;
  down) "$RT" stop "$NAME" >/dev/null 2>&1 || true; echo "Postgres stopped" ;;
  reset)
    "$RT" rm -f "$NAME" >/dev/null 2>&1 || true
    "$RT" volume rm "$VOLUME" >/dev/null 2>&1 || true
    exec "$0" up
    ;;
  status) "$RT" ps -a --filter "name=$NAME" ;;
  psql) exec "$RT" exec -it "$NAME" psql -U carrel -d carrel ;;
  *) echo "usage: db.sh up|down|reset|status|psql" >&2; exit 2 ;;
esac
