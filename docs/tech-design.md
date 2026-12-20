
# Carrel — technical design (draft)
 · 
## Summary
Carrel is a TypeScript monorepo: a Node server and background worker on Postgres, a React web app, and an Expo Android app that share an API client, a sync engine and an ebook reader. It ships as one container image plus Postgres, deployed first-class on Dokploy and reachable at a public domain behind sign-in.
The AI layer is built on LangChain’s open source stack: a Deep Agents librarian, LangGraph workflows for long-running jobs, and optional LangSmith tracing. Models are reached through OpenRouter by default, which covers chat, embeddings, speech-to-text and text-to-speech (including ElevenLabs) behind one key, with direct provider keys as an alternative.
This document covers how Carrel is built. What it does is in the Carrel feature design. Every dependency is free and open source; Carrel itself is MIT-licensed.
## Architecture
Every client, including Claude over MCP, reaches one Carrel image through Dokploy’s HTTPS proxy. The image runs as a server and a worker that share Postgres and the library files.
The server answers requests and hosts the librarian; the worker runs every long job. Only the worker and the librarian call AI providers, and tracing to LangSmith happens only when the owner adds a key.
## Stack at a glance
Everything is TypeScript except the native audio layer and the command-line media tools the worker calls. Items marked candidate are the current pick, to be confirmed in a spike.
|  | 
Layer | 
Choice | 
Why
|  | 
Language | 
TypeScript everywhere | 
Types shared by server, web and mobile
|  | 
Monorepo | 
pnpm workspaces + Vite+ (vp run, vp check) | 
Fast, simple, widely used
|  | 
Server runtime | 
Node.js (LTS) | 
Most compatible with LangChain, Expo tooling and native modules
|  | 
HTTP framework | 
Hono with zod-openapi (candidate) | 
Small, typed routes that generate the OpenAPI spec
|  | 
Database | 
Postgres with pgvector | 
One store for data, full-text search, vectors, job queue and agent state
|  | 
Database access | 
Drizzle ORM and migrations (candidate) | 
Typed schema, plain SQL when needed
|  | 
Job queue | 
pg-boss on Postgres | 
No extra queue service
|  | 
AI framework | 
LangChain.js, LangGraph.js, Deep Agents (JS) | 
Dogfooding; durable workflows and an agent harness
|  | 
AI observability | 
LangSmith, optional | 
Tracing and evals; off unless a key is set
|  | 
Model access | 
OpenRouter by default; direct provider keys optional | 
One key for chat, embeddings, speech-to-text and text-to-speech
|  | 
MCP | 
Official MCP TypeScript SDK | 
Same tools as the API
|  | 
Auth | 
Better Auth (candidate) | 
Passwords, passkeys, API keys, OAuth for MCP clients
|  | 
Web app | 
React, Vite, TanStack Router and Query | 
Plain single-page app served by the server
|  | 
Mobile app | 
Expo (React Native), Expo Router | 
Android first; iOS later from the same code
|  | 
Styling | 
Tailwind CSS v4 (web), NativeWind (mobile) | 
Same class names and theme on both apps
|  | 
Audio on mobile | 
react-native-audio-browser; own Media3 module as fallback | 
Free (MIT) Android Auto support
|  | 
Local data on mobile | 
expo-sqlite, expo-file-system | 
Offline catalog, annotations and downloads
|  | 
Spaced repetition | 
FSRS through ts-fsrs | 
MIT-licensed; parameters can be tuned from the owner’s review history
|  | 
Ebook reader | 
foliate-js or Readium TS toolkit, pdf.js (candidate) | 
Runs in the web app and in a mobile WebView
|  | 
Media tools | 
ffmpeg, ffprobe; Calibre’s ebook-convert as a separate program | 
Audio probing, chunking, chapters; format conversion
|  | 
Packaging | 
One container image (server + worker + web build) plus Postgres | 
Simple Dokploy and Docker Compose installs
## Server and worker
One codebase runs as two processes from the same image: the server answers requests, and the worker runs long jobs. Both talk only to Postgres and file storage, so either can restart without losing work.
### Service layer
All behavior lives in one service layer (packages/core): plain TypeScript functions such as books.update, shelves.addBooks, annotations.create, jobs.requestNarration. Each function has a zod input schema, a permission check, and a short description.
The REST API, the MCP server and the librarian’s tools are all generated from this one list. This is how “the AI can do anything the UI can” stays true: a feature that exists in the service layer is automatically an API route, an MCP tool and a librarian tool. A test fails the build if any service function is missing from any of the three.
### Server process
Serves the REST API, the MCP endpoint, the sync endpoints, and the built web app.
Streams book files and audio with HTTP range requests, so the reader and player can seek without downloading whole files.
Never runs anything slow. It queues a job and returns.
### Worker process
Pulls jobs from the Postgres queue: imports, file scans, metadata fetches, transcription, alignment, narration, PDF-to-EPUB, embeddings, backups.
AI jobs run as LangGraph workflows with a Postgres checkpointer, so a 10-hour narration job resumes from its last finished chapter after a restart or crash.
Concurrency limits per job type (for example, two narrations at a time) keep a small server responsive.
Reports progress, cost so far and logs to the jobs table, which the apps show live.
### Heavy jobs require approval
Every heavy job (transcription, narration, PDF to EPUB, embedding a book) has two steps: estimate (returns the estimated cost and time plus a cost ceiling, and spends nothing) and start (requires the estimate’s ID, which the UI only sends after the owner approves the ceiling, as in “Approve up to $64” for an estimate of about $58). The ceiling is the estimate plus 10%, rounded up to whole dollars, and is stored with the estimate in cost_estimates. The worker refuses heavy jobs without an approved estimate. Before each chunk it checks the cost so far plus the next chunk against the ceiling; if the job would pass it, the job pauses until the owner approves a new ceiling. A ceiling may be larger than what is left of the monthly limit: the approval sheet says so, shows what’s left and warns first (“Approving lets this one job spend up to $64”); approving lets that one job go past the limit, up to its ceiling. Quick requests (librarian answers, AI-made cards, summaries) skip the estimate: each model call is checked against the monthly spending limit and refused once the limit is reached.
### Stopping a running job
Stop on the book page calls jobs.cancel. The worker stops at the next chunk boundary, discards the partial output (a new audiobook’s audio is deleted; the existing edition is untouched) and keeps the usage already reported, so the owner pays for the work done and never for the rest of the ceiling; Stop adds no new charge, and nothing already spent is refunded. The Stop confirmation reads the job’s cost so far from the jobs table (“You’ve already been charged $4.20”). Turning AI features off blocks new requests and new jobs; an approved job that is already running carries on until it finishes or is stopped.
### Spending
One monthly spending total, the sum of ai_usage for the month, is the only spending figure the apps show. Settings (“$3.10 of your $10 monthly limit”), the approval sheet (“$6.90 left”) and the Stop confirmation all read it from one service function, ai.spending, so they always agree. Heavy jobs write their usage as each chunk finishes, so the total includes a running job’s charges so far: the running-job card shows “$4.20 so far · up to $64 · about 3 hours left”, and the “left” figures in Settings and on the approval sheet already include it.
## Data and search
Postgres is the only stateful service. It holds the catalog, user data, search indexes, vectors, the job queue and LangGraph checkpoints, so a backup of Postgres plus the library folder is a complete backup.
### Main tables
|  | 
Area | 
Tables | 
Notes
|  | 
Catalog | 
books, editions, files, file_versions, companions, authors, narrators, series, tags | 
Mirrors the feature design’s book → edition → file → version model
|  | 
Linking | 
book_links, link_candidates | 
Candidates hold match evidence for the Needs a look list
|  | 
Text | 
text_segments | 
Ebook text split into sentences with a stable locator (EPUB CFI or PDF page and offset)
|  | 
Audio | 
audio_tracks, chapters, transcripts, transcript_words | 
Word timings from speech-to-text
|  | 
Sync | 
alignments, alignment_spans | 
Sentence (or spoken phrase) ↔ audio time ranges, the covered text ranges, and a coverage score
|  | 
Reading | 
progress, reading_sessions, bookmarks, highlights, notes | 
Positions stored as a shared locator, one progress row per edition (see below)
|  | 
Study | 
decks, cards, card_reviews | 
Reviews are append-only; the schedule is recomputed from them (see Review scheduling)
|  | 
AI | 
conversations, messages, ai_usage, cost_estimates | 
Usage per job and month, summed into one spending total; cost_estimates holds each approved ceiling. The librarian’s name is a setting
|  | 
System | 
jobs, job_events, users, sessions, api_tokens, oauth_clients, devices, change_log, settings | 
change_log drives offline sync
### Positions
A position is a single locator type used everywhere: { edition, cfi?, page?, offset?, audioMs? }. For linked books with an alignment, any text locator converts to an audio time and back through alignment_spans. Without an alignment, conversion falls back to chapter boundaries. Progress is kept per edition, so a linked book has a reading position (the last sentence read in the ebook) and a listening position (the audiobook time), stored and synced separately. Read opens the ebook at its own position and never converts from the audio; conversion happens only when the owner switches on purpose, such as turning on read-along. When the other edition’s position is further along, the app shows a dismissible one-tap prompt (in the player: “You read further in the ebook · Jump there”; in the reader: “You listened further · Jump to …”); it never jumps on its own. The librarian’s spoiler boundary is the further of the two, converted to a text position.
### Review scheduling
The scheduler is FSRS, through the MIT-licensed ts-fsrs library, with a default target retention of 90% (adjustable later). Once there is enough review history, its parameters are tuned from the owner’s own reviews. Again uses a 10-minute learning step: Again makes the card due 10 minutes later, so it comes back later in the same session or day. Study then says when it returns (“2 Moby-Dick cards come back in 10 minutes”) and the deck lists it first under Later. Each grade button shows the interval that grade would give (Again 10 min, Hard 1 day, Good 3 days, Easy 6 days), computed before grading. Undo appends a marker to card_reviews that voids the last review and restores only that card’s previous state, so later edits and deletions stay. New cards have a daily limit (10, 20 or 30); reviews have none, because a review cap only builds a backlog (Anki has one but advises keeping it high), and the new-card limit is what paces future workload.
### Full-text search
Postgres full-text search over text_segments, transcripts, metadata, highlights, notes and cards, with weighted fields (title over body) and language-aware stemming per book.
The pg_trgm extension adds typo-tolerant matching for titles and names.
Results return the locator, so a hit opens at the exact sentence or audio time.
### Meaning search
Text is embedded in chunks of about 300 words with overlap, stored in pgvector with an HNSW index.
Queries combine full-text and vector scores (hybrid ranking), then group by book.
Embedding a book is a paid job like any other: it runs on demand, with an estimate, and the book is searchable by keyword until it is embedded.
The embedding model is recorded per chunk, so changing models re-embeds only on request.
### Why Postgres alone
One service is easier to install, back up and reason about than Postgres plus a search engine plus a queue. If full-text search quality falls short at scale, a dedicated search engine can be added later behind the same search service function.
## File storage
Books live in readable folders that still make sense without Carrel, on either a local disk volume or S3-compatible object storage.
### Layout
```

The bracketed ID is Carrel’s stable book ID, so renaming a title or author moves the folder without breaking anything.
book.json is rewritten on every metadata change. If the database were lost, the library could be re-imported from these files with titles, links and identifiers intact.
Originals are never modified. A file’s SHA-256 hash is stored at import, which also catches duplicates.
Transcripts, alignments and embeddings live in Postgres, not in the folder; they can be regenerated.
### Storage backends
|  | 
Backend | 
Use | 
Notes
|  | 
Local disk volume | 
Default | 
Mounted into the container; served with HTTP range requests
|  | 
S3-compatible (AWS S3, Cloudflare R2, Backblaze B2, MinIO) | 
Optional | 
Same folder layout as object keys; downloads use short-lived signed URLs
Both sit behind one storage interface (put, get with byte ranges, list, move, signedUrl), so the rest of Carrel never knows which is in use.
The owner’s server. The Hostinger VPS (KVM 2: 2 vCPUs, 8 GB RAM, 100 GB disk) also runs Ubuntu, Dokploy, Docker images and Postgres, which leaves roughly 60–70 GB for books. Ebooks fit easily; a large audiobook collection and AI narration may not. Plan: start on the local volume if the library is under about 50 GB, and move files to S3-compatible storage (Backblaze B2 or Cloudflare R2) when it grows past that. Postgres and transcode scratch space stay local either way. Backups go off the server, never onto the same disk.
### Import sources
Calibre libraries, Libation folders and other folders are read-only sources, added in settings. Import copies files into the library (or moves them, if the owner chooses), so the source can be deleted afterwards. Sources are watched for file changes, rescanned on a schedule as a fallback, and can be scanned on demand. Everything found is imported right away, as Plex does; there is no review queue. Uncertain matches are flagged on the book and listed under Needs a look.
## AI layer
All AI goes through one internal package (packages/ai) built on LangChain.js. It owns model selection, cost estimates, usage tracking and tracing, so no other code calls a model provider directly.
### Model access
OpenRouter is the default because one key covers every kind of model Carrel needs. As of December 2026 its API includes:
|  | 
Need | 
OpenRouter endpoint | 
Notes
|  | 
Librarian, flashcards, PDF cleanup | 
Chat completions (OpenAI-compatible) | 
Any model, including Claude
|  | 
Meaning search | 
/api/v1/embeddings | 
Several embedding models
|  | 
Transcription | 
/api/v1/audio/transcriptions | 
Word-level timestamps on models that support them; uploads capped at roughly 25 MB, so the worker splits audiobooks into chunks
|  | 
Narration | 
/api/v1/audio/speech | 
ElevenLabs, Gemini, Fish Audio, MiniMax and others; word timestamps returned with the audio
Sources: ElevenLabs on OpenRouter, speech-to-text guide, text-to-speech guide, embeddings API.
Each job type has its own provider and model setting, so an owner can point narration at ElevenLabs directly while keeping chat on OpenRouter. Supported at launch: OpenRouter, Anthropic, OpenAI and ElevenLabs. More are added through LangChain’s existing integrations.
### Default models
Starting defaults, all through OpenRouter. They are a reasonable first pick, not a benchmark result: LangSmith datasets and evals compare alternatives on quality, speed and cost before 1.0, and every job type can be changed in settings.
|  | 
Job | 
Default | 
Cheaper or higher-quality option
|  | 
Librarian chat | 
anthropic/claude-sonnet-5.5 | 
claude-opus-5.5 for hard questions
|  | 
Card checks, metadata cleanup, small tasks | 
anthropic/claude-haiku-5.5 | 
—
|  | 
PDF to EPUB structure | 
anthropic/claude-sonnet-5.5 | 
claude-opus-5.5 for difficult layouts
|  | 
Embeddings | 
mongodb/voyage-4 | 
voyage-4-large or openai/text-embedding-3-large
|  | 
Transcription | 
elevenlabs/scribe-v2 | 
openai/whisper-large-v3-turbo (much cheaper)
|  | 
Narration | 
elevenlabs/eleven-v4-turbo | 
eleven-v4 or eleven-v3 (higher quality, twice the price)
Changing the embedding model means re-embedding the library, so it is the one default to settle early. Read-along needs word timestamps from transcription and narration; the spikes confirm each default returns them through OpenRouter.
### Librarian
Built with Deep Agents (JS): an agent harness on LangGraph with planning, sub-agents and context management already handled.
Its tools are the service layer’s functions, loaded the same way an outside client would load them: through Carrel’s own MCP server, using LangChain’s MCP adapters. Dogfooding the MCP endpoint keeps it complete.
Write actions are wrapped in human-in-the-loop interrupts: the agent proposes, the app shows a confirmation card, and the graph resumes on approval.
Retrieval: hybrid search over the current book (respecting spoiler protection, which filters out segments past the furthest point reached in the ebook or the audiobook) and over the library.
In version 1 the only owner-editable part of the prompt is the librarian’s name (Carrel by default), stored in settings. Rules (citations, spoilers, approvals) live in a separate, non-editable prompt layer. Personas are tabled (see Future versions).
Conversations are LangGraph threads checkpointed in Postgres. The apps list them as a searchable chat history, sorted by last activity; a new chat is saved only once it has a message.
Citations carry the locators of the quoted phrases, so the reader opens with those phrases underlined without moving the saved reading position.
### Workflows
Long AI jobs (transcription, alignment, narration, PDF to EPUB, flashcard drafting) are LangGraph graphs run by the worker. Checkpoints after each chapter or chunk make them resumable and let the UI show exact progress.
### Flashcard drafting
The twenty rules of formulating knowledge are packaged as a reusable skill (prompt and examples) that both the librarian and the “make cards from this chapter” job load. Drafted cards are checked against the rules (one fact, short answer, no enumerations) by a second, cheaper model pass, then saved straight to the deck as ordinary cards, with no AI label and no accept step. Drafting is a quick request: no estimate or approval, and its usage counts toward the monthly limit.
### Tracing and evals
LangSmith tracing turns on when the owner sets a LangSmith API key; otherwise nothing is sent. This keeps “no phoning home” true for other self-hosters.
For development, LangSmith datasets and evals cover the librarian (citations correct, no spoilers), flashcard quality and PDF-to-EPUB cleanup.
### Cost estimates
Estimates come from the provider’s listed prices and the job’s size: characters for narration, audio minutes for transcription, tokens for chat and embeddings. Actual usage, as reported by the provider, is written to ai_usage for the monthly view.
## API, MCP and sign-in
The REST API and the MCP server are two faces of the same service layer, behind one sign-in system.
### REST API
Versioned under /api/v1, JSON, described by an OpenAPI 3.1 document generated from the zod schemas and published at /api/openapi.json.
A typed TypeScript client generated from that document is shared by the web and mobile apps (packages/client).
File and audio streaming endpoints support HTTP range requests and conditional requests (ETag).
Live updates (job progress, sync nudges) over server-sent events.
### MCP server
Served at /mcp over the Streamable HTTP transport, using the official MCP TypeScript SDK.
Tools are generated from the service layer. Read tools are available to any connected client; write tools appear only when the owner grants write access to that client.
Passage tools return text with a citation (book, chapter, locator) and a deep link (https://<host>/open?...) that opens the app at that spot.
Size limits: passages and chapters, never a whole book in one call. Paid tools (narration, transcription) are not exposed over MCP at launch.
Reachable from Claude.ai, Claude Desktop and Claude Code because Carrel runs at a public domain (see Deployment).
### Sign-in
|  | 
Who | 
Method
|  | 
Owner in the web app | 
Password plus optional passkey; sessions in secure cookies
|  | 
Owner in the Android app | 
Same sign-in in an in-app browser; the app receives a long-lived device token, revocable from the devices list
|  | 
Scripts | 
Personal API tokens, scoped read or read/write
|  | 
Claude.ai and other remote MCP clients | 
OAuth 2.1 with dynamic client registration, as the MCP authorization spec requires; the owner approves each client and its scopes on a consent screen
Better Auth is the candidate library because it covers passwords, passkeys, API keys and acting as an OAuth provider in one MIT-licensed package; the spike confirms its MCP OAuth support against Claude.ai’s connector flow.
### Hardening for a public endpoint
Rate limits on sign-in, OAuth and MCP routes.
No public pages besides sign-in and the OAuth consent screen.
Security headers and strict CORS (web app origin only; MCP and API use tokens, not cookies).
An audit log of API, MCP and OAuth activity, shown in settings.
## Clients
Two app shells share most of their logic. The web app covers desktop (installable on Linux) and administration; the Expo app covers Android, and later iOS.
### Shared packages
|  | 
Package | 
Contents | 
Used by
|  | 
packages/client | 
Generated API client and types | 
Web, mobile, worker tests
|  | 
packages/sync | 
Offline store schema, change queue, sync protocol | 
Mobile only
|  | 
packages/reader | 
EPUB and PDF reader: rendering, pagination, themes, highlights, read-along highlighting, locators | 
Web directly; mobile inside a WebView
|  | 
packages/ui-tokens | 
Colors, type scale and spacing as one shared Tailwind theme, used by the web app and NativeWind | 
Web and mobile
packages/ui-tokens starts from the tokens the reviewed Android prototype settled on. Type scale: display 32/40, title 22/28 semibold, heading 18/24 semibold, body 16/24, caption 14/20, label 12/16 medium (labels only) and times 13/18 tabular; the reader uses Literata 18/28. Progress bars are 4 px with no minimum fill.
|  | 
Token | 
Light | 
Dark | 
Use
|  | 
track | 
#bdbdb6 | 
#4a4a51 | 
Passive progress bars
|  | 
track-strong | 
#8e8e87 | 
#6a6a72 | 
Seek slider only
|  | 
progress | 
#164838 | 
#81e0c5 | 
Filled part of bars and sliders
|  | 
tonal | 
#e3f1ec | 
#16302a | 
Tonal cards, such as the Study summary and a running job
|  | 
spoken | 
#cdebe0 | 
#1f4a3e | 
Read-along tint on the spoken phrase
### Web app
React with Vite, TanStack Router and TanStack Query; built to static files that the server serves.
Styled with Tailwind CSS v4 through its Vite plugin, using the shared theme from packages/ui-tokens.
Uses the browser’s media element and Media Session API for audio.
Installable as an app from the browser (a web manifest). It has no offline mode; offline is a phone-app feature.
The librarian opens the same way as on the phone: a sparkle in the Library and Study top bars and “Ask Carrel” on the book page, none on Settings. On wide screens the chat opens as a right-hand side panel; in narrow windows, as a full page.
### Android app (Expo)
Expo with Expo Router, built with Expo’s local build tools on Linux; no paid Expo services required.
Library, player, flashcards, notes and settings are native React Native screens. The tabs are Library, Study and Settings. When AI is on, the librarian opens from a sparkle button in the Library and Study top bars and from an “Ask Carrel” extended FAB on the book page; Settings has none. The mini player shows on the three tabs, the deck and Sources, and hides on the reader, full player, review, librarian and book page.
Styled with NativeWind, which compiles Tailwind classes to React Native styles, so screens use the same class names and theme as the web app. Target NativeWind v5 (Tailwind v4, the same version as the web app), pinned to an exact version while it is a release candidate. The fallback is NativeWind v4, which is stable but uses Tailwind v3.
The reader is packages/reader running in react-native-webview, talking to the app over a message bridge (locators, highlights, “play from here”, read-along ticks). Book files load from local storage when downloaded.
Tailwind styles the app’s own screens and controls, not book pages. Book typography and reading themes (light, sepia, dark) are the reader’s own CSS, built from the same color tokens.
Audio: react-native-audio-browser (MIT) for playback, background audio, lock-screen controls, chapters and the Android Auto browse tree (Continue listening, Recent, Shelves, Downloaded). A small Carrel audio interface wraps it, so the fallback (a Kotlin Expo module on Google’s Media3 library) can replace it without touching screens.
Downloads: expo-file-system background downloads into app storage, tracked in the local database; audio downloads include the alignment data so read-along works offline.
Voice questions for the librarian: record with the microphone, transcribe on the server.
### Reader engine
The spike compares foliate-js (MIT) and Readium’s TypeScript toolkit (BSD-3) on: EPUB 3 media overlay playback, CFI support, pagination quality on phones, large-book performance, and how easily highlights and read-along highlighting can be added. PDFs use pdf.js, with a reflow view built from extracted text.
## Offline sync
The Android app works from its own local database and syncs with the server through a simple change log. Carrel uses its own protocol rather than a sync engine, because the data is small, single-user, and has clear merge rules.
### What lives on the phone
The full catalog (metadata and covers, not files), so browsing and keyword search over titles work offline.
Progress, bookmarks, highlights, notes, decks, cards and review history for all books.
Downloaded books: their files, text segments (for in-book search), and alignment data.
### Protocol
Every change on the server writes a row to change_log with an increasing sequence number.
Pull: the app asks for changes since its last sequence number and applies them in order.
Push: changes made on the phone go into a local outbox, each with a client-generated ID, and are sent in batches. Pushes are idempotent, so a retry after a dropped connection is safe.
The server applies the merge rules below, writes the results to change_log, and returns the new sequence number.
Sync runs on app open, after each local change (debounced), on reconnect, and when the server sends a nudge over server-sent events.
### Merge rules
|  | 
Data | 
Rule
|  | 
Reading and listening progress | 
Furthest position wins, separately for the reading position and the listening position; the app offers “jump back” if this device was behind
|  | 
Highlights, notes, bookmarks | 
Merge by ID; edits are last-writer-wins per field; deletions are kept as markers
|  | 
Card reviews | 
Append-only; never conflict; the schedule is recomputed from all reviews
|  | 
Cards and decks | 
Last-writer-wins per field
|  | 
Catalog and metadata | 
Server is the source of truth; the phone does not edit it offline
### Limits
Edits that need the server (metadata, imports, AI jobs) are disabled offline, with a clear explanation.
If a phone has been offline so long that the change log has been trimmed, it performs a full resync of its local data.
## Media pipelines
Each pipeline is a worker job. Only import is free; every other pipeline is a paid job that needs an approved estimate.
### Import (free)
Hash the file and check for duplicates.
Read metadata: Calibre’s metadata.opf and database, EPUB package metadata, M4B and MP3 tags, folder names (including [ASIN]).
Probe audio with ffprobe for duration and chapters; join a folder of MP3s into one ordered track list.
Extract EPUB text into text_segments (sentence-split, with CFIs); extract PDF text with pdf.js, or mark the PDF as scanned.
Copy or move files into the library layout and write book.json.
Run linking: identifier match, then normalized title and author. Strong matches link automatically; others are imported unlinked and listed under Needs a look.
### Transcription (paid)
Split the audiobook into chunks with ffmpeg (mono, compressed, under the provider’s size limit, cut at silences near chapter boundaries).
Send each chunk to the chosen speech-to-text model with word timestamps and the book’s names as key terms.
Offset each chunk’s word times and store them in transcript_words.
Checkpoint after every chunk; a restart resumes where it stopped.
### Read-along alignment (paid only for transcription)
Alignment itself is local computation; its only cost is the transcript.
Normalize ebook sentences and transcript words (case, punctuation, numbers spelled out).
Anchor: find long exact word runs shared by both, chapter by chapter.
Fill between anchors with a sequence alignment that tolerates small differences.
Write sentence-to-time spans to alignment_spans and compute coverage (share of sentences matched, share of audio used).
On request, export an EPUB 3 with media overlays (SMIL files pointing at the audio).
Spans can be finer than a sentence: a long sentence is split at the narrator’s pauses, so the highlight follows the spoken phrase. The reader uses the covered ranges directly: inside them it marks the spoken phrase with a tint and a margin rule, and outside them it highlights nothing and the read-along bar says the text isn’t synced there.
Storyteller’s published write-ups on forced alignment are prior art worth reading before implementation; its license must be checked before reusing any code.
### Narration (paid)
Build the narration script from text_segments, applying the per-book pronunciation list and skip rules (front matter, footnotes).
Send text in chapter-sized pieces to the chosen text-to-speech model, requesting word timestamps.
Join pieces with ffmpeg into one M4B with chapters and cover.
Build the alignment directly from the returned timestamps, so read-along is exact without transcription.
Built early (December 2026, ahead of Phase 3), through OpenRouter only. ElevenLabs voices (Eleven v4 Turbo, v4) return word timestamps, so their read-along follows each phrase. Microsoft MAI-Voice voices return none through OpenRouter, so Carrel narrates them one paragraph per request and times each clip with ffprobe: their read-along follows each paragraph. Prices seen: $0.04 and $0.08 per 1,000 characters for Eleven v4 Turbo and v4, $0.015 and $0.022 for MAI-Voice 2.1 Flash and 2.1. ElevenLabs requests stay under 4,000 characters because OpenRouter caps buffered responses with word timings at 10 MiB. The job is a LangGraph.js graph with the Postgres checkpointer, one chapter per step. Details: docs/NARRATION-PLAN.md and docs/CONTRACT-CHANGES.md.
Save as a new audiobook edition marked “AI narration”.
### PDF to EPUB (paid)
Extract text and layout per page (pdf.js); OCR scanned pages with a vision model.
Remove headers, footers and page numbers; rejoin split words and paragraphs (rules first, model only for ambiguous cases).
A model pass rebuilds structure: parts, chapters, headings, block quotes, poetry, footnotes as linked endnotes.
Assemble the EPUB, validate it with EPUBCheck, and generate a page-by-page before/after preview.
Save as a new version; the conversion settings are stored so it can be re-run.
This pipeline mirrors the manual conversions done earlier (such as The Tao of Seneca), as a LangGraph workflow with a checkpoint per chapter.
## Deployment
Carrel deploys as a Docker Compose app, with Dokploy as the first-party, documented path. It runs at a public domain over HTTPS, behind sign-in. Tailscale is set aside for now.
### What ships
One image, ghcr.io/oddrationale/carrel, multi-arch (amd64 and arm64). It contains the server, the worker, the built web app, ffmpeg, and Calibre’s command-line tools. The command picks the role: carrel server or carrel worker.
Postgres with pgvector, using the official pgvector image.
A docker-compose.yml with three services (server, worker, postgres), named volumes for the library and the database, and a health check on the server.
### Dokploy
Create a Compose app in Dokploy from Carrel’s repository or from the published compose file.
Attach a domain in Dokploy; its built-in Traefik proxy handles HTTPS certificates.
Settings come from environment variables: the public URL, a session secret, and optional storage and AI keys. Everything else is configured in the app’s first-run setup.
Logs go to standard output, where Dokploy shows them; Dokploy’s health checks use /healthz.
Later: publish a Dokploy template so installation is one click.
### First run
Visit the domain and create the owner account.
Choose storage: the mounted volume (default) or S3-compatible.
Add sources in settings (a Calibre library path, an audiobook folder); the first scan imports everything in them.
Optionally add AI keys; every AI feature stays off until enabled.
### Upgrades and backups
Database migrations run automatically when the server starts; the worker waits for them.
A scheduled backup job writes a Postgres dump to the library volume (or bucket), keeping the last 7 daily and 4 weekly dumps. The library files themselves are backed up with the host’s normal tools.
A documented restore procedure, tested in CI against a sample library.
### Sizing
A small server (2 vCPU, 4 GB RAM) is enough for one user; storage is the real limit. Audiobooks average a few hundred megabytes each, so the library volume should be sized for the audiobook collection first.
## Repository, CI and releases
One public, MIT-licensed GitHub repository holds everything.
```

### Testing
Unit tests with Vitest across packages.
Integration tests against a real Postgres (Testcontainers) with a small sample library of public domain ebooks and audiobooks.
A parity test: every service function appears as an API route, an MCP tool and a librarian tool.
End-to-end web tests with Playwright; key Android flows on an emulator.
AI tests use recorded responses by default; live LangSmith evals run on demand.
### CI and releases
GitHub Actions: lint, type-check, test on every pull request.
On a version tag: build and push the multi-arch image to GitHub Container Registry, build a signed release APK with Expo’s local build, and attach the APK to the GitHub release with notes.
Semantic versioning; the server and app check each other’s API version and warn on a mismatch.
### Android distribution
Now: sideloaded APK from GitHub Releases (Obtainium can track releases for automatic updates). Android Auto hides sideloaded apps unless its developer settings have “Unknown sources” enabled, so the install guide covers that step.
Later: Google Play, which removes the Android Auto step. It needs a Play developer account, a privacy policy, and Google’s review of the Android Auto media app.
## Risks and early spikes
Five choices rest on assumptions that a short spike should confirm before the work that depends on them starts.
|  | 
Spike | 
Question | 
Pass if | 
Fallback | 
Before
|  | 
Android Auto audio | 
Does react-native-audio-browser play downloaded files, seek fast in a 15-hour M4B, and show chapters and shelves in Android Auto? | 
All three work on a real phone and car (or the Desktop Head Unit emulator) | 
Kotlin Expo module on Media3 | 
Phase 2
|  | 
Reader engine | 
foliate-js or Readium for highlights, CFIs, media overlays and phone pagination? | 
One handles a 1,000-page EPUB smoothly in a phone WebView | 
Use the other; pdf.js reflow for PDFs either way | 
Phase 1
|  | 
MCP sign-in | 
Does Better Auth’s OAuth provider work with Claude.ai’s custom connector flow? | 
Claude.ai connects, lists tools, and a revoked client loses access | 
Hand-written OAuth endpoints with a standard library | 
Phase 2
|  | 
Transcription and alignment | 
Do OpenRouter speech-to-text word timestamps align well enough for sentence-level read-along? | 
Over 95% of sentences matched on two of the linked books | 
Use a provider directly, or add a local alignment refinement step | 
Phase 3
|  | 
Postgres search | 
Is Postgres full-text plus pgvector good enough for full-text and meaning search across the library? | 
Relevant passages in the top 5 for a set of test queries | 
Add a dedicated search engine behind the search service | 
Phase 2
Other risks:
Android Auto review on Google Play. Media apps are reviewed for driver distraction; acceptable while sideloading, real work before Play.
Provider changes. OpenRouter’s audio APIs are new (2026). Direct provider keys are supported from launch so a change there doesn’t block narration or transcription.
NativeWind v5 is a release candidate. It is tied to specific Expo and React Native versions. Pin it exactly and upgrade it together with Expo; if it causes trouble, drop back to stable v4 (Tailwind v3) until v5 is final.
Storage growth. Narrated audiobooks and versions add up; the storage screen and a per-book size view make this visible.
## Future versions
Librarian personas. Named-character presets (Mrs. Phelps, Lucien, Jorge of Burgos, Rupert Giles) and owner-written personalities are tabled for a later version; version 1 stores only the librarian’s name, in settings. When personas return, they add a librarian_profiles table (name, voice, verbosity, a preview answer) and a persona layer in the system prompt above the fixed rules layer, and each conversation records the persona it was written in.
## Decided questions
Default models. Starting defaults are listed under AI layer → Default models. LangSmith evals compare alternatives before 1.0.
Job queue library. pg-boss. Its queue policies (one active job per book, one pending backup), throttling, retries with backoff, dead-letter queues, cron schedules and job cancellation cover Carrel’s needs without custom code. graphile-worker is faster, but Carrel runs few, long jobs, so speed doesn’t matter.
GitHub home. A personal account: repository github.com/oddrationale/carrel, image ghcr.io/oddrationale/carrel.
Server disk. The VPS has a 100 GB disk, shared with everything else on it. The local volume stays the default; switch to S3-compatible storage once the library passes about 50 GB (see File storage).
Web offline mode. Offline is only for the apps. The web app always needs the server.
Prototype review (2026-12-19). The reviewed Android prototype changed what this design supports: heavy jobs are approved up to a ceiling and pause to ask again; Stop charges for work done; one spending total feeds Settings, approval and Stop; reading and listening positions are kept per edition; Again uses a 10-minute learning step with Undo; read-along spans can be per spoken phrase; the librarian’s name is a setting and personas are tabled; the shared design tokens follow the prototype.
Cost ceiling and spending (2026-12-19). The ceiling is the estimate plus 10%, rounded up to whole dollars (about $58 → up to $64). One approved heavy job may go past the monthly limit after the sheet warns; chats and AI-made cards still stop at the limit. Job charges count toward the monthly total as they happen; Stop adds nothing and refunds nothing.
Spaced repetition (2026-12-19). FSRS through ts-fsrs (MIT), 90% default target retention, parameters tuned from the owner’s review history once there is enough data. Again is a 10-minute learning step. New cards are limited to 10, 20 or 30 a day; reviews are never capped.
Reading and listening positions (2026-12-19). Kept separately per edition. When the other is further along, a dismissible one-tap prompt offers the jump; it never happens on its own.
Web librarian (2026-12-19). Same entry points as the phone; a right-hand side panel on wide screens, a full page in narrow windows.