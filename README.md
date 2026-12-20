# Carrel

A self-hosted library for your ebooks and audiobooks.

Carrel is free and open source (MIT). It imports your ebooks and audiobooks from folders you choose,
links the ebook and audiobook of the same book, and gives you a reader, a player and spaced-repetition
flashcards on the web and on Android.

Status: first build (Phase 1 + Study). See `docs/BUILD-PLAN.md`, `docs/tech-design.md` and `docs/design/`.

## Development

Prerequisites: **[mise](https://mise.jdx.dev)** and a container runtime, **Docker or Podman**
(for the dev database and the tests). On Omarchy both are already installed; rootless Podman works
without sudo, and Docker works once you've opted in to sudoless Docker. mise installs everything else:
Node, pnpm, JDK 21, the Android SDK, ffmpeg and Python.

```sh
mise trust && mise install   # tools from mise.toml
mise run setup               # JS deps, test browser, Android SDK packages (one time, ~3 GB)
mise run samples             # optional: a small public-domain library in data/sources
mise run dev                 # Postgres container + server and worker on http://localhost:3000
mise run dev:web             # optional: Vite dev server for the web app with hot reload
```

`mise tasks` lists the rest: `build`, `typecheck`, `test`, `image`, `apk` (signed APK in `dist-apk/`),
`emulator`, `db:reset`, `db:psql`. The scripts use Docker when it works without sudo and Podman
otherwise; set `CONTAINER_RUNTIME` to choose.

The APK is signed with a key kept outside the repo in `~/.config/carrel/` (created on the first
`mise run apk`). Copy that folder to any machine you build releases on: Android only installs an update
signed with the same key.

Deployment: see `docs/DEPLOY.md`.
