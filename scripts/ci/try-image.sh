#!/usr/bin/env bash
# Start a server and a worker from a freshly built image against an empty database, and check that they
# come up and that the tools the image brings are there.
#   try-image.sh <image>
set -euo pipefail
image="$1"
run="$("$(dirname "${BASH_SOURCE[0]}")/../dev/container.sh")"
name="carrel-try-$$"
cleanup() {
  status=$?
  if [ "$status" != 0 ]; then
    for part in server worker; do echo "--- $part"; "$run" logs "$name-$part" 2>&1 | tail -40 || true; done
  fi
  "$run" rm -f -v "$name-server" "$name-worker" "$name-db" >/dev/null 2>&1 || true
  "$run" network rm "$name" >/dev/null 2>&1 || true
}
trap cleanup EXIT

"$run" run --rm "$image" sh -ec 'node --version; pg_dump --version; ffmpeg -version | head -1; ffprobe -version | head -1'

postgres="$(sed -n 's/^ *image: *\(pgvector[^ ]*\).*/\1/p' "$(dirname "${BASH_SOURCE[0]}")/../../docker-compose.yml")"
"$run" network create "$name" >/dev/null
"$run" run -d --name "$name-db" --network "$name" -e POSTGRES_USER=carrel -e POSTGRES_PASSWORD=try \
  -e POSTGRES_DB=carrel "docker.io/$postgres" >/dev/null

# Wait up to a minute for a command to succeed.
wait_for() {
  local what="$1"
  shift
  for _ in $(seq 60); do "$@" >/dev/null 2>&1 && { echo "$what: up"; return; }; sleep 1; done
  echo "error: $what didn't come up" >&2
  return 1
}
# Over TCP: while it sets itself up, Postgres listens on its socket only.
wait_for database "$run" exec "$name-db" pg_isready -h 127.0.0.1 -U carrel

start() {
  "$run" run -d --name "$name-$1" --network "$name" \
    -e DATABASE_URL="postgres://carrel:try@$name-db:5432/carrel" -e PUBLIC_URL=http://localhost:3000 \
    -e SESSION_SECRET=only-for-trying-the-image-0123456789 "$image" node apps/server/dist/index.js "$1" >/dev/null
}
start server
wait_for server "$run" exec "$name-server" node -e \
  "fetch('http://127.0.0.1:3000/healthz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
"$run" exec "$name-server" node -e "
  fetch('http://127.0.0.1:3000/').then(async (r) => {
    if (!r.ok || !(await r.text()).includes('<script')) throw new Error('no web app at /');
    console.log('web app: served');
  })"
start worker
sleep 5
[ "$("$run" inspect -f '{{.State.Running}}' "$name-worker")" = true ] || { echo "error: the worker stopped" >&2; exit 1; }
echo "worker: up"
