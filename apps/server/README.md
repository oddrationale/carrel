# @carrel/server

Hono API + background worker for Carrel (one entry, role by argv: `server`, `worker`, or `all`).
Postgres via postgres-js, Drizzle migrations (run by the server on start; the worker waits), pg-boss jobs,
ts-fsrs for study, chokidar for watched folders, ffprobe/ffmpeg for audiobooks.

## Run locally

```sh
# Postgres 17 + pgvector on :55432 (db/user/password: carrel)
docker run -d --name carrel-dev-pg -e POSTGRES_USER=carrel -e POSTGRES_PASSWORD=carrel -e POSTGRES_DB=carrel \
  -p 55432:5432 pgvector/pgvector:pg17          # or: podman run ...

# A small public-domain library (3 Gutenberg EPUBs + the LibriVox Alice audiobook)
SAMPLES_SMALL=1 scripts/fetch-samples.sh data/sources

pnpm --filter @carrel/shared build
pnpm --filter @carrel/server dev        # server + worker on http://localhost:3000, reloads on change
# or, built:
pnpm --filter @carrel/server build && pnpm --filter @carrel/server start:all
```

`dev` and `start:all` read `apps/server/.env.local` (git-ignored), e.g.:

```
DATABASE_URL=postgres://carrel:carrel@localhost:55432/carrel
PUBLIC_URL=http://localhost:3000
LIBRARY_DIR=/abs/path/to/carrel/data/library
SOURCES_DIR=/abs/path/to/carrel/data/sources
```

Open http://localhost:3000, create the owner with the setup code the server prints (or `POST /api/v1/setup`); the sources folder is added and scanned
automatically. API docs: `GET /api/openapi.json`. The web app (`apps/web/dist`) and reader bundle
(`packages/reader/dist`) are served when built; missing builds show a placeholder page.

## Tests

```sh
pnpm --filter @carrel/server test
```

Unit tests (normalization/linking, FSRS wrapper, progress) plus an API smoke test against a throwaway
`pgvector/pgvector:pg17` container started with docker or podman on a free port
(or set `TEST_DATABASE_URL`). Needs `ffmpeg` on PATH.

## Migrations

Edit `src/db/schema.ts`, then `pnpm --filter @carrel/server db:generate` and commit `drizzle/`.

## Environment

See `/.env.example`. Defaults: `LIBRARY_DIR=/data/library`, `SOURCES_DIR=/data/sources`, `PORT=3000`,
`WEB_DIR=../web/dist` (or `/app/web`), `READER_DIR=../../packages/reader/dist` (or `/app/reader`).
