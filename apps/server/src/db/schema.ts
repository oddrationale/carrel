import { sql, type SQL } from 'drizzle-orm';
import {
  bigint,
  bigserial,
  boolean,
  customType,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  real,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

const tsvector = customType<{ data: string }>({
  dataType() {
    return 'tsvector';
  },
});

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const big = (name: string) => bigint(name, { mode: 'number' });

export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    email: text('email').notNull(),
    passwordHash: text('password_hash').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('users_email_idx').on(sql`lower(${t.email})`)],
);

export const sessions = pgTable('sessions', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').notNull().unique(),
  deviceName: text('device_name'),
  kind: text('kind').$type<'web' | 'device'>().notNull().default('web'),
  createdAt: ts('created_at').notNull().defaultNow(),
  lastSeenAt: ts('last_seen_at').notNull().defaultNow(),
});

export const settings = pgTable('settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const authors = pgTable(
  'authors',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    sortName: text('sort_name').notNull(),
    normName: text('norm_name').notNull().unique(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('authors_name_trgm').using('gin', sql`${t.name} gin_trgm_ops`)],
);

export const books = pgTable(
  'books',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    title: text('title').notNull(),
    sortTitle: text('sort_title').notNull(),
    normTitle: text('norm_title').notNull(),
    normAuthor: text('norm_author').notNull().default(''),
    year: integer('year'),
    description: text('description'),
    seriesName: text('series_name'),
    seriesIndex: real('series_index'),
    language: text('language'),
    identifiers: jsonb('identifiers').$type<Record<string, string>>().notNull().default({}),
    tags: text('tags')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** Folder relative to LIBRARY_DIR */
    folder: text('folder').notNull(),
    /** Cover files relative to the book folder */
    coverPath: text('cover_path'),
    coverSmPath: text('cover_sm_path'),
    /** edition kind the cover came from; ebook covers replace audiobook art */
    coverFrom: text('cover_from'),
    coverColor: text('cover_color').notNull(),
    coverInk: text('cover_ink').notNull().default('#f2efe6'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    /** Set while the book is in the trash; the worker deletes it for good TRASH_DAYS later. */
    deletedAt: ts('deleted_at'),
  },
  (t) => [
    index('books_norm_idx').on(t.normTitle, t.normAuthor),
    index('books_deleted_idx')
      .on(t.deletedAt)
      .where(sql`${t.deletedAt} is not null`),
    index('books_title_trgm').using('gin', sql`${t.title} gin_trgm_ops`),
    index('books_norm_title_trgm').using('gin', sql`${t.normTitle} gin_trgm_ops`),
    index('books_created_idx').on(t.createdAt),
  ],
);

export const bookAuthors = pgTable(
  'book_authors',
  {
    bookId: uuid('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    authorId: uuid('author_id')
      .notNull()
      .references(() => authors.id, { onDelete: 'cascade' }),
    position: smallint('position').notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.bookId, t.authorId] }),
    index('book_authors_author_idx').on(t.authorId),
  ],
);

export interface StoredNarration {
  provider: 'elevenlabs' | 'fish' | 'microsoft';
  model: string;
  voice: string;
  voiceName: string;
}
export interface StoredChapter {
  index: number;
  title: string;
  startMs: number;
  endMs: number;
}
export interface StoredToc {
  label: string;
  href: string;
  level: number;
}

export const editions = pgTable(
  'editions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bookId: uuid('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<'ebook' | 'audiobook'>().notNull(),
    format: text('format')
      .$type<'epub' | 'pdf' | 'm4b' | 'mp3' | 'm4a' | 'kfx' | 'other'>()
      .notNull(),
    title: text('title').notNull(),
    narrators: text('narrators')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    durationMs: big('duration_ms'),
    sizeBytes: big('size_bytes').notNull().default(0),
    pageCount: integer('page_count'),
    toc: jsonb('toc').$type<StoredToc[]>().notNull().default([]),
    chapters: jsonb('chapters').$type<StoredChapter[]>().notNull().default([]),
    /** spine hrefs with character counts, for fraction <-> href conversion */
    spine: jsonb('spine')
      .$type<{ href: string; chars: number; label: string }[]>()
      .notNull()
      .default([]),
    sourceId: uuid('source_id'),
    /** Set on audiobooks Carrel narrated: { provider, model, voice, voiceName } */
    narration: jsonb('narration').$type<StoredNarration>(),
    /** identity of the imported unit (hash of file hashes) */
    contentHash: text('content_hash').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('editions_book_idx').on(t.bookId), index('editions_hash_idx').on(t.contentHash)],
);

export const files = pgTable(
  'files',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    editionId: uuid('edition_id')
      .notNull()
      .references(() => editions.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    /** relative to the book folder */
    relPath: text('rel_path').notNull(),
    sizeBytes: big('size_bytes').notNull(),
    mime: text('mime').notNull(),
    sha256: text('sha256').notNull(),
    trackIndex: integer('track_index').notNull().default(0),
    durationMs: big('duration_ms'),
    startMs: big('start_ms'),
    title: text('title'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('files_edition_idx').on(t.editionId), index('files_sha_idx').on(t.sha256)],
);

/** Every file seen in a source, so rescans skip unchanged files quickly. */
export const sourceFiles = pgTable('source_files', {
  path: text('path').primaryKey(),
  sourceId: uuid('source_id'),
  sizeBytes: big('size_bytes').notNull(),
  mtimeMs: doublePrecision('mtime_ms').notNull(),
  sha256: text('sha256'),
  /** imported | duplicate | unreadable | removed | skipped */
  status: text('status').notNull(),
  editionId: uuid('edition_id'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const textSegments = pgTable(
  'text_segments',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    editionId: uuid('edition_id')
      .notNull()
      .references(() => editions.id, { onDelete: 'cascade' }),
    spineIndex: integer('spine_index').notNull(),
    spineHref: text('spine_href').notNull(),
    para: integer('para').notNull(),
    chapterLabel: text('chapter_label').notNull(),
    text: text('text').notNull(),
    tsv: tsvector('tsv').generatedAlwaysAs(
      (): SQL => sql`to_tsvector('english', ${textSegments.text})`,
    ),
  },
  (t) => [
    index('text_segments_tsv_idx').using('gin', t.tsv),
    index('text_segments_edition_idx').on(t.editionId, t.spineIndex, t.para),
  ],
);

export const shelves = pgTable('shelves', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const shelfBooks = pgTable(
  'shelf_books',
  {
    shelfId: uuid('shelf_id')
      .notNull()
      .references(() => shelves.id, { onDelete: 'cascade' }),
    bookId: uuid('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    addedAt: ts('added_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.shelfId, t.bookId] })],
);

export interface StoredLocator {
  editionId: string;
  href?: string;
  cfi?: string;
  fraction?: number;
  audioMs?: number;
  para?: number;
}

export const progress = pgTable('progress', {
  editionId: uuid('edition_id')
    .primaryKey()
    .references(() => editions.id, { onDelete: 'cascade' }),
  locator: jsonb('locator').$type<StoredLocator>().notNull(),
  fraction: doublePrecision('fraction').notNull(),
  label: text('label').notNull(),
  /** client clock (last writer wins by this) */
  updatedAt: ts('updated_at').notNull(),
  serverUpdatedAt: ts('server_updated_at').notNull().defaultNow(),
  device: text('device'),
});

export const decks = pgTable('decks', {
  id: uuid('id').primaryKey().defaultRandom(),
  bookId: uuid('book_id')
    .notNull()
    .unique()
    .references(() => books.id, { onDelete: 'cascade' }),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const cards = pgTable(
  'cards',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    deckId: uuid('deck_id')
      .notNull()
      .references(() => decks.id, { onDelete: 'cascade' }),
    bookId: uuid('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    question: text('question').notNull(),
    answer: text('answer').notNull(),
    suspended: boolean('suspended').notNull().default(false),
    source: jsonb('source').$type<{ label: string; locator?: StoredLocator }>(),
    // FSRS state
    state: smallint('state').notNull().default(0),
    due: ts('due').notNull().defaultNow(),
    stability: doublePrecision('stability').notNull().default(0),
    difficulty: doublePrecision('difficulty').notNull().default(0),
    scheduledDays: integer('scheduled_days').notNull().default(0),
    learningSteps: integer('learning_steps').notNull().default(0),
    reps: integer('reps').notNull().default(0),
    lapses: integer('lapses').notNull().default(0),
    lastReview: ts('last_review'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [index('cards_deck_idx').on(t.deckId), index('cards_due_idx').on(t.due)],
);

export interface CardSchedule {
  state: number;
  due: string;
  stability: number;
  difficulty: number;
  scheduledDays: number;
  learningSteps: number;
  reps: number;
  lapses: number;
  lastReview: string | null;
}

/** Append-only. kind=review rows are grades; kind=void rows void an earlier review (Undo). */
export const cardReviews = pgTable(
  'card_reviews',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    cardId: uuid('card_id')
      .notNull()
      .references(() => cards.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<'review' | 'void'>().notNull().default('review'),
    /** 1 again, 2 hard, 3 good, 4 easy */
    rating: smallint('rating'),
    /** card state before this review (0 new, 1 learning, 2 review, 3 relearning) */
    stateBefore: smallint('state_before'),
    prev: jsonb('prev').$type<CardSchedule>(),
    voidsId: big('voids_id'),
    durationMs: integer('duration_ms').notNull().default(0),
    reviewedAt: ts('reviewed_at').notNull().defaultNow(),
  },
  (t) => [
    index('card_reviews_card_idx').on(t.cardId),
    index('card_reviews_at_idx').on(t.reviewedAt),
  ],
);

export const needsLook = pgTable(
  'needs_look',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bookId: uuid('book_id').references(() => books.id, { onDelete: 'cascade' }),
    candidateBookId: uuid('candidate_book_id').references(() => books.id, { onDelete: 'set null' }),
    editionId: uuid('edition_id').references(() => editions.id, { onDelete: 'cascade' }),
    kind: text('kind')
      .$type<'duplicate' | 'uncertain_match' | 'unreadable' | 'missing_details'>()
      .notNull(),
    title: text('title').notNull(),
    reason: text('reason').notNull(),
    caption: text('caption'),
    sourceLabel: text('source_label').notNull(),
    sourcePath: text('source_path'),
    action: text('action').$type<'merge' | 'find_details' | 'dismiss'>(),
    /** open | resolved | dismissed */
    status: text('status').notNull().default('open'),
    createdAt: ts('created_at').notNull().defaultNow(),
    resolvedAt: ts('resolved_at'),
  },
  (t) => [index('needs_look_status_idx').on(t.status)],
);

export const sources = pgTable('sources', {
  id: uuid('id').primaryKey().defaultRandom(),
  /** relative to SOURCES_DIR ("." = SOURCES_DIR) */
  path: text('path').notNull().unique(),
  kind: text('kind').$type<'folder' | 'calibre' | 'libation'>().notNull().default('folder'),
  label: text('label').notNull(),
  status: text('status').$type<'idle' | 'scanning' | 'error'>().notNull().default('idle'),
  error: text('error'),
  lastScanAt: ts('last_scan_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const jobs = pgTable(
  'jobs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    kind: text('kind').$type<'scan' | 'import' | 'narration'>().notNull(),
    status: text('status')
      .$type<'queued' | 'running' | 'paused' | 'done' | 'failed' | 'cancelled'>()
      .notNull()
      .default('queued'),
    progress: real('progress'),
    label: text('label').notNull(),
    error: text('error'),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
    /** Paid jobs: the book, the approved estimate, the ceiling and what was spent so far (sum of this job's ai_usage). */
    bookId: uuid('book_id').references(() => books.id, { onDelete: 'cascade' }),
    estimateId: uuid('estimate_id'),
    spentUsd: doublePrecision('spent_usd').notNull().default(0),
    ceilingUsd: doublePrecision('ceiling_usd'),
    minutesLeft: real('minutes_left'),
    /** 'ceiling' when the next chunk would pass the ceiling */
    pauseReason: text('pause_reason'),
    /** Ceiling the owner would need to approve to finish (estimate of the rest + 10%, whole dollars) */
    suggestedCeilingUsd: doublePrecision('suggested_ceiling_usd'),
    cancelRequested: boolean('cancel_requested').notNull().default(false),
    createdAt: ts('created_at').notNull().defaultNow(),
    startedAt: ts('started_at'),
    finishedAt: ts('finished_at'),
  },
  (t) => [index('jobs_created_idx').on(t.createdAt), index('jobs_book_idx').on(t.bookId)],
);

/** Database backups (pg_dump files in BACKUP_DIR, optionally copied to an S3-compatible bucket). */
export const backups = pgTable(
  'backups',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** daily and weekly come from the schedule; manual from "Back up now" */
    kind: text('kind').$type<'daily' | 'weekly' | 'manual'>().notNull(),
    status: text('status')
      .$type<'queued' | 'running' | 'done' | 'failed'>()
      .notNull()
      .default('queued'),
    /** File name inside BACKUP_DIR */
    fileName: text('file_name'),
    sizeBytes: big('size_bytes'),
    error: text('error'),
    /** Object key in the bucket once the off-server copy is uploaded */
    remoteKey: text('remote_key'),
    remoteError: text('remote_error'),
    createdAt: ts('created_at').notNull().defaultNow(),
    finishedAt: ts('finished_at'),
  },
  (t) => [index('backups_created_idx').on(t.createdAt)],
);

// ---------------------------------------------------------------------------
// AI: spending, estimates, narration work, alignments
// ---------------------------------------------------------------------------

/** One row per paid provider request. The month's total is the only spending figure the apps show. */
export const aiUsage = pgTable(
  'ai_usage',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    at: ts('at').notNull().defaultNow(),
    /** narration | preview | chat | … */
    kind: text('kind').notNull(),
    jobId: uuid('job_id').references(() => jobs.id, { onDelete: 'set null' }),
    model: text('model').notNull(),
    characters: integer('characters').notNull().default(0),
    costUsd: doublePrecision('cost_usd').notNull(),
    /** reported (OpenRouter generation stats) | computed (characters × listed price) */
    costSource: text('cost_source').$type<'reported' | 'computed'>().notNull().default('computed'),
    generationId: text('generation_id'),
  },
  (t) => [index('ai_usage_at_idx').on(t.at), index('ai_usage_job_idx').on(t.jobId)],
);

/** Heavy-job estimates; a job can only start from one, and its ceiling is the approved spending cap. */
export const costEstimates = pgTable('cost_estimates', {
  id: uuid('id').primaryKey().defaultRandom(),
  kind: text('kind').$type<'narration'>().notNull(),
  bookId: uuid('book_id')
    .notNull()
    .references(() => books.id, { onDelete: 'cascade' }),
  ebookEditionId: uuid('ebook_edition_id')
    .notNull()
    .references(() => editions.id, { onDelete: 'cascade' }),
  model: text('model').notNull(),
  voice: text('voice').notNull(),
  characters: integer('characters').notNull(),
  chapters: integer('chapters').notNull(),
  costUsd: doublePrecision('cost_usd').notNull(),
  ceilingUsd: doublePrecision('ceiling_usd').notNull(),
  minutes: integer('minutes').notNull(),
  /** request options (e.g. a chapter range) */
  options: jsonb('options').$type<Record<string, unknown>>().notNull().default({}),
  jobId: uuid('job_id'),
  createdAt: ts('created_at').notNull().defaultNow(),
});

/** The narration script of a running job (chapters of paragraphs), written once when it starts. */
export const narrationScripts = pgTable('narration_scripts', {
  jobId: uuid('job_id')
    .primaryKey()
    .references(() => jobs.id, { onDelete: 'cascade' }),
  script: jsonb('script').$type<unknown>().notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
});

/** Finished chunks of a running narration (so a resumed chapter never pays twice). Deleted when the job ends. */
export const narrationChunks = pgTable(
  'narration_chunks',
  {
    jobId: uuid('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    chapter: integer('chapter').notNull(),
    chunk: integer('chunk').notNull(),
    /** relative to the job's work folder */
    file: text('file').notNull(),
    durationMs: integer('duration_ms').notNull(),
    characters: integer('characters').notNull(),
    costUsd: doublePrecision('cost_usd').notNull(),
    /** spans relative to the start of this clip */
    spans: jsonb('spans').$type<unknown>().notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.jobId, t.chapter, t.chunk] })],
);

/** Text ↔ audio alignment between an ebook edition and an audiobook edition. */
export const alignments = pgTable(
  'alignments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    audioEditionId: uuid('audio_edition_id')
      .notNull()
      .references(() => editions.id, { onDelete: 'cascade' }),
    ebookEditionId: uuid('ebook_edition_id')
      .notNull()
      .references(() => editions.id, { onDelete: 'cascade' }),
    granularity: text('granularity').$type<'phrase' | 'paragraph'>().notNull(),
    /** share of the ebook's narratable text covered, 0..1 */
    coverage: real('coverage').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('alignments_pair_idx').on(t.audioEditionId, t.ebookEditionId)],
);

export const alignmentSpans = pgTable(
  'alignment_spans',
  {
    alignmentId: uuid('alignment_id')
      .notNull()
      .references(() => alignments.id, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    href: text('href').notNull(),
    para: integer('para').notNull(),
    /** character offsets in the paragraph text (text_segments.text); null = whole paragraph */
    startChar: integer('start_char'),
    endChar: integer('end_char'),
    startMs: integer('start_ms').notNull(),
    endMs: integer('end_ms').notNull(),
  },
  (t) => [primaryKey({ columns: [t.alignmentId, t.seq] })],
);
