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
Node, pnpm, [Vite+](https://viteplus.dev) (`vp`), JDK 21, the Android SDK, ffmpeg and Python.

```sh
mise trust && mise install   # tools from mise.toml
mise run setup               # JS deps, test browser, Android SDK packages (one time, ~3 GB)
mise run samples             # optional: a small public-domain library in data/sources
mise run dev                 # Postgres container + server and worker on http://localhost:3000
mise run dev:web             # optional: Vite dev server for the web app with hot reload
```

`mise tasks` lists the rest: `check`, `build`, `typecheck`, `test`, `image`, `apk` (signed APK in
`dist-apk/`), `apk:eas`, `update`, `emulator`, `db:reset`, `db:psql`. The scripts use Docker when it works without sudo and
Podman otherwise; set `CONTAINER_RUNTIME` to choose.

The JS toolchain is Vite+ (`vp`, pinned in `mise.toml` and as the root `vite-plus` devDependency);
mise keeps managing Node and pnpm. Workspace format and lint settings live in the root
`vite.config.ts`.

```sh
mise run check               # format check, lint and type-check everything in one pass (vp check)
mise run check --fix         # ...and fix what can be fixed; or `mise run fmt` / `mise run lint`
mise run build               # build all packages and apps, dependencies first (vp run, cached)
mise run typecheck           # tsc in every package
mise run test                # server tests (start a throwaway Postgres container) and reader tests
```

`vp run <script>` runs a package.json script with Vite+'s task runner: from the root, `vp run -r build`
runs it in every package in dependency order, `vp run --filter @carrel/web build` in one. The Android
app builds with Expo/Metro (`mise run apk`), not Vite+, but `vp check` covers it.

The APK is signed with a key kept outside the repo in `~/.config/carrel/` (created on the first
`mise run apk`). Copy that folder to any machine you build releases on: Android only installs an update
signed with the same key.

Releases of the Android app go through Expo's services (EAS project `@oddrationale/carrel`, eas-cli
pinned in `mise.toml`). They need an Expo access token in `~/.config/carrel/expo.token` (chmod 600) or
`EXPO_TOKEN`:

```sh
mise run apk:eas                          # build the signed APK on Expo Build -> dist-apk/carrel-<version>-eas.apk
mise run update -- "Fix the reader font"  # ship JS/asset changes over the air to installed production builds
mise run apk                              # fallback: the same signed APK, built locally (no Expo account needed)
```

EAS signs with the same release key (uploaded as the project's Android credential), so EAS and local
APKs install over each other. Updates only reach builds with the same native fingerprint: anything that
changes native code or `app.config.ts` needs a new APK (bump `version` and `versionCode`). See
`docs/DEPLOY.md`.

Deployment: see `docs/DEPLOY.md`.
