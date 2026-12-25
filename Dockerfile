# syntax=docker/dockerfile:1
# Carrel: one image for the server and the worker (role chosen by argv).
#   docker build -t carrel .
#   docker run ... carrel                       -> server (port 3000)
#   docker run ... carrel node apps/server/dist/index.js worker

# Kept up to date by Dependabot, within Node 24 (.github/dependabot.yml).
ARG NODE_IMAGE=node:24.24.0-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202

# ---------------------------------------------------------------- build
FROM ${NODE_IMAGE} AS build
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=1
WORKDIR /src

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
# pnpm version from "packageManager" in package.json
RUN npm install -g --no-fund --no-audit "$(node -p "require('./package.json').packageManager")" \
 && pnpm config set store-dir /pnpm/store
# The dependencies before the source, so that a change of the source leaves them in the build cache.
COPY --parents apps/*/package.json packages/*/package.json ./
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    filters='--filter @carrel/server... --filter @carrel/client...'; \
    [ -f apps/web/package.json ] && filters="$filters --filter @carrel/web..."; \
    [ -f packages/reader/package.json ] && filters="$filters --filter @carrel/reader..."; \
    pnpm install --frozen-lockfile $filters
COPY tsconfig.base.json vite.config.ts ./
COPY apps ./apps
COPY packages ./packages

# Vite+ (`vp run`, from the vite-plus devDependency) builds the server, the web app and the reader
# bundle with their workspace dependencies first (shared -> client -> server/web, reader -> web).
RUN filters='--filter @carrel/server...'; \
    [ -f packages/reader/package.json ] && filters="$filters --filter @carrel/reader..."; \
    [ -f apps/web/package.json ] && filters="$filters --filter @carrel/web..."; \
    pnpm exec vp run --fail-if-no-match $filters build

# Self-contained server with production dependencies only; static files staged (empty when not built).
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm --filter @carrel/server deploy --prod /out/server \
 && rm -f /out/server/pnpm-lock.yaml /out/server/pnpm-workspace.yaml \
 && mkdir -p /out/web /out/reader \
 && if [ -d apps/web/dist ]; then cp -r apps/web/dist/. /out/web/; fi \
 && if [ -d packages/reader/dist ]; then cp -r packages/reader/dist/. /out/reader/; fi

# ---------------------------------------------------------------- runtime
FROM ${NODE_IMAGE} AS runtime
LABEL org.opencontainers.image.source="https://github.com/oddrationale/carrel" \
      org.opencontainers.image.licenses="MIT"
# Postgres client tools for backups (pg_dump, pg_restore, psql) from the PostgreSQL apt repository:
# Debian's own are older than the pg17 database and can't dump it. PG_MAJOR must match the database.
ARG PG_MAJOR=17
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg curl ca-certificates \
 && install -d /usr/share/postgresql-common/pgdg \
 && curl -fsSL -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc https://www.postgresql.org/media/keys/ACCC4CF8.asc \
 && . /etc/os-release \
 && echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt ${VERSION_CODENAME}-pgdg main" > /etc/apt/sources.list.d/pgdg.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends postgresql-client-${PG_MAJOR} \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /data/library /data/sources \
 && chown -R node:node /data
# The release this source comes from, or what the release workflow sets; shown by GET /api/v1/status.
# x-release-please-start-version
ARG CARREL_VERSION=0.20.3
# x-release-please-end
ENV NODE_ENV=production \
    CARREL_VERSION=${CARREL_VERSION} \
    PORT=3000 \
    LIBRARY_DIR=/data/library \
    SOURCES_DIR=/data/sources \
    WEB_DIR=/app/web \
    READER_DIR=/app/reader
WORKDIR /app
COPY --from=build /out/server ./apps/server
COPY --from=build /out/web ./web
COPY --from=build /out/reader ./reader
COPY scripts ./scripts
# Skills the MCP server offers to agents (SKILLS_DIR to use others)
COPY skills ./skills
USER node
EXPOSE 3000
VOLUME ["/data/library"]
CMD ["node","apps/server/dist/index.js","server"]
