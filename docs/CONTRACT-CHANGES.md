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
