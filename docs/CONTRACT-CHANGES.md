# Contract changes (first build)

Additive changes to the API contract in `docs/BUILD-PLAN.md`. Everything is in `packages/shared`
(zod schemas + types) and in the live spec at `GET /api/openapi.json`. Nothing was renamed or removed.

## New endpoints

| Method & path | Returns | Why |
|---|---|---|
| GET `/editions/:id` | `Edition` | `reader.html` fetches the edition to find its file URL (the plan mentions this call). Accepts `?t=`. |
| DELETE `/shelves/:id` | `{ ok }` | Delete a shelf. |
| DELETE `/shelves/:id/books/:bookId` | `{ ok }` | Same as `DELETE /shelves/:id/books` with `{ bookId }`, for clients that can't send a DELETE body. Both work. |

## New optional fields

- `Locator.para?: number` – paragraph index within `href` (same numbering as search passages).
- `Edition.bookId?`, `Edition.pageCount?` (PDFs).
- `BookSummary.coverInk?` – text colour that reads on `coverColor` (from the prototype's placeholder palette).
- `NeedsLook.caption?` (e.g. "EPUB, from Sources") and `NeedsLook.createdAt?`.
- `DeckSummary.bookTitle?`, `ReviewItem.bookTitle?`.
- `Shelf` objects (GET/POST `/shelves`) are `{ id, name, bookCount }`.
- `PUT /progress/:editionId` body: `device?` (display only).
- `GET /search`: `offset?` for paging passages ("Show all N passages": pass `bookId` + `offset`).
- `GET /sources/browse` response: `path?` (the browsed folder).
- `POST /sources` body: `kind?` (`folder` default).
- `POST /review/:cardId` body: `deckId?` – limits `next` to one deck (same as `?deckId` on `/review/next`).

## Semantics worth knowing

- **Auth**: `Authorization: Bearer`, the `carrel_session` cookie, or `?t=<token>` (only on GET `/files/*`,
  `/books/:id/cover`, `/editions/*`, `/events`). Login with `kind: 'web'` (default) also sets the cookie;
  `kind: 'device'` doesn't.
- **Errors** are `{ error: { code, message } }`. Codes used: `invalid_request` (400, zod validation),
  `unauthorized`/`invalid_credentials` (401), `not_found` (404), `already_set_up`/`already_exists` (409),
  `rate_limited` (429, login is limited to 5/min/IP), `internal` (500).
- **First run**: `POST /setup` also adds `SOURCES_DIR` itself as a source labelled "Sources" and starts a scan
  (turn off with `AUTO_SOURCE=false`).
- **hrefs** (TOC items, search passages, locators made by the server) are paths inside the EPUB zip, e.g.
  `OEBPS/ch01.xhtml#c1`, which is what foliate-js resolves.
- **Search passages**: `para` is the 0-based index of non-empty block elements (p, h1–h6, li, div, …) in that
  spine document. `snippet` is HTML-escaped text with `<mark>` around matches. Passage order: by rank across
  books; in book order when `bookId` is given.
- **`BookDetail.jump`**: `from` is the kind whose place is further along; `to` is the kind that is behind and
  `locator` points into that edition (`fraction` + `href` for an ebook, `fraction` + `audioMs` for an audiobook).
  `label` is the place in the target edition ("CHAPTER VI. Pig and Pepper", or a chapter title / clock time for
  audio). The client writes the sentence ("You listened further · Jump to …"). Shown when the lead is > 1% of
  the book; without an alignment the conversion is by fraction (ebook fraction = share of extracted text).
- **Decks**: every book has a deck (`BookDetail.deck.id` is always set); `GET /decks` lists only decks with cards.
  `due` counts (deck, book, study summary) include new cards still allowed today.
- **Review**: Again schedules the card 10 minutes out (learning/relearning); other grades use FSRS (90%
  retention, no fuzz). `GET /review/next` serves due cards first, then new cards up to the daily limit; it never
  serves a learning card before it is due, so after Again the session ends with "N cards to try again in
  10 minutes" (`done.again`). `done` counts today's reviews (server time zone, `TZ`).
- **Undo** voids the most recent review (any deck) and restores only that card's schedule; edits made since stay.
  404 `not_found` when there is nothing to undo.
- **Sources**: `Source.path` is relative to `SOURCES_DIR` (`"."` is the folder itself). `POST /sources` accepts a
  relative path or an absolute one inside `SOURCES_DIR`, and starts a scan.
- **Needs a look** actions: `merge` on `uncertain_match` moves the new book's editions (and cards, shelves) into
  `candidateBookId`; `merge` on a `duplicate` with a second edition removes that extra edition; `dismiss` and
  `keep_separate` just close the item. `find_details` items can only be dismissed in this build.
- **SSE** (`GET /events`): events `hello` (on connect), `job` (`Job`), `library` (`{ reason, bookId? }`, reasons:
  `imported`, `progress`, `book_updated`, `book_deleted`, `sources`, `needs_look`). A `: ping` comment every 25 s.
- **Covers**: `coverUrl` includes `?v=<updatedAt>` for cache busting; `?size=sm` is ~320 px wide, default ~1200 px.
  Ebook covers replace audiobook art when both exist.
- **Progress PUT** with an older `clientUpdatedAt` than the stored one returns the stored progress unchanged (200).

## Narration and read-along

The endpoints and fields in `docs/NARRATION-PLAN.md` ("Server") are built as written. What differs or was added:

- **`Settings`**: `aiEnabled` (true only while a key is set; `PATCH` with `aiEnabled: true` and no key → 400 `no_key`),
  `monthlyLimitUsd` (default 10, `PATCH` accepts 0–100000), `openrouterKeySet`. Additions: `openrouterKeyHint?`
  (masked, `sk-or-…` + last 4) and `openrouterKeyFromEnv?` (the key comes from `OPENROUTER_API_KEY`, which wins
  over a saved key; `DELETE /ai/key` then only removes the saved one).
- **`PUT /ai/key`** → `{ ok }`; **`DELETE /ai/key`** → `{ ok }` (also turns AI off if no key is left);
  **`POST /ai/key/test`** → `{ ok, label?, message? }` (a bad key is `ok: false` with a message, not an HTTP error).
- **`GET /ai/voices`**: each group also has `models: [{ model, name, pricePer1kUsd, default }]` (Eleven v4 Turbo
  default + v4; MAI-Voice-2.1-Flash default + 2.1) and `priceIsEstimate?` (live prices unavailable). `voices` and
  `pricePer1kUsd` are for the group's default model; a voice id is `model:voice` and the same voice works with the
  other model of the group. English voices only. Prices come from OpenRouter's public models API.
- **`POST /ai/voices/preview`** → `audio/mpeg`. 400 `ai_disabled` / `unknown_model` / `unknown_voice`, 402
  `monthly_limit`. Repeats of the same model + voice + text come from a cache and cost nothing.
- **`POST /books/:id/narration/estimate`**: body also takes `chapterRange?: { from, to }` (0-based chapter indexes
  of the narration script, inclusive; for tests and trial runs — the app doesn't need it). Response adds
  `audioMinutes?` (about how long the audiobook will be). `characters` are the billed characters (request texts,
  paragraphs joined by blank lines), so `costUsd = characters × price`. `ceilingUsd = ceil(cost × 1.1)`, at least $1.
  `overLimit` = the ceiling is more than what's left this month.
- **`POST /jobs/narration`** → `Job`. 409 `narration_running` (one at a time, a paused one counts), 409
  `estimate_used`, 400 `estimate_expired` (older than 7 days), 404 for an unknown estimate.
- **`POST /jobs/:id/cancel`** → the `Job`. A queued or paused job is `cancelled` at once; a running one stays
  `running` until the current request finishes (then `cancelled`, partial audio deleted, money spent stays counted).
  Only narration jobs can be stopped (400 `not_cancellable`).
- **`POST /jobs/:id/approve-ceiling { ceilingUsd }`** → the `Job` (status `queued` again). 400 `ceiling_too_low`
  if not more than `spentUsd`; 409 `not_paused` if the job isn’t paused.
- **`Job`**: as planned, plus `suggestedCeilingUsd?` when paused at the ceiling (whole dollars, enough to finish
  with the usual 10% headroom). `GET /jobs` lists paused jobs among the active ones.
- **Fish Audio** (`fish-audio/s3-pro`, provider `fish`) is a third voice group: word timings like ElevenLabs
  (`sync: phrase`), $0.015 per 1K characters. OpenRouter publishes no voice list for Fish, so the server offers
  Fish's official English voices by reference id (Adrian, Ethan, Jordan, Laura, Sarah, Selene, Hannah).
- The worker runs **two narrations at once**; a per-job advisory lock keeps one job from running twice.
- **`Job.pauseReason`** is `ceiling`, `credits` (OpenRouter answered 402: out of credit) or `error` (the provider
  failed after some audio was paid for; `error` says why). Credit and error pauses keep the audio made so far
  instead of failing the job; `approve-ceiling` with the same `ceilingUsd` resumes it without paying twice.
- **`BookDetail.readAlong`**: the most recently made alignment for the book (so after narrating twice, the newer
  narration is the read-along one).
- **`GET /editions/:audioEditionId/alignment?ebook=`** → `{ granularity, audioEditionId, ebookEditionId,
  coverage, spans }` (`ebook` optional: defaults to the newest alignment of that audiobook). Accepts `?t=`.
  Span: `{ href, para, start?, end?, startMs, endMs }` — `href` is the spine document path inside the EPUB (same as
  `text_segments.spine_href` and search passages), `para` the paragraph index in it, `start`/`end` UTF-16 offsets
  into that paragraph's text as stored in `text_segments` (phrase spans only; paragraph spans have none), and
  `startMs`/`endMs` positions in the whole M4B. Spans are sorted, don't overlap, and short pauses inside a chapter
  are given to the span before them (so the highlight doesn't flicker off between phrases). `coverage` = narrated
  text characters / all text characters of the ebook.
- **Narrated edition**: `kind: 'audiobook'`, `format: 'm4b'`, `title: 'AI narration · <Voice>'`,
  `narrators: ['<Voice>']`, `narration: { provider, model, voice, voiceName }`; file
  `<Title> - AI narration (<Voice>).m4b` in the book's folder, with chapter markers and the cover.
- **Errors**: 402 `monthly_limit`; 400 `ai_disabled`, `no_key`, `invalid_key`, `not_epub`, `no_text`.
- Chunking: ElevenLabs requests are at most 4,000 characters (not 10,000): OpenRouter caps buffered responses with
  word timestamps at 10 MiB of audio. Microsoft: one paragraph per request (long paragraphs split at sentences).
