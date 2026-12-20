# Carrel first build: plan and contract

This is the shared brief for the first build. Every part (server, web, mobile, reader) follows it.
If this file and `docs/tech-design.md` disagree, **this file wins for the first build** (it trims scope).
UI and copy follow `docs/design/decisions.md`, the prototype in `docs/design/prototype/`
(`proto_template.html` = markup + CSS, `proto_logic.js` = state, copy and behaviour, `Prototype.built.html` = open in a browser to click through),
and the screenshots in `docs/design/screens/` (390×844 @2x Android). Tokens: `docs/design/ds/tokens.css`.

## Scope: Phase 1 + Study, AI present but off

> Update (December 2026): narration and read-along were then built ahead of Phase 3, which turns on the AI switch, the OpenRouter key and spending. See `docs/NARRATION-PLAN.md`; it wins over this file for those features.

In scope:
- Owner account (single user), sign-in on web and Android.
- Watched source folders → automatic import (EPUB, PDF metadata-only, M4B, MP3 folders), linking an ebook and an audiobook of the same book into one book with two editions, and a **Needs a look** list for problems (unparseable files, uncertain matches, duplicates).
- Library: Continue, Recently added, All books, Authors, Shelves (basic), search over titles/authors and **in the text** (Postgres full-text search over extracted ebook paragraphs).
- Book page (Read / Listen, progress line, audiobook row, Formats, Flashcards row).
- EPUB reader (foliate-js), scrolled layout per the prototype, chapters sheet, Aa (size + theme), search in book, saved reading place.
- Audiobook player (chapters, ±30 s, speed, sleep timer, saved listening place). Web: `<audio>` + Media Session. Android: background playback with lock-screen controls.
- Separate reading and listening positions per edition, with the dismissible one-tap "jump" prompt when the other is further along (needs a linked book; without an alignment, convert by chapter boundaries/percentage, as the tech doc says).
- Study: one deck per book, hand-made cards (question/answer, suspend, delete), review with FSRS (`ts-fsrs`, 90% retention), interval labels on grade buttons, Again = 10 min learning step, Undo, New cards a day (10/20/30, default 20), no review cap, calm stats. "Export to Anki" can be a disabled row ("Coming soon") in this build.
- Settings per the prototype: Home server, Sources (+ Needs a look badge), Study, Librarian section showing **AI features off** (switch disabled with caption "Add an AI provider key to turn this on." – no keys in this build), Librarian's name (rename, works), Appearance System/Light/Dark, version line.

Out of scope for this build (leave clean seams, no fake UI): librarian chat, AI-made cards, paid jobs (transcription, narration, conversion, embeddings), read-along (show nothing for it; the headphones toggle is hidden when there is no alignment), MCP endpoint, OAuth, passkeys, S3 storage, offline downloads on Android (stretch goal only, after everything else works), Android Auto.

## Repo layout

```
apps/server     Hono API + worker (one image, role chosen by argv: `server` | `worker`), Drizzle, pg-boss
apps/web        React + Vite + TanStack Router/Query + Tailwind v4, built to static files served by the server
apps/mobile     Expo (latest stable SDK) + Expo Router + NativeWind; APK via local gradle build
packages/shared zod schemas + TS types for every API request/response (the contract below, in code)
packages/client typed fetch client over packages/shared (works in browser and React Native; base URL + token)
packages/ui-tokens  colors (light/dark), type scale, spacing, radii from docs/design/ds/tokens.css; exports a Tailwind v4 theme CSS file and a JS object
packages/reader foliate-js based EPUB reader: a framework-free module used by the web app directly, plus a standalone `reader.html` bundle the server serves at `/reader/` for the Android WebView
```

Tooling rules for everyone:
- pnpm workspaces, `node-linker=hoisted` (Expo-friendly). Node 26 is installed locally; target Node 24 LTS in the Docker image.
- **Several agents share this checkout. Always run installs as**
  `flock /tmp/carrel-pnpm.lock pnpm install` (or `flock /tmp/carrel-pnpm.lock pnpm --filter <pkg> add <dep>`). Never delete the root `node_modules` or `pnpm-lock.yaml`.
- Only edit files inside your own app/package, plus the shared files explicitly assigned to you. If you need a contract change, add it to `packages/shared` additively (never rename/remove fields) and note it in `docs/CONTRACT-CHANGES.md`.
- Do not `git commit`; the orchestrator commits.
- TypeScript strict. Keep dependencies MIT/BSD/Apache.

## Runtime and deployment

- Postgres 17 with pgvector (`pgvector/pgvector:pg17`). Extensions: `pg_trgm`, `vector` (vector unused for now), `unaccent`.
- Env: `DATABASE_URL`, `PUBLIC_URL`, `SESSION_SECRET`, `LIBRARY_DIR` (default `/data/library`), `SOURCES_DIR` (default `/data/sources`, the parent of watched folders), `PORT` (default 3000).
- Migrations run on server start; the worker waits for them.
- One Dockerfile at repo root (multi-stage): builds packages, web, reader; final image has node, ffmpeg/ffprobe, the server dist, `web` static files and `reader` static files. `CMD ["node","apps/server/dist/index.js","server"]`.
- `docker-compose.yml` at repo root: `server`, `worker`, `postgres`; volumes `carrel-library` (→ /data/library), `carrel-db`; bind or volume for `/data/sources`. Healthcheck `GET /healthz`.
- Deployed to Dokploy at `https://carrel.apps.oddrationale.com` (Traefik handles TLS).

## Auth (simplified for the first build)

Better Auth is deferred. First build uses a small built-in scheme:
- First run: `GET /api/v1/status` returns `setupNeeded: true` until an owner exists; `POST /api/v1/setup` creates the owner (name, email, password ≥ 10 chars). Passwords hashed with Node `crypto.scrypt`.
- `POST /api/v1/auth/login` → `{ token, user }`. The web app also gets an httpOnly, Secure, SameSite=Lax cookie `carrel_session`. Mobile sends `Authorization: Bearer <token>`. Tokens are random 32 bytes, stored hashed in `sessions` with `device_name`, `kind` (`web`|`device`), `last_seen_at`.
- Media URLs must work from `<audio>`, `<img>`, WebView and expo-audio: they accept the cookie, the bearer header, **or** a `?t=<token>` query param.
- Rate-limit login (5/min/IP). Security headers. CORS: same origin only (mobile uses tokens, so CORS isn't needed for it).

## API contract (all JSON, prefix `/api/v1`, errors `{ error: { code, message } }`)

IDs are UUID strings. Times are ISO strings. Durations are milliseconds.

### Types (define in packages/shared with zod)

```ts
Author = { id, name }
Locator = { editionId: string, href?: string, cfi?: string, fraction?: number /*0..1 of edition*/, audioMs?: number }
Progress = { editionId, locator: Locator, fraction: number, label: string /* "Chapter 1" */, updatedAt, device?: string }
EditionKind = 'ebook' | 'audiobook'
Edition = {
  id, kind: EditionKind, format: 'epub'|'pdf'|'m4b'|'mp3'|'m4a'|'kfx'|'other',
  title, narrators: string[], durationMs?: number, sizeBytes: number,
  files: { id, name, sizeBytes, mime, url /* /api/v1/files/:id */ }[],
  progress?: Progress
}
BookSummary = {
  id, title, sortTitle, authors: Author[], year?: number, coverUrl?: string, coverColor: string /* for placeholder */,
  hasEbook: boolean, hasAudiobook: boolean,
  progress?: { kind: EditionKind, fraction: number, label: string, updatedAt }, // most recent of reading/listening
  addedAt, needsLook: boolean
}
BookDetail = BookSummary & {
  description?: string, series?: { name, index?: number },
  editions: Edition[], tags: string[], shelves: { id, name }[],
  reading?: Progress, listening?: Progress,
  jump?: { from: EditionKind, to: EditionKind, label: string, locator: Locator } // when the other place is further along
  deck: { id, total: number, due: number, new: number }
}
AudioTrack = { index, fileId, url, durationMs, startMs /* offset in whole book */, title? }
Chapter = { index, title, startMs, endMs }            // audiobook chapters, global time
TocItem = { label, href, level }                         // ebook TOC
SearchResult = {
  books: BookSummary[],
  passages: { bookId, bookTitle, editionId, chapterLabel, href, snippet /* with <mark> */, para: number }[],
  passageTotalsByBook: { bookId, total }[]
}
Source = { id, path, kind: 'folder'|'calibre'|'libation', label, lastScanAt?, bookCount, status: 'idle'|'scanning'|'error', error? }
NeedsLook = { id, bookId?, title, reason: string /* user-facing, e.g. "Two copies of this ebook" */, kind: 'duplicate'|'uncertain_match'|'unreadable'|'missing_details', sourceLabel, action?: 'merge'|'find_details'|'dismiss', candidateBookId? }
Card = { id, deckId, bookId, question, answer, suspended, state: 'new'|'learning'|'review'|'relearning', due, lastReview?, source?: { label, locator? }, createdAt, updatedAt }
DeckSummary = { id, bookId, title /* "Moby-Dick flashcards" */, total, due, new, suspended, nextDue?: string }
ReviewItem = { card: Card, intervals: { again: string, hard: string, good: string, easy: string } /* "10 min","1 day","3 days","6 days" */ }
StudySummary = { due: number, minutes: number, fromBooks: string[], soon?: { count, bookTitle, inLabel /* "10 minutes" */ } }
StudyStats = { reviewsToday, reviews30d, retention30d /* 0..1 */, minutesToday, studyDays: string[] /* ISO dates, last 120 days */, forecast: { date, count }[] /* next 14 days */ }
Settings = { librarianName: string, aiEnabled: false, newCardsPerDay: 10|20|30, theme: 'system'|'light'|'dark' }
Job = { id, kind: 'scan'|'import', status: 'queued'|'running'|'done'|'failed', progress?: number, label, createdAt, finishedAt?, error? }
```

### Endpoints

| Method & path | Body / query | Returns |
|---|---|---|
| GET `/healthz` (no prefix) | | `{ ok: true }` |
| GET `/status` | | `{ setupNeeded, version, serverName }` (no auth) |
| POST `/setup` | `{ name, email, password }` | `{ token, user }` (only when setupNeeded) |
| POST `/auth/login` | `{ email, password, deviceName?, kind?: 'web'\|'device' }` | `{ token, user: { id, name, email } }` |
| POST `/auth/logout` | | `{ ok }` |
| GET `/me` | | `{ user }` |
| GET `/library/home` | | `{ continue: BookSummary[] (≤10, by last progress), recentlyAdded: BookSummary[] (≤20), total, needsLookCount }` |
| GET `/books` | `?q&author&shelf&sort=title\|added\|author&limit=50&offset=0` | `{ items: BookSummary[], total }` |
| GET `/books/:id` | | `BookDetail` |
| PATCH `/books/:id` | `{ title?, authors?: string[], year?, description? }` | `BookDetail` |
| DELETE `/books/:id` | | `{ ok }` (removes from library DB and library folder; sources untouched) |
| GET `/books/:id/cover` | `?size=sm\|lg` | image (404 → clients draw the typographic placeholder) |
| GET `/authors` | | `{ items: { id, name, bookCount }[] }` |
| GET/POST `/shelves`, POST/DELETE `/shelves/:id/books` | | basic shelves |
| GET `/files/:id` | Range supported, ETag | file bytes |
| GET `/editions/:id/toc` | | `{ items: TocItem[] }` |
| GET `/editions/:id/audio` | | `{ tracks: AudioTrack[], chapters: Chapter[], durationMs }` |
| GET `/progress/:editionId` | | `Progress \| null` |
| PUT `/progress/:editionId` | `{ locator, fraction, label, clientUpdatedAt }` | `Progress` (last writer by clientUpdatedAt wins) |
| GET `/search` | `?q&bookId?&limit=20` | `SearchResult` (books by title/author with pg_trgm; passages by FTS over `text_segments`) |
| GET `/sources` / POST `/sources` `{ path, label? }` / DELETE `/sources/:id` | path must be inside `SOURCES_DIR` | `Source[]` / `Source` |
| GET `/sources/browse` | `?path` (inside SOURCES_DIR) | `{ dirs: string[] }` – for "Add a source" |
| POST `/sources/scan` | `{ sourceId? }` | `{ job: Job }` |
| GET `/needs-a-look` | | `{ items: NeedsLook[] }` |
| POST `/needs-a-look/:id` | `{ action: 'merge'\|'dismiss'\|'keep_separate' }` | `{ ok }` |
| GET `/jobs` | `?active=1` | `{ items: Job[] }` |
| GET `/events` | SSE: `job` events, `library` change nudges | |
| GET `/settings` / PATCH `/settings` | `Partial<Settings>` (aiEnabled cannot be set true) | `Settings` |
| GET `/study/summary` | | `StudySummary` |
| GET `/study/stats` | | `StudyStats` |
| GET `/decks` | | `{ items: DeckSummary[] }` |
| GET `/decks/:id` | | `{ deck: DeckSummary, cards: Card[] }` (client groups: New, Due now, Later by due, Suspended) |
| POST `/cards` | `{ bookId, question, answer, source? }` | `Card` (creates the book's deck if needed) |
| PATCH `/cards/:id` | `{ question?, answer?, suspended? }` | `Card` |
| DELETE `/cards/:id` | | `{ ok }` |
| GET `/review/next` | `?deckId?` | `{ item: ReviewItem \| null, remaining, done: { firstTry, total, again } }` respects new-cards-a-day and learning cards due within the session |
| POST `/review/:cardId` | `{ rating: 'again'\|'hard'\|'good'\|'easy', durationMs }` | `{ next: ReviewItem \| null, remaining }` |
| POST `/review/undo` | | `{ card: Card }` (voids last review, restores only that card's previous state) |

`/api/openapi.json` should be generated from the zod schemas (`@hono/zod-openapi`), so the contract stays honest.

## Import and linking details (worker, pg-boss)

- Sources are folders under `SOURCES_DIR`. A `chokidar` watcher (polling fallback) + a scan every 30 min + on-demand scan.
- Each file: SHA-256 → skip if known; detect type; parse:
  - EPUB: OPF metadata (title, creators, date, identifiers incl. ISBN, description, cover), TOC (nav or NCX), text extraction to `text_segments` (one row per paragraph: edition_id, spine_href, para index, chapter label, text, tsvector). Use a robust zip + XML parser (`yauzl`/`fflate` + `fast-xml-parser`/`htmlparser2`).
  - Audiobook: a single M4B/M4A/MP3 file or a folder of MP3s (natural sort). ffprobe for duration, tags (album/title, artist/author, narrator from composer/comment if present), chapters (M4B chapters; for MP3 folders each file is a chapter titled from its tag or filename). Embedded cover → cover image.
  - Calibre folders: read `metadata.opf` beside the file when present. Libation folders: `[ASIN]` in the folder name.
  - PDF: metadata only (title/author from info dict, page count), no reader in this build.
- Copy into `LIBRARY_DIR/<Author>/<Title> [<bookId>]/` with `book.json`. Originals untouched.
- Linking: normalize title (lowercase, strip subtitles after `:`, punctuation, leading articles, "(Unabridged)") + first author surname. Exact match → same book, new edition. Title-only fuzzy match (pg_trgm similarity > 0.6) → import separately and add a `NeedsLook` of kind `uncertain_match` with `action: 'merge'`. Same hash/same format twice → `duplicate`. Missing title → `missing_details` with `action: 'find_details'` (button only dismisses in this build).
- `coverColor`: derive a calm color from the title hash using the prototype's placeholder palette.

## Clients

- Look and copy: match the prototype and screenshots closely (M3 Android look on mobile; the web app is the wide-screen version, see `docs/design/screens/` and `WebLibrary` in the prototype's mockups). Instrument Sans for UI, Literata for the reader (bundle the font files; SIL OFL). One green accent. Theme follows the system with an override in Settings.
- Typographic cover placeholders when there's no cover image (see prototype CSS `.cover`).
- Mini player on Library, Study, Settings, the deck and Sources; hidden on reader, full player, review and book page.
- Snackbars per decisions.md.
- Web app routes: `/` library, `/books/:id`, `/read/:editionId`, `/listen/:editionId` (full player; plus a persistent mini player bar), `/study`, `/study/decks/:id`, `/study/review`, `/settings`, `/settings/sources`, `/setup`, `/login`.
- Mobile: tabs Library / Study / Settings; stack screens Book, Reader (WebView on `${server}/reader/?edition=…&t=<token>`), Player, Deck, Review, Card editor sheet, Sources. First launch: "Connect to your server" (URL, prefilled `https://carrel.apps.oddrationale.com`) → sign in.

## packages/reader contract

- `createReader(container: HTMLElement, opts: { bookUrl: string, start?: Locator, theme: 'light'|'sepia'|'dark', fontSize: number, onRelocate(e: { locator, fraction, chapterLabel, minutesLeftInChapter? }), onToc(items), onReady() })` → `{ goTo(locator|href), search(q): AsyncIterable<hit>, setTheme, setFontSize, highlightPhrase?(text) , destroy }`.
- Layout: scrolled (continuous within a section), Literata 18/28, paragraph indent 1.5em, no paragraph spacing, max width ~38em, hyphenation `hyphenate-limit-chars: 12 6 6`, last-read sentence mark (3px accent margin rule) on open until the user scrolls.
- `reader.html` standalone: reads `edition`, `t` (token), `start` from the query string; fetches `/api/v1/editions/:id` file URL; talks to React Native over `window.ReactNativeWebView.postMessage(JSON)` (`ready`, `relocate`, `toc`, `searchResults`) and receives commands via `window.carrel.handle(cmd)` (`goTo`, `search`, `setTheme`, `setFontSize`). Also works in a plain browser for testing.

## Definition of done for the first build

1. `docker compose up` locally gives a working server with a sample library.
2. Deployed on Dokploy with HTTPS (first at an sslip.io address, now https://carrel.apps.oddrationale.com); owner account created; sample public-domain library imported (Moby-Dick EPUB from Gutenberg + Moby-Dick LibriVox audiobook, linked; plus a handful of other Gutenberg EPUBs and one more LibriVox audiobook).
3. Web: sign in, browse, search in text, read with saved place, listen with saved place, make cards, review with FSRS, settings and sources work.
4. APK (release-signed with a generated keystore kept out of git) installs on Android 10+, connects to the server, and does the same on the phone, including background audio with lock-screen controls.
5. Tests: unit tests for linking/normalization, FSRS wrapper, progress merge; an API smoke test against real Postgres.
