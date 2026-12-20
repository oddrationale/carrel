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

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  email: text('email').notNull(),
  passwordHash: text('password_hash').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [uniqueIndex('users_email_idx').on(sql`lower(${t.email})`)]);

export const sessions = pgTable('sessions', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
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

export const authors = pgTable('authors', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  sortName: text('sort_name').notNull(),
  normName: text('norm_name').notNull().unique(),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [index('authors_name_trgm').using('gin', sql`${t.name} gin_trgm_ops`)]);

export const books = pgTable('books', {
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
  tags: text('tags').array().notNull().default(sql`'{}'::text[]`),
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
}, (t) => [
  index('books_norm_idx').on(t.normTitle, t.normAuthor),
  index('books_title_trgm').using('gin', sql`${t.title} gin_trgm_ops`),
  index('books_norm_title_trgm').using('gin', sql`${t.normTitle} gin_trgm_ops`),
  index('books_created_idx').on(t.createdAt),
]);

export const bookAuthors = pgTable('book_authors', {
  bookId: uuid('book_id').notNull().references(() => books.id, { onDelete: 'cascade' }),
  authorId: uuid('author_id').notNull().references(() => authors.id, { onDelete: 'cascade' }),
  position: smallint('position').notNull().default(0),
}, (t) => [primaryKey({ columns: [t.bookId, t.authorId] }), index('book_authors_author_idx').on(t.authorId)]);

export interface StoredChapter { index: number; title: string; startMs: number; endMs: number }
export interface StoredToc { label: string; href: string; level: number }

export const editions = pgTable('editions', {
  id: uuid('id').primaryKey().defaultRandom(),
  bookId: uuid('book_id').notNull().references(() => books.id, { onDelete: 'cascade' }),
  kind: text('kind').$type<'ebook' | 'audiobook'>().notNull(),
  format: text('format').$type<'epub' | 'pdf' | 'm4b' | 'mp3' | 'm4a' | 'kfx' | 'other'>().notNull(),
  title: text('title').notNull(),
  narrators: text('narrators').array().notNull().default(sql`'{}'::text[]`),
  durationMs: big('duration_ms'),
  sizeBytes: big('size_bytes').notNull().default(0),
  pageCount: integer('page_count'),
  toc: jsonb('toc').$type<StoredToc[]>().notNull().default([]),
  chapters: jsonb('chapters').$type<StoredChapter[]>().notNull().default([]),
  /** spine hrefs with character counts, for fraction <-> href conversion */
  spine: jsonb('spine').$type<{ href: string; chars: number; label: string }[]>().notNull().default([]),
  sourceId: uuid('source_id'),
  /** identity of the imported unit (hash of file hashes) */
  contentHash: text('content_hash').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [index('editions_book_idx').on(t.bookId), index('editions_hash_idx').on(t.contentHash)]);

export const files = pgTable('files', {
  id: uuid('id').primaryKey().defaultRandom(),
  editionId: uuid('edition_id').notNull().references(() => editions.id, { onDelete: 'cascade' }),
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
}, (t) => [index('files_edition_idx').on(t.editionId), index('files_sha_idx').on(t.sha256)]);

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

export const textSegments = pgTable('text_segments', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  editionId: uuid('edition_id').notNull().references(() => editions.id, { onDelete: 'cascade' }),
  spineIndex: integer('spine_index').notNull(),
  spineHref: text('spine_href').notNull(),
  para: integer('para').notNull(),
  chapterLabel: text('chapter_label').notNull(),
  text: text('text').notNull(),
  tsv: tsvector('tsv').generatedAlwaysAs((): SQL => sql`to_tsvector('english', ${textSegments.text})`),
}, (t) => [
  index('text_segments_tsv_idx').using('gin', t.tsv),
  index('text_segments_edition_idx').on(t.editionId, t.spineIndex, t.para),
]);

export const shelves = pgTable('shelves', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const shelfBooks = pgTable('shelf_books', {
  shelfId: uuid('shelf_id').notNull().references(() => shelves.id, { onDelete: 'cascade' }),
  bookId: uuid('book_id').notNull().references(() => books.id, { onDelete: 'cascade' }),
  addedAt: ts('added_at').notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.shelfId, t.bookId] })]);

export interface StoredLocator {
  editionId: string; href?: string; cfi?: string; fraction?: number; audioMs?: number; para?: number;
}

export const progress = pgTable('progress', {
  editionId: uuid('edition_id').primaryKey().references(() => editions.id, { onDelete: 'cascade' }),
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
  bookId: uuid('book_id').notNull().unique().references(() => books.id, { onDelete: 'cascade' }),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const cards = pgTable('cards', {
  id: uuid('id').primaryKey().defaultRandom(),
  deckId: uuid('deck_id').notNull().references(() => decks.id, { onDelete: 'cascade' }),
  bookId: uuid('book_id').notNull().references(() => books.id, { onDelete: 'cascade' }),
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
}, (t) => [index('cards_deck_idx').on(t.deckId), index('cards_due_idx').on(t.due)]);

export interface CardSchedule {
  state: number; due: string; stability: number; difficulty: number; scheduledDays: number;
  learningSteps: number; reps: number; lapses: number; lastReview: string | null;
}

/** Append-only. kind=review rows are grades; kind=void rows void an earlier review (Undo). */
export const cardReviews = pgTable('card_reviews', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  cardId: uuid('card_id').notNull().references(() => cards.id, { onDelete: 'cascade' }),
  kind: text('kind').$type<'review' | 'void'>().notNull().default('review'),
  /** 1 again, 2 hard, 3 good, 4 easy */
  rating: smallint('rating'),
  /** card state before this review (0 new, 1 learning, 2 review, 3 relearning) */
  stateBefore: smallint('state_before'),
  prev: jsonb('prev').$type<CardSchedule>(),
  voidsId: big('voids_id'),
  durationMs: integer('duration_ms').notNull().default(0),
  reviewedAt: ts('reviewed_at').notNull().defaultNow(),
}, (t) => [index('card_reviews_card_idx').on(t.cardId), index('card_reviews_at_idx').on(t.reviewedAt)]);

export const needsLook = pgTable('needs_look', {
  id: uuid('id').primaryKey().defaultRandom(),
  bookId: uuid('book_id').references(() => books.id, { onDelete: 'cascade' }),
  candidateBookId: uuid('candidate_book_id').references(() => books.id, { onDelete: 'set null' }),
  editionId: uuid('edition_id').references(() => editions.id, { onDelete: 'cascade' }),
  kind: text('kind').$type<'duplicate' | 'uncertain_match' | 'unreadable' | 'missing_details'>().notNull(),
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
}, (t) => [index('needs_look_status_idx').on(t.status)]);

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

export const jobs = pgTable('jobs', {
  id: uuid('id').primaryKey().defaultRandom(),
  kind: text('kind').$type<'scan' | 'import'>().notNull(),
  status: text('status').$type<'queued' | 'running' | 'done' | 'failed'>().notNull().default('queued'),
  progress: real('progress'),
  label: text('label').notNull(),
  error: text('error'),
  payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
  createdAt: ts('created_at').notNull().defaultNow(),
  startedAt: ts('started_at'),
  finishedAt: ts('finished_at'),
}, (t) => [index('jobs_created_idx').on(t.createdAt)]);
