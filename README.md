<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/banner-dark.webp">
    <img alt="Carrel: a self-hosted library for your ebooks and audiobooks" src=".github/assets/banner-light.webp" width="100%">
  </picture>
</p>

<p align="center">
  <a href="https://github.com/oddrationale/carrel/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/oddrationale/carrel?color=1d6b57"></a>
  <a href="LICENSE"><img alt="MIT licence" src="https://img.shields.io/github/license/oddrationale/carrel?color=1d6b57"></a>
  <a href="https://github.com/oddrationale/carrel/wiki"><img alt="Wiki" src="https://img.shields.io/badge/docs-wiki-1d6b57"></a>
</p>

**Carrel** keeps your ebooks and audiobooks on your own server and lets you read, listen and study
from the web or your Android phone. Point it at the folders where your books already live, and it
builds a clean library, pairs each ebook with its audiobook, and remembers your place in both.

It's free and open source, runs on a small home server or VPS, and never sends your books anywhere by
itself.

> **Early days.** Carrel is young, and made for one person or a family on one server. It works well
> for everyday reading and listening, but expect rough edges. Ideas and bug reports are welcome in
> [Issues](https://github.com/oddrationale/carrel/issues).

## What you can do

- **Bring your books as they are.** Carrel watches folders you choose (a Calibre library, audiobook
  downloads, a network share) and imports new books by itself. You can also choose or drop files in your
  browser. Anything it can't make sense of lands in a short *Needs a look* list instead of cluttering your
  library.
- **Read in a calm, focused reader.** EPUB with light, sepia and dark themes, adjustable type, search
  inside the book, and saved places that follow you between devices.
- **Listen anywhere.** A proper audiobook player for M4B, M4A and MP3 (single files or folders), with
  chapters, speed, a sleep timer, and lock-screen controls on Android.
- **Switch between reading and listening.** When a book has both, Carrel knows how far you got in
  each and offers to jump you to the right spot. It never jumps without asking.
- **Read along.** Follow the highlighted text as the narration plays. Tap a sentence to jump the audio
  there.
- **Use it from your own AI agent (optional).** Carrel is an [MCP](https://modelcontextprotocol.io) server.
  Connect Claude, ChatGPT, Gemini, Claude Code or Codex and ask it to find a passage, make flashcards or write
  chapter notes that stop where you are in the book. It comes with [skills](skills) for doing these well.
- **Ask Carrel (optional).** A chat in the web and Android apps that answers questions about your books and
  links to the passages. With Full access it can also change your library, and make files such as a large-print PDF. It asks
  you before it deletes or shares. For the admin only, for now. It needs [an account and a key of your own](https://github.com/oddrationale/carrel/wiki/AI-agent#carrels-own-agent).
- **Remember what you read.** Spaced-repetition flashcards (FSRS) for each book, with calm stats:
  no streaks, no nagging.
- **Share a server with your family.** Everyone you invite has a library of their own. Share the books you
  choose with all of them, and your notes on them one by one. Flashcards and reading places stay private.
- **Find anything.** Search titles, authors and the full text of your books. Organise with shelves.

<p align="center">
  <img alt="Carrel on Android: library, book page, player and read-along" src=".github/assets/android.webp" width="100%">
</p>

<p align="center">
  <img alt="Carrel on the web: the library" src=".github/assets/web-library.webp" width="100%">
</p>

## Get started

You need a machine that can run Docker (a home server, a NAS or a small VPS) and a folder of
books. Carrel runs as three containers: the server, a background worker and Postgres.

```sh
git clone https://github.com/oddrationale/carrel.git
cd carrel
cp .env.example .env
```

Edit `.env`:

- `SESSION_SECRET`: a long random string (`openssl rand -hex 32`).
- `POSTGRES_PASSWORD`: any strong password.
- `SOURCES_PATH`: the folder on this machine that holds your books, e.g. `/srv/books`. Carrel only
  reads from it; it keeps its own copy of every book it imports.
- `PUBLIC_URL`: the address you'll open Carrel at, e.g. `https://books.example.com`. For a quick
  try on your own network, use `http://<your-server>:3000`. An `https://` address turns on secure
  cookies, and those won't work over plain HTTP.
- `SMTP_HOST` and the four settings below it (optional): a mail server, for signing in with a code by
  email instead of a password.

To reach Carrel on port 3000 without a reverse proxy, set `TRUSTED_PROXIES=0` in `.env` and copy the
example override:

```sh
cp docker-compose.override.example.yml docker-compose.override.yml
docker compose up -d
```

Open `http://<your-server>:3000`, create your account with the setup code from the server's log
(`docker compose logs server`), and your books start appearing. The first scan of a big library can
take a while.

**Going online?** Put Carrel behind HTTPS (Caddy, Traefik, Nginx, or a platform like
[Dokploy](https://dokploy.com)) before exposing it to the internet. The wiki's
[Deploying](https://github.com/oddrationale/carrel/wiki/Deploying) page walks through it, including
updates, backups and keeping a large library's files in an S3-compatible bucket.

## The Android app

Download the APK from the [releases page](https://github.com/oddrationale/carrel/releases/latest), install
it, and enter your server's address. The app updates itself over the air for most changes; when one needs a
new APK, the release notes say so.

## Your data and AI

- Your books, reading positions and flashcards stay on your server.
- Carrel itself calls no AI service. If you connect an agent, the text it reads goes to that agent's
  provider, under your own account with them.
- Ask Carrel is off until you set it up and turn it on. Then LangSmith and Anthropic get what you ask and what
  it reads to answer you, under your own account. Book files it works with, and in a long
  chat also what it read, stay there until you delete the chat.
- You connect each agent yourself in Settings → Connections, by signing in or with an access token: Read
  only, or Full access, which lets it do what you can do in the app, deleting included. It can never invite
  people, connect another agent or change how you sign in. You can see what it changed and disconnect it at
  any time.
- Carrel has no telemetry, accounts or cloud service of its own.

## Learn more

- [Wiki](https://github.com/oddrationale/carrel/wiki): product overview, design, technical design,
  deployment and development guides.
- [Issues](https://github.com/oddrationale/carrel/issues) and
  [milestones](https://github.com/oddrationale/carrel/milestones): the roadmap, feature requests and
  bugs.

## Contributing

Carrel is early in development, so I'm not taking pull requests for now. Bug reports and feature ideas
are very welcome as [issues](https://github.com/oddrationale/carrel/issues). See
[CONTRIBUTING.md](CONTRIBUTING.md) for what to include. To run or change Carrel yourself, the
[Development](https://github.com/oddrationale/carrel/wiki/Development) page covers setup (all you need is
[mise](https://mise.jdx.dev) and Docker or Podman), tests and releases. Working with an AI coding agent?
It will find its instructions in [AGENTS.md](AGENTS.md).

## Licence

[MIT](LICENSE). The bundled fonts, Instrument Sans and Literata, are under the SIL Open Font Licence.
