# Narration and read-along (pulled forward from Phase 3)

Decided by the owner on 2026-12-19. This extends `docs/BUILD-PLAN.md`; where they differ for these features, this file wins.
Product behaviour and copy follow `docs/design/decisions.md` (heavy-job approval, ceiling, Stop, spending, read-along) and the
prototype (`docs/design/prototype/proto_logic.js`: approval sheet, job card, Stop sheet, read-along bar, reader tint + margin rule;
screenshots `docs/design/screens/05-approve.png`, `05b-stop-job.png`, `03c-book-job.png`, `07b-reader-along.png`).

## What the owner gets

1. **Settings → Librarian → Providers and spending**: paste an OpenRouter API key (stored encrypted on the server, shown masked,
   replaceable, removable), set the monthly limit (default $10). The **AI features** switch can be turned on once a key is saved.
   The Settings line reads "$3.10 of your $10 monthly limit". Caption: "You approve audiobook costs first. Chats and AI-made cards use your monthly budget."
2. **Book page ⋯ → Make a new audiobook** (only when AI is on and the book has an EPUB): a sheet to pick a voice (grouped
   "ElevenLabs · follows each phrase" and "Microsoft · follows each paragraph"), with a short **Preview** (one sentence, a few
   tenths of a cent, counted toward the monthly total), then **the approval sheet**: "About $5.80 · about 25 minutes to make", button
   "Approve up to $7" (ceiling = estimate × 1.1 rounded **up** to whole dollars), what's left this month, and the over-limit warning
   ("Approving lets this one job spend up to $7") when the ceiling exceeds what's left.
3. **While it runs**: the book page shows the tonal job card "Making an audiobook · 12% · $0.70 so far · up to $7 · about 20 minutes left"
   with **Stop**. Stop confirms ("12% complete. Stopping discards the new audio, and the $0.70 already spent isn't refunded. Your existing audiobook stays." –
   "Keep going" primary, "Stop" danger-outlined). If the next chunk would pass the ceiling the job pauses and the card asks to approve a new ceiling.
4. **When done**: a new audiobook edition "AI narration · <voice name>" on the same book, with chapters and cover, and the book shows
   **Read-along ready**. If the book already had an audiobook, both stay; the player uses the narrated one when read-along is on.
5. **Read-along** in the reader (web and Android): the headphones toggle appears in the reader app bar when the book has an aligned
   audiobook. On: audio plays from the current reading place; the spoken text gets the calm `spoken` tint **and** a 3px accent rule
   in the left margin; the page follows the voice; the read-along bar shows replay 30 · play/pause · "Reading along"/"Paused" + time left ·
   speed chip · close. Tapping a paragraph while reading along jumps the audio there. Outside the covered ranges nothing is highlighted
   and the bar says "This part isn't synced". ElevenLabs narrations highlight **phrases** (sentence split at commas/semicolons when
   longer than ~12 words); Microsoft narrations highlight **paragraphs**.

## Models and API (verify every detail against current OpenRouter docs before coding; versions move)

- Endpoint: `POST https://openrouter.ai/api/v1/audio/speech` (OpenAI-compatible). Model list with voices and supported parameters:
  `GET https://openrouter.ai/api/v1/audio/speech/models` (public). Use only English voices.
- **ElevenLabs** `elevenlabs/eleven-v4-turbo` (default) and `elevenlabs/eleven-v4`: support `timestamp_granularities: ["word"]`
  (and `stream_format: sse`). Use the word timings to build phrase spans. ~$0.04 / $0.08 per 1,000 characters (confirm on openrouter.ai; the models API shows no price).
- **Microsoft** `microsoft/mai-voice-2.1` and `microsoft/mai-voice-2.1-flash` (via Azure): **no timestamps**. Synthesize **one paragraph per request**
  and measure each clip's duration with ffprobe → paragraph spans. Price: read it from OpenRouter (generation stats or the model page); if unavailable, put it in
  a clearly marked price table in code and say so in the UI estimate ("estimate").
- Cost actually charged: use OpenRouter's reported usage/cost for each request when available (response body/headers or `GET /api/v1/generation?id=`);
  otherwise characters × price. Write each request's cost to `ai_usage` as it happens (charges count as they happen).
- Character limits per request (e.g. 10,000 for Eleven v4): chunk at paragraph boundaries under the limit.

## Server (apps/server, packages/shared, packages/client)

- `settings`: `aiEnabled` can now be true (only with a key), `monthlyLimitUsd` (default 10), `openrouterKeySet: boolean` (never return the key).
  Key stored encrypted (AES-256-GCM with a key derived from `SESSION_SECRET` via HKDF); env `OPENROUTER_API_KEY` also works and wins if set.
- `GET /ai/spending` → `{ monthUsd, limitUsd, leftUsd, running: { jobId, spentUsd, ceilingUsd }[] }` — the single source for every spending figure.
- `PUT /ai/key { key }`, `DELETE /ai/key`, `POST /ai/key/test` (calls OpenRouter `/api/v1/key`, returns ok + label, no cost).
- `GET /ai/voices` → `{ groups: [{ provider: 'elevenlabs'|'microsoft', label, sync: 'phrase'|'paragraph', pricePer1kUsd, voices: [{ id /* model:voice */, model, voice, name, accent }] }] }`.
- `POST /ai/voices/preview { model, voice, text? }` → audio/mpeg (short; counts toward spending).
- `POST /books/:id/narration/estimate { ebookEditionId, model, voice }` → `{ estimateId, characters, chapters, costUsd, ceilingUsd, minutes, monthLeftUsd, overLimit }`
  (stored in `cost_estimates`; spends nothing).
- `POST /jobs/narration { estimateId }` → `Job` (refuses without an estimate; two narrations at a time).
- `POST /jobs/:id/cancel`, `POST /jobs/:id/approve-ceiling { ceilingUsd }` (resume a job paused at its ceiling).
- `Job` gains: `kind: 'narration'`, `bookId`, `spentUsd`, `ceilingUsd`, `minutesLeft`, `status` incl. `'paused'` and `'cancelled'`, `pauseReason`.
  `BookDetail` gains `jobs: Job[]` (active ones) and `readAlong: { audioEditionId, ebookEditionId, granularity: 'phrase'|'paragraph', coverage } | null`.
  `Edition` gains `narration?: { provider, model, voice, voiceName }`.
- `GET /editions/:audioEditionId/alignment?ebook=<ebookEditionId>` → `{ granularity, spans: { href, para, start?, end? /* char offsets in the paragraph text */, startMs, endMs }[] }`
  sorted by time; `para` uses the same paragraph indexing as `text_segments` and the reader's locator.
- Worker job (pg-boss, concurrency 1): build the script from `text_segments` per chapter (skip front/back matter: Standard Ebooks marks it with `epub:type`
  — titlepage, imprint, colophon, copyright-page, endnotes, loi; skip footnote markers), synthesize chunks, check spent + next chunk ≤ ceiling before each request
  (else pause), write each chapter's audio, **checkpoint after every chapter** (resume after restart), then join with ffmpeg into one M4B with chapter markers and the
  book's cover, write the edition + files into the library layout, and save `alignment_spans`. Cancel: stop at the next chunk, delete partial audio, keep usage.
  Prefer **LangGraph.js with its Postgres checkpointer** for this workflow (the design's choice and the owner dogfoods LangChain); if it fights you, a plain resumable
  state machine with per-chapter checkpoints in Postgres is acceptable — say which you used.
- Publish job progress over SSE (`job` events) at least every few seconds.
- Tests: ceiling rounding, chunking, phrase splitting from word timings, paragraph spans from durations, cancel discards audio, resume after restart (mock the HTTP API;
  no paid calls in tests).

## Reader (packages/reader)

- `readAlong.setSpans(spans, granularity)`, `readAlong.highlight(spanIndex | null)` (tint + margin rule, scroll to keep it in view unless the user scrolled in the last few seconds),
  `readAlong.spanAt(locator)` (to start audio from the reading place), tap on a paragraph → event `{ type: 'readAlongSeek', spanIndex }` while read-along is on.
  Character-range highlighting within a paragraph for phrase spans (wrap ranges with a span or use the CSS Highlight API / foliate overlayer).
- Bridge messages for the Android WebView mirror these (`setSpans`, `highlight`, `readAlongSeek` out).

## Clients

- Web and Android: Settings (key, limit, spending line, AI switch), Make a new audiobook (voice sheet + preview, approval sheet), job card + Stop + paused/approve-new-ceiling,
  Read-along ready on the book page, reader headphones toggle + read-along bar, player follows the narrated edition. Copy as above and in decisions.md.

## Spending discipline while building

Real calls are allowed only for: a key test (free), one voice preview per provider, and **one short end-to-end narration** of a small Standard Ebooks text
(e.g. a single short chapter, under 10,000 characters per provider). Check `GET https://openrouter.ai/api/v1/key` before and after; stop and report if this
work's total usage passes **$1.50**. The key is in `~/.config/carrel/openrouter.key` (chmod 600): read it into an env var at run time; never print it, log it, or
write it into the repo, test fixtures, screenshots or the database of anything committed.
