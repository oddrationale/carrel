# AGENTS.md

Notes for AI coding agents (and humans) working in this repository.

Carrel is a self-hosted ebook and audiobook library: a Hono API server (with an MCP server for AI agents)
and pg-boss worker on Postgres, a React web app, an Expo Android app, a foliate-js reader shared by both, and an
optional agent of its own. See [README.md](README.md) for what it does for users.

## Look things up in the wiki

Design docs, decisions and how-tos live in the [GitHub wiki](https://github.com/oddrationale/carrel/wiki), not in this repo. Read the relevant page
before you change behaviour, copy or the API: clone `https://github.com/oddrationale/carrel.wiki.git` next to
this repo, or fetch `https://raw.githubusercontent.com/wiki/oddrationale/carrel/<Page-name>.md`.

| Page | Read it when you… |
| --- | --- |
| [Product-overview](https://github.com/oddrationale/carrel/wiki/Product-overview) | need what a feature is meant to do, and for whom |
| [Technical-design](https://github.com/oddrationale/carrel/wiki/Technical-design) | touch architecture, data model, jobs, auth or storage |
| [Offline-sync](https://github.com/oddrationale/carrel/wiki/Offline-sync) | work on offline storage, reading places, queued changes or review sync |
| [First-build-plan](https://github.com/oddrationale/carrel/wiki/First-build-plan) | need the original API contract and module boundaries |
| [API-changes](https://github.com/oddrationale/carrel/wiki/API-changes) | change the API: every addition is listed there |
| [AI-agent](https://github.com/oddrationale/carrel/wiki/AI-agent) | work on the MCP server, skills, agents or the AI plan |
| [Narration-and-read-along](https://github.com/oddrationale/carrel/wiki/Narration-and-read-along) | work on narration or read-along |
| [Design-decisions](https://github.com/oddrationale/carrel/wiki/Design-decisions) | write UI or copy: screens, wording, tokens, behaviour |
| [Library-redesign](https://github.com/oddrationale/carrel/wiki/Library-redesign) | work on library views, shelves, book pages or sharing |
| [Design-assets](https://github.com/oddrationale/carrel/wiki/Design-assets) | need the prototype, screenshots or design-system files |
| [Deploying](https://github.com/oddrationale/carrel/wiki/Deploying) | change the Docker image, compose file or settings, or go back a version |
| [Development](https://github.com/oddrationale/carrel/wiki/Development) | set up, run, test or release |

When your change makes a page wrong, update it in the same piece of work (edit, commit and push the wiki
repo). Keep the wiki free of private data: no server addresses, hostnames, account IDs, emails or secrets.

## Feature requests, bugs and the roadmap

These live in **GitHub Issues**, not in files: https://github.com/oddrationale/carrel/issues.
Milestones group them by phase, and big features are parent issues with sub-issues. Check for an
existing issue before starting work, name it in the pull request (`Closes #12`), and open a new issue for
follow-up work you find instead of leaving TODO lists in the repo.

## From a change to a release

Branch from the newest `origin/main`. Keep it small. Run `mise run check`, `mise run typecheck` and
`mise run test` before opening a pull request. The title becomes the commit and a release note, for example
`feat: Shelves can be sorted by hand` or `fix(android): …`. Use `docs`, `refactor`, `test`, `build`, `ci` or
`chore` for changes people won't notice.

Whoever opens the PR owns it through merge, including failed checks, conflicts, review comments and a red
`main` afterwards. In T3 Code the coordinating thread watches the PR and sends problems to the author.

- **Codex on GitHub** is the main review. Open the PR for review or mark the draft ready. If the latest commit
  lacks a review, comment `@codex review`. Answer each finding before resolving it, including why if you disagree.
- Ordinary PRs need no local review. For sign-in, access, moving or deleting files, the database, workflows or
  releases, ask another agent for one short review of just the risky part. Record the outcome from the owner's
  account in a comment starting with `Focused review of <full commit SHA>:`.
- Run `mise run pr:check -- <number> --merge` when green. After two hours without Codex it adds `review: later`.
  Sensitive changes still need the focused review. If `main: red` opens, fix or revert first (`--fixes-main`).

Release finished features and fixes after merge and routine updates about weekly, without asking the owner.
Run `mise run release`, then check out the published tag it names. Run `mise run release:live -- --dry-run`
and `mise run release:live`. Only this command moves `live`. Follow any stop instructions and retry.
Use `--accept` only after checking the named change. To go back, run `mise run release:live -- --back` from
the same checkout. If the database changed, read [Going back](https://github.com/oddrationale/carrel/wiki/Deploying#going-back) first.
GitHub builds the APK. An EAS build always needs the owner's yes.

## Text people see

Every screen, dialog, error, hint, accessibility label, server message and email. **Start with no text.** Add only
what someone would be stuck without, and first try a better label.

- A title, a label or a button says it alone. No helper line under a clear label, and never two.
- Leave out: how it works inside, reasons, reassurance, rare cases, and what the screen already shows.
- Always say, in few words: what is permanently deleted, who will see or lose something, what costs money, what
  isn't saved, and what the person must do next.
- One short sentence, two at most: 16 words in a sentence, 22 in a text. An error: what happened, what to do.
- Two sentences at most for a whole sheet or dialog, not for each text.
- No names of AI companies or services, except agents people connect themselves (Claude, ChatGPT).
- What can't be undone: the title is "Permanently delete {what}?" and the body says only what else is lost. What can
  be restored: "Move to trash".
- One thing has one name and one text on the web, Android and the server: the
  [word list](https://github.com/oddrationale/carrel/wiki/Design-decisions#word-list).
- The rules also hold for what Ask Carrel and other agents are told to say (`apps/agent/instructions.md`,
  `apps/server/src/mcp`): a model writes the way its instructions are written.

| Before | After |
| --- | --- |
| Show downloads as a notification? You can see progress and cancel while Carrel is closed. | Show download notifications? |
| Your library is empty. Add EPUBs, PDFs or audiobooks. [Upload books] | Your library is empty [Upload books] |
| Delete “Notes”? All 3 versions are permanently deleted. | Permanently delete all 3 versions of “Notes”? |
| Too many files aren’t added yet. Add some, or try again tomorrow. | Too many pending uploads. Try again tomorrow. |

`mise run check` measures this (`apps/admin/src/app-text/rules.ts`). When it says there are too many words, cut
first; raise its number only for text that has to be there. A pull request that adds or changes such text lists it as
before → after: `mise run check:texts -- --changed`.

## Review guidelines

In a review, treat these as P1: text people see that isn't needed, explains too much or breaks the rules above (propose
the shorter text, or none); a raised word number or a new exception in `rules.ts` without a reason; and new text that
the description doesn't list.

## Tooling

The only prerequisites are [mise](https://mise.jdx.dev) and Docker or Podman; every other tool comes from
`mise.toml`. Don't install tools globally or add system prerequisites. pnpm refuses package versions younger
than a week (`minimumReleaseAge` in `pnpm-workspace.yaml`): don't work around it.

```sh
mise trust && mise install && mise run setup   # once
mise tasks                                     # everything you can run
mise run dev                                   # server + worker on :3000 against a dev Postgres
mise run dev:web                               # web app dev server (with `mise run dev`)
mise run check                                 # format, lint, types and the texts people see; --fix to fix
mise run typecheck
mise run test                                  # needs Docker/Podman for a throwaway Postgres; about a minute
mise run test:fresh                            # the same, without reusing remembered browser-test passes
mise run admin -- check                        # a running server's settings, tokens and jobs (--help)
mise run check:live                            # look at the live server in a browser, changing nothing
mise run emulator:ui -- texts                  # read or tap the Android app on the emulator over adb
```

`mise run admin` reads the server address and owner login from `CARREL_URL`, `CARREL_EMAIL` and
`CARREL_PASSWORD`, or from `~/.config/carrel/admin.env`; `mise run release:live` also needs
`CARREL_DEPLOY_WEBHOOK` (there or in `~/.config/carrel/dokploy.env`). Never put those values in the repo.
On a server with passwords turned off, the owner runs `mise run admin -- sign-in` once instead; it asks for the
code from an email, and `check:live` then uses the session it saves.

`mise run agent:deploy` puts `apps/agent` on LangSmith; `-- --check` only looks at its settings and builds it. The
settings are in `~/.config/carrel/agent.env` (`apps/admin/src/agent/deploy.ts` lists them). `mda dev` writes the key to
`.env` and `.mda` in `apps/agent`: delete both afterwards. After a change to `apps/agent/image` or a skill's script, run
`mise run agent:image` first (about 6 minutes): it builds what the agent works with files in. `mise run agent:key` checks a LangSmith key for the server.

**Check the live server in a browser only with `mise run check:live`.** Never open it with Playwright, a browser
tool or a script of your own: the web app saves the reading place when a tab closes, and Playwright's request
blocking doesn't catch that. `check:live` refuses everything but reading, and compares the saved places before
and after. To look at something else, add it to `apps/admin/src/live`. Its screenshots (`data/live-check/`) and
`-- --titles` show the owner's library: they don't belong in issues or reports.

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
  after the last use, and fail while another has it: do other work and try again. Run `mise run emulator:take`
  before using `adb` directly or building an APK locally, and don't get around it.
- T3 Code runs the setup in each new worktree by itself. That runs the branch's own scripts: before opening a
  thread on an outside contributor's branch or PR, read its changes to `mise.toml`, the `package.json` files and
  `scripts/`.

## Layout

```
apps/server       Hono + zod-openapi API, MCP server (src/mcp), Drizzle (Postgres), pg-boss worker
apps/web          React 19 web app (Vite, Tailwind v4)
apps/mobile       Expo Android app (expo-router, NativeWind), OTA updates via EAS Update
apps/agent        Carrel's own agent, optional: a LangSmith Managed Agent, not part of the server or its image
apps/admin        owner CLI, the live check, the emulator UI helper, what merges and releases (src/updates,
                  src/release), and what deploys the agent (src/agent)
packages/shared   zod schemas: the API contract shared by server and clients
packages/client   typed API client
packages/reader   foliate-js reader bundle used by web and mobile
packages/ui-tokens  colours, type, spacing (source of truth for both apps)
skills/           Agent Skills served over MCP and as a zip (flashcards, notes), and used by Carrel's own agent
scripts/          dev helpers and the sample-library fetcher
```

## Conventions

- **API changes are additive.** Add fields and endpoints in `packages/shared`. Installed Android apps may
  be older than the server, so rename or remove something only by raising the lowest accepted app level:
  publish an app that no longer needs it, then raise `MIN_APP_API_LEVEL` in `packages/shared/src/version.ts`
  to that app's level. Raise `API_LEVEL` by one with every API change. Apps below the lowest level are
  shown "Update Carrel". List each change on the
  [API-changes](https://github.com/oddrationale/carrel/wiki/API-changes) page.
- **The Android app updates over the air** only while its native fingerprint is unchanged. Adding a native
  module or changing `app.config.ts` can change it (CI's `fingerprint` job warns):
  then people have to install the new APK by hand, so save such changes up and say so in the pull request.
- **UI** follows [Design-decisions](https://github.com/oddrationale/carrel/wiki/Design-decisions). Heavy or paid work
  asks first and shows the cost.
- **AI work is done by agents, through the MCP server at `/mcp`**: outside agents (Claude, ChatGPT, Claude Code,
  Codex) with their own models and keys and an access token the owner made or an OAuth connection the owner
  approved, Read only or Full access; and Carrel's own agent (`apps/agent`), which runs at LangSmith with the owner's
  account and is off without its settings. The server itself never calls an AI provider. With Full access, tools can do what the
  person can do in the app, except hand out access: no inviting people, approving connections, making tokens or changing
  how someone signs in. A tool that deletes for good or changes what others see changes nothing at first: it answers
  with what to tell the person and a code, and a second call with that code does it (`mustAgree` in `mcp/agree.ts`).
  With Carrel's own agent, Carrel asks the person itself in the chat, and the model never sees the code (`askedInChat` in
  `mcp/env.ts`).
  A file that others would see without the person having been asked is added hidden (`hiddenAtFirst` in
  `services/access.ts`). Names and titles in answers go through `quoted` or `plain` (`mcp/format.ts`), and in a service's
  messages through `inQuotes` (`lib/names.ts`). Whatever an agent does shows in the
  person's recent changes, with what it takes to undo it, and what it adds records its provenance. Carrel's skills ask before paid work and record its cost. A tool that returns book text says how far the reader has got.
  The built-in librarian was taken out; the last version with it is tagged `librarian-parked`.
- **Book files may be on disk or in a bucket** (`files.object_key`). Read them through
  `apps/server/src/services/storage.ts`, and only move or delete local files whose `object_key` is null.
- **Dependency updates merge themselves** when CI passes, except those labelled `updates: waiting`. The rules are
  in `apps/admin/src/updates/policy.ts`; keep them and `.github/dependabot.yml` in step, also when you add a 0.x
  package or a CI job. Pin actions to a commit, and use them through `.github/actions/` where you can.
  Taking on a waiting one: [Development](https://github.com/oddrationale/carrel/wiki/Development#dependency-updates).
- **Never commit secrets** (`.env`, keystores, tokens, `deploy.env`). Tests use fake keys.
- Tests live in each package's `test/` folder (Vitest via `vp test`). Add or update tests with your change.
