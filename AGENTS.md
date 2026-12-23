# AGENTS.md

Notes for AI coding agents (and humans) working in this repository.

Carrel is a self-hosted ebook and audiobook library: a Hono API server (with an MCP server for AI agents)
and pg-boss worker on Postgres, a React web app, an Expo Android app, and a foliate-js reader shared by both. See [README.md](README.md)
for what it does for users.

## Look things up in the wiki

Design docs, decisions and how-tos live in the **GitHub wiki**, not in this repo:
https://github.com/oddrationale/carrel/wiki

Read the relevant page before you change behaviour, copy or the API. To read it locally, clone it next
to this repo (`git clone https://github.com/oddrationale/carrel.wiki.git`). To read a single page, use
`https://raw.githubusercontent.com/wiki/oddrationale/carrel/<Page-name>.md`.

| Page | Read it when you… |
| --- | --- |
| [Home](https://github.com/oddrationale/carrel/wiki) | want the index of every page |
| [Product-overview](https://github.com/oddrationale/carrel/wiki/Product-overview) | need what a feature is meant to do, and for whom |
| [Technical-design](https://github.com/oddrationale/carrel/wiki/Technical-design) | touch architecture, data model, jobs, auth or storage |
| [First-build-plan](https://github.com/oddrationale/carrel/wiki/First-build-plan) | need the original API contract and module boundaries |
| [API-changes](https://github.com/oddrationale/carrel/wiki/API-changes) | change the API: every addition since the first build is listed there |
| [AI-agent](https://github.com/oddrationale/carrel/wiki/AI-agent) | work on the MCP server, skills, agents or the AI plan |
| [Narration-and-read-along](https://github.com/oddrationale/carrel/wiki/Narration-and-read-along) | work on narration (now a job for agents) or read-along |
| [Design-decisions](https://github.com/oddrationale/carrel/wiki/Design-decisions) | write UI or copy: screens, wording, tokens, behaviour |
| [Design-assets](https://github.com/oddrationale/carrel/wiki/Design-assets) | need the clickable prototype, the screenshots or the design-system files |
| [Deploying](https://github.com/oddrationale/carrel/wiki/Deploying) | change the Docker image, compose file or environment variables |
| [Development](https://github.com/oddrationale/carrel/wiki/Development) | set up, run, test or release |

When your change makes a wiki page wrong, update the page in the same piece of work (clone the wiki
repo, edit, commit and push). Keep the wiki free of private data: no server addresses, hostnames,
account IDs, emails or secrets.

## Feature requests, bugs and the roadmap

These live in **GitHub Issues**, not in files: https://github.com/oddrationale/carrel/issues.
Milestones group them by phase, and big features are parent issues with sub-issues. Check for an
existing issue before starting work, reference it in commits (`Closes #12`), and open a new issue for
follow-up work you find instead of leaving TODO lists in the repo.

## Tooling

The only prerequisites are [mise](https://mise.jdx.dev) and Docker or Podman. mise installs Node, pnpm,
Vite+ (`vp`), Java, the Android SDK, ffmpeg and Python from `mise.toml`. Don't install tools globally
or add new system prerequisites. Add them to `mise.toml` instead.
pnpm refuses package versions published less than one week ago (`minimumReleaseAge` in `pnpm-workspace.yaml`,
which also says how to except an urgent security fix): don't work around it.

```sh
mise trust && mise install && mise run setup   # once
mise tasks                                     # everything you can run
mise run dev                                   # server + worker on :3000 against a dev Postgres
mise run dev:web                               # web app dev server (with `mise run dev`)
mise run check                                 # format, lint and type-check (vp check); --fix to fix
mise run typecheck
mise run test                                  # needs Docker/Podman for a throwaway Postgres; about a minute
mise run test:fresh                            # the same, without reusing remembered browser-test passes
mise run admin -- check                        # a running server's settings, tokens and jobs (--help)
mise run check:live                            # look at the live server in a browser, changing nothing
mise run deploy                                # deploy the server through its deploy webhook and wait
mise run emulator:ui -- texts                  # read or tap the Android app on the emulator over adb
```

`mise run admin` reads the server address and owner login from `CARREL_URL`, `CARREL_EMAIL` and
`CARREL_PASSWORD`, or from `~/.config/carrel/admin.env`; `mise run deploy` also needs
`CARREL_DEPLOY_WEBHOOK` (there or in `~/.config/carrel/dokploy.env`). Never put those values in the repo.
On a server with passwords turned off, the owner runs `mise run admin -- sign-in` once instead; it asks for the
code from an email, and `check:live` then uses the session it saves.
Deploying restarts the owner's server: only deploy when the owner asks.

**Check the live server in a browser only with `mise run check:live`**, after each release for example. Never
open it with Playwright, a browser tool or a script of your own: the web app saves the reading place when a
tab closes, and Playwright's request blocking doesn't catch that. `check:live` puts a proxy between the
browser and the server that refuses everything but reading, signing in and signing out, and compares the
saved places before and after. If it needs to look at something else, add that to `apps/admin/src/live`.
It uses the same login as `mise run admin`. Its screenshots in `data/live-check/` show the owner's library, so
don't share them; `-- --titles` prints titles, which don't belong in issues or reports either.

### Several worktrees at once

Each git worktree has its own ports, dev database and `data/`, so agents can work side by side. The main
checkout keeps port 3000 and the `carrel-dev-pg` database on 55432.

```sh
mise trust && mise run worktree                # once in a fresh worktree: everything `dev` and the checks need
mise run worktree:info                         # this checkout's ports, database and data folder
mise run worktree:clean                        # before `git worktree remove`: drops its database and data/
mise run worktree:clean -- --gone              # the leftovers of worktrees that were deleted without it
mise run emulator:release                      # when you are done with the emulator
```

- Use the ports `mise run dev` prints; never assume 3000. Cookies ignore ports, so signing in on one
  `localhost` server signs a browser out of another: open `http://<any-name>.localhost:<port>` instead.
- There is one emulator. `mise run emulator` and `emulator:ui` reserve it for your checkout until 20 minutes
  after the last use, and fail while another checkout has it: do other work and try again. Before using
  `adb` directly, run `mise run emulator:take`, and don't get around it. Run one local APK build at a time,
  while you hold the emulator.
- In T3 Code, the Carrel project's setup script runs `mise trust && mise run worktree` in each new worktree
  and sweeps up after deleted ones; run it by hand in worktrees made any other way. Remove one with the
  "Clean up worktree" action (`mise run worktree:clean`) first.
- That setup runs the branch's own install and build scripts. Before opening a thread on an outside
  contributor's branch or PR, read its changes to `mise.toml`, the `package.json` files and `scripts/`, or
  use the main checkout.

Before you finish, run `mise run check`, `mise run typecheck` and `mise run test`, and make sure they pass.

## Layout

```
apps/server       Hono + zod-openapi API, MCP server (src/mcp), Drizzle (Postgres), pg-boss worker
apps/web          React 19 web app (Vite, Tailwind v4)
apps/mobile       Expo Android app (expo-router, NativeWind), OTA updates via EAS Update
apps/admin        owner CLI (`mise run admin`), the live check (`mise run check:live`) and the emulator UI
                  helper (`mise run emulator:ui`)
packages/shared   zod schemas: the API contract shared by server and clients
packages/client   typed API client
packages/reader   foliate-js reader bundle used by web and mobile
packages/ui-tokens  colours, type, spacing (source of truth for both apps)
skills/           Agent Skills served over MCP and as a zip (flashcards, notes)
scripts/          dev helpers and the sample-library fetcher
```

## Conventions

- **API changes are additive.** Add fields and endpoints in `packages/shared`. Installed Android apps may
  be older than the server, so rename or remove something only by raising the lowest accepted app level:
  publish an app that no longer needs it, then raise `MIN_APP_API_LEVEL` in `packages/shared/src/version.ts`
  to that app's level. Raise `API_LEVEL` by one with every API change. Apps below the lowest level are
  shown "Please update Carrel". List each change on the
  [API-changes](https://github.com/oddrationale/carrel/wiki/API-changes) page.
- **The Android app updates over the air** only while its native fingerprint is unchanged. Adding a
  native module or changing `app.config.ts` needs a new APK (`mise run apk:eas`). JS-only changes can
  ship with `mise run update -- "message"`.
- **Copy and UI** follow [Design-decisions](https://github.com/oddrationale/carrel/wiki/Design-decisions):
  plain, calm wording; no streaks or nagging; heavy or paid work always asks first and shows the cost.
- **AI work is done by agents, through the MCP server at `/mcp`**: outside agents (Claude, ChatGPT, Claude Code,
  Codex) with their own models and keys and an access token the owner made or an OAuth connection the owner
  approved. Carrel itself never calls an AI provider. Tools never delete books, change settings or make
  tokens; whatever an agent adds records its provenance and shows in the owner's recent changes. Carrel's
  skills ask before paid work and record its cost. A tool that returns book text says how far the reader has got.
  The built-in librarian was taken out; the last version with it is tagged `librarian-parked`.
- **Book files may be on disk or in a bucket** (`files.object_key`). Read them through
  `apps/server/src/services/storage.ts`, and only move or delete local files whose `object_key` is null.
- **Dependency updates merge themselves.** Dependabot opens them weekly, and routine ones are merged when CI
  passes (`.github/workflows/updates.yml`). Which ones wait, and get the label `updates: waiting`, is in
  `apps/admin/src/updates/policy.ts`; keep it and `.github/dependabot.yml` in step, also when you add a 0.x
  package or a CI job. Pin actions to a commit, and use them through `.github/actions/` where you can.
  Taking on a waiting one: [Development](https://github.com/oddrationale/carrel/wiki/Development#dependency-updates).
- **Never commit secrets** (`.env`, keystores, tokens, `deploy.env`). Tests use fake keys.
- Tests live in each package's `test/` folder (Vitest via `vp test`). Add or update tests with your change.
