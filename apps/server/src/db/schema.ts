import type { EditionExtent } from '@carrel/shared';
import { sql, type SQL } from 'drizzle-orm';
import {
  bigint,
  bigserial,
  boolean,
  customType,
  doublePrecision,
  index,
  integer,
  type AnyPgColumn,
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

/**
 * How outside agents and scripts connect (Settings, Connections): an access token the owner made, or
 * an app that signed in with OAuth (`client_id` set, `token_hash` null; its short-lived tokens are in
 * `oauth_tokens`). Only hashes are stored. Revoking deletes the row, which also ends its OAuth tokens
 * and every file link made with it.
 */
export const accessTokens = pgTable('access_tokens', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  tokenHash: text('token_hash').unique(),
  /** OAuth connections: the app's client ID (the https address of its metadata) */
  clientId: text('client_id'),
  /** The last characters, to tell tokens apart ('' for OAuth connections) */
  hint: text('hint').notNull(),
  scope: text('scope').$type<'read' | 'write'>().notNull().default('read'),
  createdAt: ts('created_at').notNull().defaultNow(),
  lastUsedAt: ts('last_used_at'),
  /** The app that last connected with it, e.g. "claude-code" */
  lastClient: text('last_client'),
});

/**
 * One-time codes from the OAuth approval page, swapped for tokens within minutes. A used code stays
 * until it expires, so a second use is noticed and ends the connection it made.
 */
export const oauthCodes = pgTable('oauth_codes', {
  codeHash: text('code_hash').primaryKey(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  clientId: text('client_id').notNull(),
  clientName: text('client_name').notNull(),
  redirectUri: text('redirect_uri').notNull(),
  /** PKCE S256 */
  codeChallenge: text('code_challenge').notNull(),
  scope: text('scope').$type<'read' | 'write'>().notNull(),
  expiresAt: ts('expires_at').notNull(),
  usedAt: ts('used_at'),
  /** The connection it made */
  connectionId: uuid('connection_id').references(() => accessTokens.id, { onDelete: 'set null' }),
});

/** Access and refresh tokens of OAuth connections. Used refresh tokens stay, to notice reuse. */
export const oauthTokens = pgTable(
  'oauth_tokens',
  {
    tokenHash: text('token_hash').primaryKey(),
    connectionId: uuid('connection_id')
      .notNull()
      .references(() => accessTokens.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<'access' | 'refresh'>().notNull(),
    expiresAt: ts('expires_at').notNull(),
    usedAt: ts('used_at'),
  },
  (t) => [index('oauth_tokens_connection_idx').on(t.connectionId)],
);

/** What tokens changed in the library (MCP write tools), kept for 90 days. */
export const tokenActivity = pgTable(
  'token_activity',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenId: uuid('token_id').references(() => accessTokens.id, { onDelete: 'set null' }),
    /** Kept so the list still makes sense after a token is revoked */
    tokenName: text('token_name').notNull(),
    client: text('client'),
    tool: text('tool').notNull(),
    /** e.g. "Added 12 cards" */
    summary: text('summary').notNull(),
    bookId: uuid('book_id').references(() => books.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('token_activity_created_idx').on(t.createdAt)],
);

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
    /** Width / height of the cover; null until the worker has measured it */
    coverAspect: real('cover_aspect'),
    /** edition kind the cover came from; ebook covers replace audiobook art */
    coverFrom: text('cover_from'),
    coverColor: text('cover_color').notNull(),
    coverInk: text('cover_ink').notNull().default('#f2efe6'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    /** Set while the book is in the trash; the worker deletes it for good TRASH_DAYS later. */
    deletedAt: ts('deleted_at'),
    /** Unused: the parked librarian's setting (tag `librarian-parked`). */
    spoilerProtection: boolean('spoiler_protection'),
    /** The owner's pick of which ebook and audiobook open (null = Carrel chooses). */
    preferredEbookId: uuid('preferred_ebook_id').references((): AnyPgColumn => editions.id, {
      onDelete: 'set null',
    }),
    preferredAudiobookId: uuid('preferred_audiobook_id').references(
      (): AnyPgColumn => editions.id,
      { onDelete: 'set null' },
    ),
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
/**
 * Where an edition, a chapter's audio or a piece of derived content came from. The same structure
 * everywhere, so "AI-made" labels and exports work alike. AI-made = `model` is set.
 */
export interface StoredProvenance {
  /** import = found in a source folder; owner = added by the owner; librarian = made by the AI librarian */
  madeBy: 'import' | 'owner' | 'librarian';
  /** e.g. "openrouter", "elevenlabs", "audible" */
  service?: string;
  /** e.g. "elevenlabs", "microsoft" */
  provider?: string;
  model?: string;
  voice?: string;
  voiceName?: string;
  costUsd?: number;
  note?: string;
  /** The agent that made it, e.g. "Claude Code" */
  agent?: string;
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

/** What a book was before its editions moved into another book. */
export interface StoredWasBook {
  title: string;
  authors: string[];
  year: number | null;
  description: string | null;
  seriesName: string | null;
  seriesIndex: number | null;
  language: string | null;
  identifiers: Record<string, string>;
  tags: string[];
  /** Its cover, relative to the folder of the book it is in now. */
  cover?: { lg: string; sm: string; aspect: number | null; from: string | null };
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
    /** Where this edition came from (null on rows from before provenance = imported). */
    provenance: jsonb('provenance').$type<StoredProvenance>(),
    /** The edition this one was made from (e.g. the ebook a narration was read from). */
    sourceEditionId: uuid('source_edition_id').references((): AnyPgColumn => editions.id, {
      onDelete: 'set null',
    }),
    /** Goes up each time a chapter's audio is added or replaced. */
    version: integer('version').notNull().default(1),
    /** Only places in the full text count as the reader's place in the book. */
    extent: text('extent').$type<EditionExtent>().notNull().default('full'),
    /** The book it was before it was moved into this one, to be able to make it one again. */
    wasBook: jsonb('was_book').$type<StoredWasBook>(),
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
    /** Chapter audio added on its own: where it came from (null = same as the edition). */
    provenance: jsonb('provenance').$type<StoredProvenance>(),
    /** Chapters inside this file, in file time (only when the file has several). */
    chapters: jsonb('chapters').$type<StoredChapter[]>(),
    /** The edition version that added this file. */
    version: integer('version').notNull().default(1),
    /** Set when newer audio replaced this file; it is kept (not played) until the owner removes it. */
    replacedAt: ts('replaced_at'),
    /**
     * The file's key in the library bucket. Null = it is on disk, at rel_path. Deleting the row queues
     * the object for removal (trigger files_forget_object, removed_objects).
     */
    objectKey: text('object_key'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('files_edition_idx').on(t.editionId), index('files_sha_idx').on(t.sha256)],
);

/** Bucket objects whose file is gone from the library; the worker deletes them (services/storage.ts). */
export const removedObjects = pgTable('removed_objects', {
  key: text('key').primaryKey(),
  createdAt: ts('created_at').notNull().defaultNow(),
});

/** Every file seen in a source, so rescans skip unchanged files quickly. */
export const sourceFiles = pgTable('source_files', {
  path: text('path').primaryKey(),
  sourceId: uuid('source_id'),
  sizeBytes: big('size_bytes').notNull(),
  mtimeMs: doublePrecision('mtime_ms').notNull(),
  sha256: text('sha256'),
  /**
   * imported | duplicate | unreadable | removed | skipped, or while it's being read trying (trying_again
   * when the worker stopped during the first try)
   */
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
    /** Transcript lines: audio time in the audiobook edition, and the derived version they came from. */
    startMs: big('start_ms'),
    derivedVersionId: uuid('derived_version_id').references(() => derivedVersions.id, {
      onDelete: 'cascade',
    }),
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
    /** The book it's about. Old narration jobs also keep their ceiling and what was spent. */
    bookId: uuid('book_id').references(() => books.id, { onDelete: 'cascade' }),
    spentUsd: doublePrecision('spent_usd').notNull().default(0),
    ceilingUsd: doublePrecision('ceiling_usd'),
    minutesLeft: real('minutes_left'),
    /** 'ceiling' when the next chunk would pass the ceiling */
    pauseReason: text('pause_reason'),
    /** Ceiling the owner would need to approve to finish (estimate of the rest + 10%, whole dollars) */
    suggestedCeilingUsd: doublePrecision('suggested_ceiling_usd'),
    /** Who asked for it (jobs started through MCP), and what it made. */
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
    result: jsonb('result').$type<Record<string, unknown>>(),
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
    /** Who asked for it ("Back up now" and MCP); null for scheduled backups. */
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
    finishedAt: ts('finished_at'),
  },
  (t) => [index('backups_created_idx').on(t.createdAt)],
);

// ---------------------------------------------------------------------------
// AI spending history
// ---------------------------------------------------------------------------

/** One row per provider request Carrel's own narration paid for (removed; kept as history). */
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

// ---------------------------------------------------------------------------
// Derived content: summaries, chapter notes, transcripts, read-along data, …
// ---------------------------------------------------------------------------

/** Part of the book an item covers. Empty = the whole book. */
export interface StoredDerivedScope {
  editionId?: string;
  /** Chapter label, e.g. "Chapter 3" */
  chapter?: string;
  start?: StoredLocator;
  end?: StoredLocator;
}

/** Something made from a book. Each row has one or more versions (derived_versions). */
export const derivedItems = pgTable(
  'derived_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bookId: uuid('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    /** summary | chapter_notes | study_guide | transcript | read_along | … (open-ended) */
    kind: text('kind').notNull(),
    title: text('title').notNull(),
    scope: jsonb('scope').$type<StoredDerivedScope>().notNull().default({}),
    /** Editions it was made from (read-along: the audiobook, then the ebook). */
    sources: uuid('sources')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    /** How far into the book it reaches, 0..1 (spoiler position); null = nothing to hide. */
    reaches: real('reaches'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('derived_items_book_idx').on(t.bookId, t.kind),
    index('derived_items_sources_idx').using('gin', t.sources),
  ],
);

export const derivedVersions = pgTable(
  'derived_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    itemId: uuid('item_id')
      .notNull()
      .references(() => derivedItems.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    provenance: jsonb('provenance').$type<StoredProvenance>().notNull(),
    /** markdown | text | json | vtt | epub | … */
    format: text('format').notNull(),
    /** Inline content (Markdown, text, JSON) */
    body: text('body'),
    /** Or a file, relative to the book folder */
    relPath: text('rel_path'),
    mime: text('mime'),
    sizeBytes: big('size_bytes').notNull().default(0),
    /** Small per-kind facts, e.g. read-along granularity and coverage */
    meta: jsonb('meta').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('derived_versions_item_idx').on(t.itemId, t.version)],
);

// ---------------------------------------------------------------------------
// Unused: chats with the built-in librarian, which was taken out (tag `librarian-parked`). Kept until
// the owner decides about the chats; so is what its agent remembered, in the schema `agent`.
// ---------------------------------------------------------------------------

export interface StoredChatStep {
  id: string;
  tool: string;
  label: string;
  status: 'running' | 'done' | 'failed';
}
export interface StoredApproval {
  id: string;
  actions: { tool: string; title: string; details: [string, string][] }[];
}

export const chats = pgTable(
  'chats',
  {
    /** Also the agent's thread id */
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** null = about the whole library */
    bookId: uuid('book_id').references(() => books.id, { onDelete: 'cascade' }),
    title: text('title').notNull().default(''),
    /** The agent waits for a yes or no */
    approval: jsonb('approval').$type<StoredApproval>(),
    createdAt: ts('created_at').notNull().defaultNow(),
    lastActivityAt: ts('last_activity_at').notNull().defaultNow(),
  },
  (t) => [
    index('chats_activity_idx').on(t.userId, t.lastActivityAt),
    index('chats_book_idx').on(t.bookId),
  ],
);

export const chatMessages = pgTable(
  'chat_messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    chatId: uuid('chat_id')
      .notNull()
      .references(() => chats.id, { onDelete: 'cascade' }),
    seq: bigserial('seq', { mode: 'number' }).notNull(),
    role: text('role').$type<'user' | 'librarian'>().notNull(),
    /** Markdown, with citations as cite: links */
    text: text('text').notNull().default(''),
    steps: jsonb('steps').$type<StoredChatStep[]>().notNull().default([]),
    status: text('status')
      .$type<'running' | 'done' | 'stopped' | 'failed'>()
      .notNull()
      .default('done'),
    errorCode: text('error_code'),
    model: text('model'),
    /** What the provider charged for this reply, as it reported it */
    costUsd: doublePrecision('cost_usd'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('chat_messages_chat_idx').on(t.chatId, t.seq)],
);
