/**
 * Carrel API contract (first build), as zod schemas.
 * Mirrors the wiki's First-build-plan "API contract". Additions are listed on its API-changes page.
 * IDs are UUID strings, times are ISO strings, durations are milliseconds.
 *
 * Framework-free: only depends on zod, so it works in Node, Vite and React Native.
 */
import { z } from 'zod';
import { LibrarianSettings } from './librarian.js';

export const API_PREFIX = '/api/v1';

const id = z.string();
const isoTime = z.string();

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export const ApiErrorBody = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
  }),
});

// ---------------------------------------------------------------------------
// Core types
// ---------------------------------------------------------------------------

export const Author = z.object({ id, name: z.string() });

export const EditionKind = z.enum(['ebook', 'audiobook']);

export const EditionFormat = z.enum(['epub', 'pdf', 'm4b', 'mp3', 'm4a', 'kfx', 'other']);

export const Locator = z.object({
  editionId: z.string(),
  href: z.string().optional(),
  cfi: z.string().optional(),
  /** 0..1 of the edition */
  fraction: z.number().min(0).max(1).optional(),
  audioMs: z.number().min(0).optional(),
  /** Paragraph index within `href` (same numbering as SearchResult passages). Addition. */
  para: z.number().int().min(0).optional(),
});

export const Progress = z.object({
  editionId: z.string(),
  locator: Locator,
  fraction: z.number().min(0).max(1),
  /** e.g. "Chapter 1" */
  label: z.string(),
  updatedAt: isoTime,
  device: z.string().optional(),
});

export const EditionFile = z.object({
  id,
  name: z.string(),
  sizeBytes: z.number(),
  mime: z.string(),
  /** /api/v1/files/:id */
  url: z.string(),
});

/** Set on audiobooks Carrel narrated (Addition). */
export const EditionNarration = z.object({
  provider: z.enum(['elevenlabs', 'fish', 'microsoft']),
  /** OpenRouter model id, e.g. "elevenlabs/eleven-v4-turbo" */
  model: z.string(),
  /** Provider voice id, e.g. "sarah" or "en-US-Harper:MAI-Voice-2.1-Flash" */
  voice: z.string(),
  /** Display name, e.g. "Sarah" */
  voiceName: z.string(),
});

/** Who or what made an edition, a chapter's audio or derived content (Addition). AI-made = `model` is set. */
export const ProvenanceMadeBy = z.enum(['import', 'owner', 'librarian']);
export const Provenance = z.object({
  /** import = found in a source folder; owner = added by the owner; librarian = made by an AI agent */
  madeBy: ProvenanceMadeBy,
  /** e.g. "openrouter", "elevenlabs", "audible" */
  service: z.string().max(100).optional(),
  /** e.g. "elevenlabs", "microsoft" */
  provider: z.string().max(100).optional(),
  model: z.string().max(200).optional(),
  /** Provider voice id */
  voice: z.string().max(200).optional(),
  /** Display name, e.g. "Sarah" */
  voiceName: z.string().max(200).optional(),
  costUsd: z.number().min(0).optional(),
  note: z.string().max(2000).optional(),
  /** Addition: the agent that made it, e.g. "Claude Code" */
  agent: z.string().max(100).optional(),
});

/** One file of an audiobook made from chapter audio (Addition). Times are whole-book. */
export const AudioSegment = z.object({
  index: z.number(),
  fileId: z.string(),
  title: z.string(),
  startMs: z.number(),
  durationMs: z.number(),
  /** Where this chapter's audio came from; absent = same as the edition. */
  provenance: Provenance.optional(),
});

/**
 * How much of the book an edition is. full = the whole text; excerpt = only a part of it, such as one
 * chapter's audio; adaptation = rewritten or condensed; companion = something that goes with the book, such
 * as a workbook or a course handout (Addition). Only places in the full text say how far the reader is.
 */
export const EditionExtent = z.enum(['full', 'excerpt', 'adaptation', 'companion']);

export const Edition = z.object({
  id,
  kind: EditionKind,
  format: EditionFormat,
  title: z.string(),
  narrators: z.array(z.string()),
  durationMs: z.number().optional(),
  sizeBytes: z.number(),
  files: z.array(EditionFile),
  progress: Progress.optional(),
  /** Addition: the book this edition belongs to. */
  bookId: z.string().optional(),
  /** Addition: page count for PDFs. */
  pageCount: z.number().optional(),
  /** Addition: present on AI-narrated audiobooks ("AI narration · <voiceName>"). */
  narration: EditionNarration.optional(),
  /** Addition: where this edition came from. */
  provenance: Provenance.optional(),
  /** Addition: the edition this one was made from (e.g. the ebook a narration was read from). */
  sourceEditionId: z.string().optional(),
  /** Addition: goes up each time chapter audio is added or replaced (starts at 1). */
  version: z.number().optional(),
  /** Addition: true when the owner chose this edition to open for its kind. */
  preferred: z.boolean().optional(),
  /** Addition: audiobooks made from chapter audio list their parts, each with its provenance. */
  segments: z.array(AudioSegment).optional(),
  /** Addition: audio that newer chapter audio replaced, kept until removed (not played). */
  replacedFiles: z.array(EditionFile).optional(),
  /** Addition: true when the audiobook has a transcript (GET /editions/:id/transcript). */
  hasTranscript: z.boolean().optional(),
  /** Addition: set when this isn't the full book. It then never counts as the reader's place in it. */
  extent: EditionExtent.optional(),
  /** Addition: true when it was a book of its own before it was moved into this one. */
  wasBook: z.boolean().optional(),
});

/** Part of a book an item covers. Empty = the whole book. */
export const DerivedScope = z.object({
  editionId: z.string().optional(),
  /** Chapter label, e.g. "Chapter 3" */
  chapter: z.string().max(500).optional(),
  start: Locator.optional(),
  end: Locator.optional(),
});

const derivedKind = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,39}$/, 'Use lower-case letters, digits and underscores.');
const derivedFormat = z
  .string()
  .regex(/^[a-z0-9][a-z0-9.+-]{0,29}$/, 'Use a short format name such as markdown or json.');

export const DerivedVersionInfo = z.object({
  version: z.number(),
  createdAt: isoTime,
  provenance: Provenance,
  format: z.string(),
  sizeBytes: z.number(),
});

/** Something made from a book: a summary, chapter notes, a transcript, read-along data, … */
export const DerivedItem = z.object({
  id,
  bookId: z.string(),
  /** summary | chapter_notes | study_guide | transcript | read_along | … (show unknown kinds generically) */
  kind: z.string(),
  title: z.string(),
  scope: DerivedScope,
  /** Editions it was made from */
  sources: z.array(z.string()),
  /** How far into the book it reaches, 0..1; hide it past the reader's furthest place */
  reaches: z.number().optional(),
  /** The current (newest) version and how many are kept */
  version: z.number(),
  versions: z.number(),
  provenance: Provenance,
  format: z.string(),
  sizeBytes: z.number(),
  /** The raw content of the current version (?version=n for an older one) */
  contentUrl: z.string(),
  createdAt: isoTime,
  updatedAt: isoTime,
});

export const BookProgressSummary = z.object({
  kind: EditionKind,
  fraction: z.number(),
  label: z.string(),
  updatedAt: isoTime,
});

export const BookSummary = z.object({
  id,
  title: z.string(),
  sortTitle: z.string(),
  authors: z.array(Author),
  year: z.number().optional(),
  coverUrl: z.string().optional(),
  /** Placeholder background colour */
  coverColor: z.string(),
  hasEbook: z.boolean(),
  hasAudiobook: z.boolean(),
  /** Most recent of reading/listening */
  progress: BookProgressSummary.optional(),
  addedAt: isoTime,
  needsLook: z.boolean(),
  /** Addition: ink colour that reads on coverColor. */
  coverInk: z.string().optional(),
  /** Addition: the cover's width divided by its height (1 = square, as most audiobook art). */
  coverAspect: z.number().optional(),
});

export const Jump = z.object({
  /** The kind whose place is further along (where the position comes from). */
  from: EditionKind,
  /** The kind that is behind; `locator` points into this kind's edition. */
  to: EditionKind,
  /** Place label in the target edition, e.g. "Chapter 5" or "1:02:10". */
  label: z.string(),
  locator: Locator,
});

export const DeckRef = z.object({
  id: z.string(),
  total: z.number(),
  due: z.number(),
  new: z.number(),
});

export const JobKind = z.enum(['scan', 'import', 'narration']);
export const JobStatus = z.enum(['queued', 'running', 'paused', 'done', 'failed', 'cancelled']);

export const Job = z.object({
  id,
  kind: JobKind,
  status: JobStatus,
  /** 0..1 */
  progress: z.number().optional(),
  label: z.string(),
  createdAt: isoTime,
  finishedAt: isoTime.optional(),
  error: z.string().optional(),
  /** Narration: the book being narrated. */
  bookId: z.string().optional(),
  /** Paid jobs: what this job has been charged so far (already counted in the month's spending). */
  spentUsd: z.number().optional(),
  /** Paid jobs: the approved ceiling. */
  ceilingUsd: z.number().optional(),
  /** Paid jobs: about how long until it finishes. */
  minutesLeft: z.number().optional(),
  /**
   * Why a paused job stopped: 'ceiling' = the next chunk would pass the ceiling; 'credits' = the
   * OpenRouter account ran out of credit; 'error' = the provider failed after work was paid for
   * (`error` says why). The audio made so far is kept; approve-ceiling with the same ceiling resumes.
   */
  pauseReason: z.enum(['ceiling', 'credits', 'error']).optional(),
  /** Addition: when paused at the ceiling, the ceiling that would let it finish (whole dollars). */
  suggestedCeilingUsd: z.number().optional(),
});

/** Read-along for a book: an aligned (narrated) audiobook and the ebook it follows. */
export const ReadAlong = z.object({
  /** Addition: the read-along item in the book's derived content. */
  id: z.string().optional(),
  audioEditionId: z.string(),
  ebookEditionId: z.string(),
  /** ElevenLabs narrations follow phrases; Microsoft narrations follow paragraphs. */
  granularity: z.enum(['phrase', 'paragraph']),
  /** Share of the ebook's narratable text that is synced, 0..1. */
  coverage: z.number(),
});

export const BookDetail = BookSummary.extend({
  description: z.string().optional(),
  series: z.object({ name: z.string(), index: z.number().optional() }).optional(),
  editions: z.array(Edition),
  tags: z.array(z.string()),
  shelves: z.array(z.object({ id, name: z.string() })),
  reading: Progress.optional(),
  listening: Progress.optional(),
  jump: Jump.optional(),
  /** Every book has a deck (it may be empty); GET /decks lists only decks with cards. */
  deck: DeckRef,
  /** Active jobs for this book (queued, running or paused), e.g. a narration. */
  jobs: z.array(Job),
  /** The read-along pair to use: the chosen audiobook and ebook when synced, else the newest, or null. */
  readAlong: ReadAlong.nullable(),
  /**
   * Addition: the edition of each kind that Read and Listen open: the owner's pick, else the one with
   * the most recent place, else the first (EPUB ebooks; recorded audiobooks before AI narrations).
   * Excerpts and adaptations come last.
   */
  preferred: z
    .object({ ebook: z.string().optional(), audiobook: z.string().optional() })
    .optional(),
  /** Addition: every synced audiobook–ebook pair. */
  readAlongs: z.array(ReadAlong).optional(),
  /** Addition: summaries, notes and other derived content (no content; GET /derived/:id). */
  derived: z.array(DerivedItem).optional(),
  /**
   * Addition: the furthest place reached in the book, 0..1 (for spoiler protection). Excerpts and
   * adaptations don't count, unless the book has nothing else.
   */
  furthest: z.number().optional(),
  /** Addition: whether the librarian keeps to what has been read (default: yes, except non-fiction) */
  spoilerProtection: z.boolean().optional(),
});

export const AudioTrack = z.object({
  index: z.number(),
  fileId: z.string(),
  url: z.string(),
  durationMs: z.number(),
  /** offset in whole book */
  startMs: z.number(),
  title: z.string().optional(),
});

/** Audiobook chapters, global time */
export const Chapter = z.object({
  index: z.number(),
  title: z.string(),
  startMs: z.number(),
  endMs: z.number(),
});

/** Ebook TOC */
export const TocItem = z.object({
  label: z.string(),
  href: z.string(),
  level: z.number(),
});

export const Passage = z.object({
  bookId: z.string(),
  bookTitle: z.string(),
  editionId: z.string(),
  chapterLabel: z.string(),
  href: z.string(),
  /** HTML-escaped text with <mark>…</mark> around hits */
  snippet: z.string(),
  /** Paragraph index within href (0-based, counting non-empty block elements) */
  para: z.number(),
  /** Addition: transcript hits are in an audiobook edition; play from here (ms, whole-book time). */
  audioMs: z.number().optional(),
});

export const SearchResult = z.object({
  books: z.array(BookSummary),
  passages: z.array(Passage),
  passageTotalsByBook: z.array(z.object({ bookId: z.string(), total: z.number() })),
});

export const SourceKind = z.enum(['folder', 'calibre', 'libation']);
export const SourceStatus = z.enum(['idle', 'scanning', 'error']);

export const Source = z.object({
  id,
  /** Path relative to SOURCES_DIR ("." is SOURCES_DIR itself) */
  path: z.string(),
  kind: SourceKind,
  label: z.string(),
  lastScanAt: isoTime.optional(),
  bookCount: z.number(),
  status: SourceStatus,
  error: z.string().optional(),
});

export const NeedsLookKind = z.enum([
  'duplicate',
  'uncertain_match',
  'unreadable',
  'missing_details',
]);
export const NeedsLookAction = z.enum(['merge', 'find_details', 'dismiss']);

export const NeedsLook = z.object({
  id,
  bookId: z.string().optional(),
  title: z.string(),
  /** user-facing, e.g. "Two copies of this ebook" */
  reason: z.string(),
  kind: NeedsLookKind,
  sourceLabel: z.string(),
  action: NeedsLookAction.optional(),
  candidateBookId: z.string().optional(),
  /** Addition: caption such as "EPUB, from Books" */
  caption: z.string().optional(),
  /** Addition */
  createdAt: isoTime.optional(),
});

export const CardState = z.enum(['new', 'learning', 'review', 'relearning']);

export const CardSource = z.object({
  label: z.string(),
  locator: Locator.optional(),
});

export const Card = z.object({
  id,
  deckId: z.string(),
  bookId: z.string(),
  question: z.string(),
  answer: z.string(),
  suspended: z.boolean(),
  state: CardState,
  due: isoTime,
  lastReview: isoTime.optional(),
  source: CardSource.optional(),
  createdAt: isoTime,
  updatedAt: isoTime,
});

export const DeckSummary = z.object({
  id,
  bookId: z.string(),
  /** "Moby-Dick flashcards" */
  title: z.string(),
  total: z.number(),
  due: z.number(),
  new: z.number(),
  suspended: z.number(),
  nextDue: isoTime.optional(),
  /** Addition */
  bookTitle: z.string().optional(),
});

export const Intervals = z.object({
  again: z.string(),
  hard: z.string(),
  good: z.string(),
  easy: z.string(),
});

export const ReviewItem = z.object({
  card: Card,
  /** "10 min","1 day","3 days","6 days" */
  intervals: Intervals,
  /** Addition: title of the card's book */
  bookTitle: z.string().optional(),
});

export const StudySummary = z.object({
  due: z.number(),
  minutes: z.number(),
  fromBooks: z.array(z.string()),
  soon: z
    .object({
      count: z.number(),
      bookTitle: z.string(),
      /** "10 minutes" */
      inLabel: z.string(),
    })
    .optional(),
});

export const StudyStats = z.object({
  reviewsToday: z.number(),
  reviews30d: z.number(),
  /** 0..1; 0 when there is nothing to measure yet (see retentionSamples) */
  retention30d: z.number(),
  /**
   * Reviews of cards already in the review state in the last 30 days, the reviews `retention30d`
   * is measured over. 0 means there's no figure yet. Missing from older servers.
   */
  retentionSamples: z.number().optional(),
  minutesToday: z.number(),
  /** ISO dates, last 120 days */
  studyDays: z.array(z.string()),
  /** next 14 days */
  forecast: z.array(z.object({ date: z.string(), count: z.number() })),
});

export const Theme = z.enum(['system', 'light', 'dark']);
export const NewCardsPerDay = z.union([z.literal(10), z.literal(20), z.literal(30)]);

export const Settings = z.object({
  librarianName: z.string(),
  /** Can be true only while an OpenRouter key is set. */
  aiEnabled: z.boolean(),
  newCardsPerDay: NewCardsPerDay,
  theme: Theme,
  /** Monthly AI spending limit in dollars (default 10). */
  monthlyLimitUsd: z.number(),
  /** Whether an OpenRouter key is available (never the key itself). */
  openrouterKeySet: z.boolean(),
  /** Addition: masked key for display, e.g. "sk-or-…a1b2". */
  openrouterKeyHint: z.string().optional(),
  /** Addition: the key comes from the server's OPENROUTER_API_KEY (it can't be replaced or removed in the app). */
  openrouterKeyFromEnv: z.boolean().optional(),
  /** Addition: the built-in librarian (`aiEnabled` stays false: older apps would show removed screens). */
  librarian: LibrarianSettings.optional(),
});

export const User = z.object({ id, name: z.string(), email: z.string() });

// ---------------------------------------------------------------------------
// Requests and responses, per endpoint
// ---------------------------------------------------------------------------

export const OkResponse = z.object({ ok: z.literal(true) });
export const HealthResponse = OkResponse;

export const StatusResponse = z.object({
  setupNeeded: z.boolean(),
  version: z.string(),
  serverName: z.string(),
  /** Addition: when the server process started (ISO time); changes on every restart or deploy. */
  startedAt: isoTime.optional(),
});

export const SetupRequest = z.object({
  name: z.string().trim().min(1).max(200),
  email: z.string().trim().email().max(320),
  password: z.string().min(10).max(1024),
});

export const SessionKind = z.enum(['web', 'device']);

export const LoginRequest = z.object({
  email: z.string().trim().min(1).max(320),
  password: z.string().min(1).max(1024),
  deviceName: z.string().max(200).optional(),
  kind: SessionKind.optional(),
});

export const AuthResponse = z.object({ token: z.string(), user: User });
export const MeResponse = z.object({ user: User });

export const LibraryHome = z.object({
  continue: z.array(BookSummary),
  recentlyAdded: z.array(BookSummary),
  total: z.number(),
  needsLookCount: z.number(),
  /** Addition: books in the trash. */
  trashCount: z.number().optional(),
});

// ---------------------------------------------------------------- Trash (addition)

export const TrashItem = BookSummary.extend({
  /** When the book went to the trash. */
  trashedAt: isoTime,
  /** When the worker deletes it for good; absent when the trash never empties on its own. */
  deleteAfter: isoTime.optional(),
});
export const TrashResponse = z.object({
  items: z.array(TrashItem),
  /** Days a book stays in the trash before it's deleted for good; 0 means never. */
  days: z.number(),
});
export const EmptyTrashResponse = z.object({ ok: z.literal(true), deleted: z.number() });

// ---------------------------------------------------------------- Backups (addition)

export const BackupKind = z.enum(['daily', 'weekly', 'manual']);
export const BackupStatus = z.enum(['queued', 'running', 'done', 'failed']);
export const Backup = z.object({
  id,
  kind: BackupKind,
  status: BackupStatus,
  createdAt: isoTime,
  finishedAt: isoTime.optional(),
  sizeBytes: z.number().optional(),
  error: z.string().optional(),
  /** The off-server copy is in the bucket. */
  uploaded: z.boolean(),
  uploadError: z.string().optional(),
  /** Download link while the file is on the server. */
  downloadUrl: z.string().optional(),
});
export const BackupsResponse = z.object({
  items: z.array(Backup),
  /** Cron schedule of automatic backups, or null when they are off. */
  schedule: z.string().nullable(),
  /** Whether an S3-compatible bucket is set up for off-server copies. */
  offsite: z.boolean(),
  keepDaily: z.number(),
  keepWeekly: z.number(),
});

/** GET /storage (addition). */
export const StorageStatus = z.object({
  /** `bucket`: book files move to an S3-compatible bucket after they are added. */
  kind: z.enum(['disk', 'bucket']),
  /** Book files on the server's disk. With a bucket: the ones still waiting to move. */
  disk: z.object({
    files: z.number(),
    bytes: z.number(),
    freeBytes: z.number().optional(),
    totalBytes: z.number().optional(),
  }),
  bucket: z.object({ files: z.number(), bytes: z.number() }),
});

/** added = newest first; opened = the book read or listened to last first (Addition). */
export const BookSort = z.enum(['title', 'added', 'author', 'opened']);

export const BooksQuery = z.object({
  q: z.string().optional(),
  author: z.string().optional(),
  shelf: z.string().optional(),
  sort: BookSort.optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

export const BooksResponse = z.object({ items: z.array(BookSummary), total: z.number() });

export const PatchBookRequest = z.object({
  title: z.string().trim().min(1).max(1000).optional(),
  authors: z.array(z.string().trim().min(1).max(500)).optional(),
  year: z.number().int().min(-5000).max(3000).nullable().optional(),
  description: z.string().max(100_000).nullable().optional(),
  /** Addition: whether the librarian keeps to what has been read; null = by the kind of book */
  spoilerProtection: z.boolean().nullable().optional(),
});

export const CoverSize = z.enum(['sm', 'lg']);
export const CoverQuery = z.object({ size: CoverSize.optional() });

export const AuthorsResponse = z.object({
  items: z.array(z.object({ id, name: z.string(), bookCount: z.number() })),
});

export const Shelf = z.object({ id, name: z.string(), bookCount: z.number() });
export const ShelvesResponse = z.object({ items: z.array(Shelf) });
export const CreateShelfRequest = z.object({ name: z.string().trim().min(1).max(200) });
/** Addition: rename a shelf. */
export const PatchShelfRequest = CreateShelfRequest;
/** Addition: move other books into a book, as something that goes with it or as the same book. */
export const MoveIntoBookRequest = z.object({
  bookIds: z.array(z.string().uuid()).min(1).max(100),
  /**
   * What the moved books are to this one. companion (the default), excerpt and adaptation show under
   * Study; full = the same book in another format.
   */
  as: EditionExtent.default('companion'),
});
export const ShelfBookRequest = z.object({ bookId: z.string() });

export const TocResponse = z.object({ items: z.array(TocItem) });

export const AudioResponse = z.object({
  tracks: z.array(AudioTrack),
  chapters: z.array(Chapter),
  durationMs: z.number(),
});

export const PutProgressRequest = z.object({
  locator: Locator,
  fraction: z.number().min(0).max(1),
  label: z.string().max(500),
  clientUpdatedAt: isoTime,
  /** Addition: optional device name for display */
  device: z.string().max(200).optional(),
});

export const ProgressOrNull = Progress.nullable();

export const SearchQuery = z.object({
  q: z.string().min(1).max(500),
  bookId: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  /** Addition: passage offset for "Show all N passages" paging */
  offset: z.coerce.number().int().min(0).optional(),
  /** Addition: "true" also returns transcript passages (they carry `audioMs`). */
  transcripts: z.enum(['true', 'false']).optional(),
});

export const SourcesResponse = z.array(Source);
export const CreateSourceRequest = z.object({
  path: z.string().min(1).max(4096),
  label: z.string().trim().max(200).optional(),
  kind: SourceKind.optional(),
});
export const BrowseQuery = z.object({ path: z.string().optional() });
export const BrowseResponse = z.object({
  /** Paths relative to SOURCES_DIR, usable as `path` again */
  dirs: z.array(z.string()),
  /** Addition: the browsed path, relative to SOURCES_DIR */
  path: z.string().optional(),
});
export const ScanRequest = z.object({ sourceId: z.string().optional() });
export const ScanResponse = z.object({ job: Job });

export const NeedsLookResponse = z.object({ items: z.array(NeedsLook) });
export const NeedsLookActionRequest = z.object({
  action: z.enum(['merge', 'dismiss', 'keep_separate']),
});

export const JobsQuery = z.object({ active: z.string().optional() });
export const JobsResponse = z.object({ items: z.array(Job) });

export const PatchSettingsRequest = z.object({
  librarianName: z.string().trim().min(1).max(60).optional(),
  /** true needs an OpenRouter key (400 `no_key` otherwise). */
  aiEnabled: z.boolean().optional(),
  monthlyLimitUsd: z.number().min(0).max(100_000).optional(),
  newCardsPerDay: NewCardsPerDay.optional(),
  theme: Theme.optional(),
  /** Addition: turn the built-in librarian on or off. true needs a key (400 `no_key`). */
  librarianOn: z.boolean().optional(),
  /** Addition: the model it uses, an OpenRouter model id */
  librarianModel: z
    .string()
    .trim()
    .regex(/^[~\w.:/-]{3,200}$/)
    .optional(),
});

export const DecksResponse = z.object({ items: z.array(DeckSummary) });
export const DeckResponse = z.object({ deck: DeckSummary, cards: z.array(Card) });

export const CreateCardRequest = z.object({
  bookId: z.string(),
  question: z.string().trim().min(1).max(10_000),
  answer: z.string().trim().min(1).max(10_000),
  source: CardSource.optional(),
});

export const PatchCardRequest = z.object({
  question: z.string().trim().min(1).max(10_000).optional(),
  answer: z.string().trim().min(1).max(10_000).optional(),
  suspended: z.boolean().optional(),
});

export const Rating = z.enum(['again', 'hard', 'good', 'easy']);

export const ReviewNextQuery = z.object({ deckId: z.string().optional() });

export const ReviewDone = z.object({
  firstTry: z.number(),
  total: z.number(),
  again: z.number(),
});

export const ReviewNextResponse = z.object({
  item: ReviewItem.nullable(),
  remaining: z.number(),
  done: ReviewDone,
});

export const ReviewRequest = z.object({
  rating: Rating,
  durationMs: z
    .number()
    .int()
    .min(0)
    .max(24 * 3600 * 1000),
  /** Addition: limit `next` to this deck (same as ?deckId on /review/next) */
  deckId: z.string().optional(),
});

export const ReviewResponse = z.object({
  next: ReviewItem.nullable(),
  remaining: z.number(),
});

export const UndoResponse = z.object({ card: Card });

// ---------------------------------------------------------------------------
// AI: key, spending, voices, narration, alignment
// ---------------------------------------------------------------------------

export const AiSpending = z.object({
  /** This calendar month's charges (sum of every AI request, running jobs included). */
  monthUsd: z.number(),
  limitUsd: z.number(),
  /** max(0, limit − month) */
  leftUsd: z.number(),
  running: z.array(z.object({ jobId: z.string(), spentUsd: z.number(), ceilingUsd: z.number() })),
});

export const PutAiKeyRequest = z.object({ key: z.string().trim().min(20).max(500) });

export const AiKeyTestResponse = z.object({
  ok: z.boolean(),
  /** OpenRouter's label for the key (when ok). */
  label: z.string().optional(),
  /** Why it failed (when not ok). */
  message: z.string().optional(),
});

export const VoiceProvider = z.enum(['elevenlabs', 'fish', 'microsoft']);
export const SyncGranularity = z.enum(['phrase', 'paragraph']);

export const Voice = z.object({
  /** "<model>:<voice>", e.g. "elevenlabs/eleven-v4-turbo:sarah" */
  id: z.string(),
  model: z.string(),
  voice: z.string(),
  /** "Sarah" */
  name: z.string(),
  /** "American", "British", … */
  accent: z.string(),
});

export const VoiceGroup = z.object({
  provider: VoiceProvider,
  /** "ElevenLabs · follows each phrase" */
  label: z.string(),
  sync: SyncGranularity,
  /** Price of the group's default model, per 1,000 characters. */
  pricePer1kUsd: z.number(),
  voices: z.array(Voice),
  /** Addition: the provider's models (voices are listed for the default one; the same voice names work with the others). */
  models: z.array(
    z.object({
      model: z.string(),
      name: z.string(),
      pricePer1kUsd: z.number(),
      default: z.boolean(),
    }),
  ),
  /** Addition: true when the price comes from Carrel's built-in table because OpenRouter's wasn't available. */
  priceIsEstimate: z.boolean().optional(),
});

export const VoicesResponse = z.object({ groups: z.array(VoiceGroup) });

export const VoicePreviewRequest = z.object({
  model: z.string().min(1).max(200),
  voice: z.string().min(1).max(200),
  /** One sentence (default: a line from Alice). */
  text: z.string().trim().min(1).max(300).optional(),
});

export const NarrationEstimateRequest = z.object({
  ebookEditionId: z.string(),
  model: z.string().min(1).max(200),
  voice: z.string().min(1).max(200),
  /** Addition, for testing: narrate only chapters from..to (0-based, inclusive, in narration order). */
  chapterRange: z.object({ from: z.number().int().min(0), to: z.number().int().min(0) }).optional(),
});

export const NarrationEstimate = z.object({
  estimateId: z.string(),
  characters: z.number(),
  chapters: z.number(),
  /** "About $5.80" */
  costUsd: z.number(),
  /** "Approve up to $7": estimate × 1.1 rounded up to whole dollars */
  ceilingUsd: z.number(),
  /** "about 25 minutes to make" */
  minutes: z.number(),
  monthLeftUsd: z.number(),
  /** ceiling > what's left this month: "Approving lets this one job spend up to $7" */
  overLimit: z.boolean(),
  /** Addition: listening length of the result, about. */
  audioMinutes: z.number().optional(),
});

export const StartNarrationRequest = z.object({ estimateId: z.string() });
export const ApproveCeilingRequest = z.object({ ceilingUsd: z.number().positive().max(100_000) });

export const AlignmentQuery = z.object({ ebook: z.string().optional() });

export const AlignmentSpan = z.object({
  /** Spine document inside the EPUB (same as text_segments / locator href, no fragment) */
  href: z.string(),
  /** Paragraph index within href (same numbering as Locator.para and search passages) */
  para: z.number(),
  /** Character offsets in the paragraph text (phrase spans only); absent = the whole paragraph */
  start: z.number().optional(),
  end: z.number().optional(),
  /** Global audio time in the audiobook edition */
  startMs: z.number(),
  endMs: z.number(),
});

export const AlignmentResponse = z.object({
  granularity: SyncGranularity,
  /** Addition */
  audioEditionId: z.string(),
  /** Addition */
  ebookEditionId: z.string(),
  /** Addition */
  coverage: z.number(),
  /** Sorted by time */
  spans: z.array(AlignmentSpan),
});

// ---------------------------------------------------------------------------
// Library model: uploads, editions, chapter audio, derived content (Additions)
// ---------------------------------------------------------------------------

/** POST /uploads?name=… with the raw file as the body. Use the id within a day. */
export const UploadQuery = z.object({ name: z.string().trim().min(1).max(255) });
export const Upload = z.object({
  id,
  name: z.string(),
  sizeBytes: z.number(),
  sha256: z.string(),
});

const uploadRef = z.object({
  /** An upload id from POST /uploads */
  upload: z.string(),
  /** Track or chapter title; defaults to the file's own */
  title: z.string().trim().min(1).max(500).optional(),
  /** Chapter audio: where this file came from, when it differs from the edition */
  provenance: Provenance.optional(),
});

export const CreateEditionRequest = z.object({
  /** One file, or the tracks of an audiobook in order */
  files: z.array(uploadRef).min(1).max(2000),
  title: z.string().trim().min(1).max(500).optional(),
  narrators: z.array(z.string().trim().min(1).max(200)).max(20).optional(),
  /** Defaults to { madeBy: "owner" } */
  provenance: Provenance.optional(),
  sourceEditionId: z.string().optional(),
  /** Make it the edition that opens for its kind */
  preferred: z.boolean().optional(),
  /** Audiobooks: each file is one chapter's audio (it can later be replaced on its own) */
  chapterAudio: z.boolean().optional(),
  /** Addition: defaults to that of the edition it was made from, else full */
  extent: EditionExtent.optional(),
});

export const AddSegmentsRequest = z.object({
  segments: z
    .array(
      uploadRef.extend({
        /** Replace the segment at this index (the old audio is kept until removed) */
        replace: z.number().int().min(0).optional(),
        /** Insert at this index; default is the end */
        at: z.number().int().min(0).optional(),
      }),
    )
    .min(1)
    .max(2000),
});

export const PatchEditionRequest = z.object({
  title: z.string().trim().min(1).max(500).optional(),
  narrators: z.array(z.string().trim().min(1).max(200)).max(20).optional(),
  /** true = open this one for its kind; false = let Carrel choose again */
  preferred: z.boolean().optional(),
  /** Addition: whether it's the full book, an excerpt, an adaptation or something that goes with it */
  extent: EditionExtent.optional(),
});

export const DerivedItemDetail = DerivedItem.extend({
  /** Inline content (Markdown, text) of the requested version; absent for file content */
  body: z.string().optional(),
  /** The version returned */
  shown: z.number(),
  history: z.array(DerivedVersionInfo),
});

export const DerivedListQuery = z.object({ kind: z.string().optional() });
export const DerivedListResponse = z.object({ items: z.array(DerivedItem) });
export const DerivedItemQuery = z.object({ version: z.coerce.number().int().min(1).optional() });

export const NewDerivedVersionRequest = z.object({
  provenance: Provenance,
  /** markdown | text | json | vtt | epub | … */
  format: derivedFormat,
  /** Inline content (up to 2 MB); or `upload` for a file */
  body: z.string().max(2_000_000).optional(),
  upload: z.string().optional(),
  title: z.string().trim().min(1).max(500).optional(),
  reaches: z.number().min(0).max(1).nullable().optional(),
});

export const CreateDerivedRequest = NewDerivedVersionRequest.extend({
  kind: derivedKind,
  title: z.string().trim().min(1).max(500),
  scope: DerivedScope.optional(),
  sources: z.array(z.string()).max(20).optional(),
});

export const PatchDerivedRequest = z.object({
  title: z.string().trim().min(1).max(500).optional(),
  reaches: z.number().min(0).max(1).nullable().optional(),
});

/** PUT /editions/:audioId/alignment: read-along sync for an audiobook–ebook pair (a new version if one exists). */
export const PutAlignmentRequest = z.object({
  ebookEditionId: z.string(),
  granularity: SyncGranularity,
  /** Share of the ebook's text that is synced, 0..1 */
  coverage: z.number().min(0).max(1),
  spans: z.array(AlignmentSpan).min(1).max(1_000_000),
  provenance: Provenance,
});

export const TranscriptSegment = z.object({
  startMs: z.number().min(0),
  endMs: z.number().min(0),
  text: z.string().max(20_000),
  speaker: z.string().max(200).optional(),
  /**
   * Addition: when each word is said, in ms from startMs, one number per whitespace-separated word of
   * `text`. Kept for making read-along; GET /editions/:id/transcript leaves it out.
   */
  wordsMs: z.array(z.number().int().min(0)).max(20_000).optional(),
});

/** PUT /editions/:audioId/transcript (a new version if one exists). */
export const PutTranscriptRequest = z.object({
  segments: z.array(TranscriptSegment).min(1).max(500_000),
  language: z.string().max(20).optional(),
  provenance: Provenance,
});

export const TranscriptResponse = z.object({
  id: z.string(),
  editionId: z.string(),
  version: z.number(),
  provenance: Provenance,
  language: z.string().optional(),
  segments: z.array(TranscriptSegment),
});

/**
 * GET /editions/:id/work-file: what a script needs to work on an edition, in one file (Addition).
 * An ebook has its paragraphs, numbered as read-along spans number them; an audiobook has its
 * tracks, chapters and transcript with word times.
 */
export const EditionWorkFile = z.object({
  editionId: z.string(),
  bookId: z.string(),
  kind: EditionKind,
  format: EditionFormat,
  title: z.string(),
  bookTitle: z.string(),
  authors: z.array(z.string()),
  narrators: z.array(z.string()),
  language: z.string().optional(),
  extent: EditionExtent.optional(),
  /** Ebooks: every paragraph in reading order. */
  paragraphs: z
    .array(
      z.object({
        href: z.string(),
        para: z.number(),
        chapter: z.string(),
        text: z.string(),
        /** What it is, when it isn't ordinary text. note = a footnote or a digital library's own text */
        role: z.enum(['heading', 'note', 'table']).optional(),
        /** [start, end) offsets in `text` of footnote markers, in UTF-16 units */
        noterefs: z.array(z.tuple([z.number(), z.number()])).optional(),
      }),
    )
    .optional(),
  /** Ebooks: what the EPUB says each file is (epub:type), e.g. "copyright-page". Files without any are left out. */
  documents: z.array(z.object({ href: z.string(), types: z.array(z.string()) })).optional(),
  /** Ebooks: descriptions of images, each with the paragraph it comes before. */
  images: z.array(z.object({ href: z.string(), para: z.number(), alt: z.string() })).optional(),
  durationMs: z.number().optional(),
  /** Audiobooks. Through a file link, each url is a link too and works for an hour. */
  tracks: z.array(AudioTrack.extend({ name: z.string(), sizeBytes: z.number() })).optional(),
  chapters: z.array(Chapter).optional(),
  transcript: z
    .object({
      version: z.number(),
      language: z.string().optional(),
      segments: z.array(TranscriptSegment),
    })
    .optional(),
});

// ---------------------------------------------------------------------------
// Connections: access tokens for outside agents, MCP, skills (Additions)
// ---------------------------------------------------------------------------

/** read = look at the library; write = also add and change things (never delete books or editions). */
export const TokenScope = z.enum(['read', 'write']);

export const AccessToken = z.object({
  id,
  name: z.string(),
  scope: TokenScope,
  /** The token's last characters ('' for an app that signed in) */
  hint: z.string(),
  /** token = made in Connections; app = signed in with OAuth, e.g. Claude or ChatGPT */
  kind: z.enum(['token', 'app']).optional(),
  createdAt: isoTime,
  lastUsedAt: isoTime.optional(),
  /** The app that last connected with it, e.g. "Claude Code" */
  lastClient: z.string().optional(),
});
export const AccessTokensResponse = z.object({ items: z.array(AccessToken) });
export const CreateAccessTokenRequest = z.object({
  name: z.string().trim().min(1).max(100),
  scope: TokenScope,
});
export const CreateAccessTokenResponse = z.object({
  item: AccessToken,
  /** The token itself. It is only ever returned here. */
  token: z.string(),
});

/** One change an agent made with a token. */
export const TokenActivityItem = z.object({
  id: z.number(),
  tokenId: z.string().optional(),
  tokenName: z.string(),
  /** e.g. "Claude Code" */
  client: z.string().optional(),
  tool: z.string(),
  /** e.g. "Added 12 cards" */
  summary: z.string(),
  bookId: z.string().optional(),
  bookTitle: z.string().optional(),
  createdAt: isoTime,
});
export const TokenActivityResponse = z.object({ items: z.array(TokenActivityItem) });

export const SkillInfo = z.object({ name: z.string(), description: z.string() });

/** GET /connections: what an agent needs to connect to this server. */
export const ConnectionsResponse = z.object({
  /** e.g. https://carrel.example.com/mcp */
  mcpUrl: z.string(),
  /** Skills the MCP server offers, also downloadable as a zip */
  skills: z.array(SkillInfo),
  /** /api/v1/skills.zip */
  skillsUrl: z.string(),
  /** Whether apps such as Claude and ChatGPT can sign in with OAuth (needs an https address) */
  signIn: z.boolean().optional(),
});

/**
 * An app asking to connect (OAuth). `request` is opaque: the server's /oauth/authorize passes it to
 * the approval page, which hands it back.
 */
export const OAuthRequestQuery = z.object({ request: z.string().min(1).max(12_000) });
/** GET /oauth/request: what to show on the approval page, or where to go when it can't continue. */
export const OAuthRequestResponse = z.object({
  app: z
    .object({
      /** e.g. "Claude" */
      name: z.string(),
      /** Who vouches for the app, e.g. "claude.ai" */
      host: z.string(),
      /** Where the browser goes after approving, e.g. "claude.ai" */
      returnHost: z.string(),
      /** The answer goes to a program on the user's own computer */
      local: z.boolean(),
    })
    .optional(),
  /** What the app may be given; the first is suggested */
  scopes: z.array(TokenScope),
  redirectTo: z.string().optional(),
});
export const OAuthDecisionRequest = z.object({
  request: z.string().min(1).max(12_000),
  approve: z.boolean(),
  scope: TokenScope.optional(),
});
export const OAuthDecisionResponse = z.object({ redirectTo: z.string() });

// SSE events on GET /events
export const LibraryEvent = z.object({
  reason: z.string(),
  bookId: z.string().optional(),
});

// ---------------------------------------------------------------------------
// Inferred types (same names as the schemas)
// ---------------------------------------------------------------------------

export type ApiErrorBody = z.infer<typeof ApiErrorBody>;
export type Author = z.infer<typeof Author>;
export type EditionKind = z.infer<typeof EditionKind>;
export type EditionFormat = z.infer<typeof EditionFormat>;
export type Locator = z.infer<typeof Locator>;
export type Progress = z.infer<typeof Progress>;
export type EditionFile = z.infer<typeof EditionFile>;
export type EditionNarration = z.infer<typeof EditionNarration>;
export type ReadAlong = z.infer<typeof ReadAlong>;
export type AiSpending = z.infer<typeof AiSpending>;
export type PutAiKeyRequest = z.infer<typeof PutAiKeyRequest>;
export type AiKeyTestResponse = z.infer<typeof AiKeyTestResponse>;
export type VoiceProvider = z.infer<typeof VoiceProvider>;
export type SyncGranularity = z.infer<typeof SyncGranularity>;
export type Voice = z.infer<typeof Voice>;
export type VoiceGroup = z.infer<typeof VoiceGroup>;
export type VoicesResponse = z.infer<typeof VoicesResponse>;
export type VoicePreviewRequest = z.infer<typeof VoicePreviewRequest>;
export type NarrationEstimateRequest = z.infer<typeof NarrationEstimateRequest>;
export type NarrationEstimate = z.infer<typeof NarrationEstimate>;
export type StartNarrationRequest = z.infer<typeof StartNarrationRequest>;
export type ApproveCeilingRequest = z.infer<typeof ApproveCeilingRequest>;
export type AlignmentSpan = z.infer<typeof AlignmentSpan>;
export type AlignmentResponse = z.infer<typeof AlignmentResponse>;
export type Edition = z.infer<typeof Edition>;
export type BookProgressSummary = z.infer<typeof BookProgressSummary>;
export type BookSummary = z.infer<typeof BookSummary>;
export type Jump = z.infer<typeof Jump>;
export type DeckRef = z.infer<typeof DeckRef>;
export type BookDetail = z.infer<typeof BookDetail>;
export type AudioTrack = z.infer<typeof AudioTrack>;
export type Chapter = z.infer<typeof Chapter>;
export type TocItem = z.infer<typeof TocItem>;
export type Passage = z.infer<typeof Passage>;
export type SearchResult = z.infer<typeof SearchResult>;
export type SourceKind = z.infer<typeof SourceKind>;
export type SourceStatus = z.infer<typeof SourceStatus>;
export type Source = z.infer<typeof Source>;
export type NeedsLookKind = z.infer<typeof NeedsLookKind>;
export type NeedsLookAction = z.infer<typeof NeedsLookAction>;
export type NeedsLook = z.infer<typeof NeedsLook>;
export type CardState = z.infer<typeof CardState>;
export type CardSource = z.infer<typeof CardSource>;
export type Card = z.infer<typeof Card>;
export type DeckSummary = z.infer<typeof DeckSummary>;
export type Intervals = z.infer<typeof Intervals>;
export type ReviewItem = z.infer<typeof ReviewItem>;
export type StudySummary = z.infer<typeof StudySummary>;
export type StudyStats = z.infer<typeof StudyStats>;
export type Theme = z.infer<typeof Theme>;
export type NewCardsPerDay = z.infer<typeof NewCardsPerDay>;
export type Settings = z.infer<typeof Settings>;
export type JobKind = z.infer<typeof JobKind>;
export type JobStatus = z.infer<typeof JobStatus>;
export type Job = z.infer<typeof Job>;
export type User = z.infer<typeof User>;
export type OkResponse = z.infer<typeof OkResponse>;
export type StatusResponse = z.infer<typeof StatusResponse>;
export type SetupRequest = z.infer<typeof SetupRequest>;
export type SessionKind = z.infer<typeof SessionKind>;
export type LoginRequest = z.infer<typeof LoginRequest>;
export type AuthResponse = z.infer<typeof AuthResponse>;
export type MeResponse = z.infer<typeof MeResponse>;
export type LibraryHome = z.infer<typeof LibraryHome>;
export type TrashItem = z.infer<typeof TrashItem>;
export type TrashResponse = z.infer<typeof TrashResponse>;
export type EmptyTrashResponse = z.infer<typeof EmptyTrashResponse>;
export type BackupKind = z.infer<typeof BackupKind>;
export type BackupStatus = z.infer<typeof BackupStatus>;
export type Backup = z.infer<typeof Backup>;
export type BackupsResponse = z.infer<typeof BackupsResponse>;
export type StorageStatus = z.infer<typeof StorageStatus>;
export type BookSort = z.infer<typeof BookSort>;
export type BooksQuery = z.input<typeof BooksQuery>;
export type BooksResponse = z.infer<typeof BooksResponse>;
export type PatchBookRequest = z.infer<typeof PatchBookRequest>;
export type CoverSize = z.infer<typeof CoverSize>;
export type AuthorsResponse = z.infer<typeof AuthorsResponse>;
export type Shelf = z.infer<typeof Shelf>;
export type ShelvesResponse = z.infer<typeof ShelvesResponse>;
export type CreateShelfRequest = z.infer<typeof CreateShelfRequest>;
export type PatchShelfRequest = z.infer<typeof PatchShelfRequest>;
export type MoveIntoBookRequest = z.input<typeof MoveIntoBookRequest>;
export type ShelfBookRequest = z.infer<typeof ShelfBookRequest>;
export type TocResponse = z.infer<typeof TocResponse>;
export type AudioResponse = z.infer<typeof AudioResponse>;
export type PutProgressRequest = z.infer<typeof PutProgressRequest>;
export type SearchQuery = z.input<typeof SearchQuery>;
export type SourcesResponse = z.infer<typeof SourcesResponse>;
export type CreateSourceRequest = z.infer<typeof CreateSourceRequest>;
export type BrowseResponse = z.infer<typeof BrowseResponse>;
export type ScanRequest = z.infer<typeof ScanRequest>;
export type ScanResponse = z.infer<typeof ScanResponse>;
export type NeedsLookResponse = z.infer<typeof NeedsLookResponse>;
export type NeedsLookActionRequest = z.infer<typeof NeedsLookActionRequest>;
export type JobsResponse = z.infer<typeof JobsResponse>;
export type PatchSettingsRequest = z.infer<typeof PatchSettingsRequest>;
export type DecksResponse = z.infer<typeof DecksResponse>;
export type DeckResponse = z.infer<typeof DeckResponse>;
export type CreateCardRequest = z.infer<typeof CreateCardRequest>;
export type PatchCardRequest = z.infer<typeof PatchCardRequest>;
export type Rating = z.infer<typeof Rating>;
export type ReviewDone = z.infer<typeof ReviewDone>;
export type ReviewNextResponse = z.infer<typeof ReviewNextResponse>;
export type ReviewRequest = z.infer<typeof ReviewRequest>;
export type ReviewResponse = z.infer<typeof ReviewResponse>;
export type UndoResponse = z.infer<typeof UndoResponse>;
export type LibraryEvent = z.infer<typeof LibraryEvent>;
export type ProvenanceMadeBy = z.infer<typeof ProvenanceMadeBy>;
export type Provenance = z.infer<typeof Provenance>;
export type AudioSegment = z.infer<typeof AudioSegment>;
export type Upload = z.infer<typeof Upload>;
export type CreateEditionRequest = z.infer<typeof CreateEditionRequest>;
export type AddSegmentsRequest = z.infer<typeof AddSegmentsRequest>;
export type PatchEditionRequest = z.infer<typeof PatchEditionRequest>;
export type EditionExtent = z.infer<typeof EditionExtent>;
export type DerivedScope = z.infer<typeof DerivedScope>;
export type DerivedVersionInfo = z.infer<typeof DerivedVersionInfo>;
export type DerivedItem = z.infer<typeof DerivedItem>;
export type DerivedItemDetail = z.infer<typeof DerivedItemDetail>;
export type DerivedListResponse = z.infer<typeof DerivedListResponse>;
export type NewDerivedVersionRequest = z.infer<typeof NewDerivedVersionRequest>;
export type CreateDerivedRequest = z.infer<typeof CreateDerivedRequest>;
export type PatchDerivedRequest = z.infer<typeof PatchDerivedRequest>;
export type PutAlignmentRequest = z.infer<typeof PutAlignmentRequest>;
export type TranscriptSegment = z.infer<typeof TranscriptSegment>;
export type PutTranscriptRequest = z.infer<typeof PutTranscriptRequest>;
export type TranscriptResponse = z.infer<typeof TranscriptResponse>;
export type EditionWorkFile = z.infer<typeof EditionWorkFile>;

/** Server-sent events on GET /api/v1/events */
export type ServerEvent = { type: 'job'; data: Job } | { type: 'library'; data: LibraryEvent };
export type TokenScope = z.infer<typeof TokenScope>;
export type AccessToken = z.infer<typeof AccessToken>;
export type AccessTokensResponse = z.infer<typeof AccessTokensResponse>;
export type CreateAccessTokenRequest = z.infer<typeof CreateAccessTokenRequest>;
export type CreateAccessTokenResponse = z.infer<typeof CreateAccessTokenResponse>;
export type TokenActivityItem = z.infer<typeof TokenActivityItem>;
export type TokenActivityResponse = z.infer<typeof TokenActivityResponse>;
export type SkillInfo = z.infer<typeof SkillInfo>;
export type ConnectionsResponse = z.infer<typeof ConnectionsResponse>;
export type OAuthRequestResponse = z.infer<typeof OAuthRequestResponse>;
export type OAuthDecisionRequest = z.infer<typeof OAuthDecisionRequest>;
export type OAuthDecisionResponse = z.infer<typeof OAuthDecisionResponse>;
