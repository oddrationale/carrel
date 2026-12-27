import type { HighlightLocator } from '@carrel/shared';
import type { EditionExtent } from '@carrel/shared';
import { sql, type SQL } from 'drizzle-orm';
import {
  bigint,
  bigserial,
  boolean,
  check,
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
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

const bytea = customType<{ data: Buffer }>({
  dataType() {
    return 'bytea';
  },
});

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
    askCarrelAllowed: boolean('ask_carrel_allowed').notNull().default(false),
    /** owner: runs the server. It says nothing about whose books they see. */
    role: text('role').$type<'owner' | 'member'>().notNull().default('member'),
    createdAt: ts('created_at').notNull().defaultNow(),
    /** When a code sent to this address came back. Until then nobody signs in with an email to it. */
    emailConfirmedAt: ts('email_confirmed_at'),
    /** The last sign-in with an email to this address */
    emailUsedAt: ts('email_used_at'),
    /**
     * When whoever runs the server removed them. They can't sign in, everything of theirs stays as it is for 30
     * days, and then it goes (services/leaving.ts).
     */
    removedAt: ts('removed_at'),
    /** Once cleanup has started, even a clock correction mustn't bring back a partial library. */
    deletingAt: ts('deleting_at'),
    /** When whoever runs the server last made a sign-in link for them. They are told on each of their devices. */
    helpedAt: ts('helped_at'),
  },
  (t) => [
    uniqueIndex('users_email_idx').on(sql`lower(${t.email})`),
    // One person runs the server.
    uniqueIndex('users_owner_idx')
      .on(t.role)
      .where(sql`${t.role} = 'owner'`),
    check('users_role_check', sql`${t.role} in ('owner', 'member')`),
    // Someone always runs the server.
    check('users_owner_stays_check', sql`${t.role} <> 'owner' or ${t.removedAt} is null`),
  ],
);

/** Signed-in devices. One ends when it hasn't been used for 90 days (services/sign-in.ts). */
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
  /**
   * When whoever uses it showed who they are, if that isn't when it began: a device signed in from another one is
   * no newer than that one.
   */
  provenAt: ts('proven_at'),
  /** When they put away the note here about a sign-in link made for them (`users.helped_at`) */
  helpSeenAt: ts('help_seen_at'),
});

/**
 * One-time codes, typed or opened as a link (services/sign-in.ts, services/email-codes.ts). Only the hash is kept,
 * and using a code deletes it. `user_id` is null for what is about nobody yet: an invitation, or an address without
 * an account that someone asked a code for. So null alone says nothing: look at `kind`.
 *
 * recovery: made on the server or by whoever runs it, signs in. device: made on one of their devices for another
 * one, signs in. email: mailed, signs in. address: mailed, confirms `email` as someone's.
 * invitation: makes an account, and never opens one (services/invitations.ts). invited: mailed, confirms `email`
 * for whoever is accepting one.
 */
export const signInCodes = pgTable(
  'sign_in_codes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    kind: text('kind')
      .$type<'recovery' | 'device' | 'email' | 'address' | 'invitation' | 'invited'>()
      .notNull(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
    codeHash: text('code_hash').notNull().unique(),
    createdAt: ts('created_at').notNull().defaultNow(),
    expiresAt: ts('expires_at').notNull(),
    /** For mailed ones: where to. For an invitation: the address its maker gave, if any. */
    email: text('email'),
    /** Who asked: a secret only that browser or app has. The 6-digit code works with it and no other. */
    requestHash: text('request_hash'),
    /** The 6-digit code, hashed together with that secret, so that the hash can't be tried out */
    shortHash: text('short_hash'),
    /** How often a 6-digit code was tried */
    tries: smallint('tries').notNull().default(0),
    /** Of an invitation: who it's for, as its maker wrote it */
    name: text('name'),
    /** Of an invitation: it went to `email` by mail, and nobody else was shown it */
    mailed: boolean('mailed').notNull().default(false),
    /** The device a `device` code was made on. Signing that out ends the code too. */
    sessionId: uuid('session_id').references(() => sessions.id, { onDelete: 'cascade' }),
  },
  (t) => [index('sign_in_codes_request_idx').on(t.requestHash)],
);

/**
 * How outside agents and scripts connect (Settings, Connections): an access token the owner made, or
 * an app that signed in with OAuth (`client_id` set, `token_hash` null; its short-lived tokens are in
 * `oauth_tokens`). Only hashes are stored. Revoking deletes the row, which also ends its OAuth tokens
 * and every file link made with it.
 */
export const accessTokens = pgTable(
  'access_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    tokenHash: text('token_hash').unique(),
    /** OAuth connections: the app's client ID (the https address of its metadata, or an id in oauth_clients) */
    clientId: text('client_id'),
    /** The last characters, to tell tokens apart ('' for OAuth connections) */
    hint: text('hint').notNull(),
    scope: text('scope').$type<'read' | 'write'>().notNull().default('read'),
    createdAt: ts('created_at').notNull().defaultNow(),
    lastUsedAt: ts('last_used_at'),
    /** The app that last connected with it, e.g. "claude-code" */
    lastClient: text('last_client'),
    /** Carrel's own agent has it (services/own-agent.ts). While there is one, the agent is on for this person. */
    ownAgent: boolean('own_agent').notNull().default(false),
  },
  (t) => [
    uniqueIndex('access_tokens_own_agent_idx')
      .on(t.userId)
      .where(sql`${t.ownAgent}`),
  ],
);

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

/**
 * Apps that registered themselves to sign in (RFC 7591), such as Gemini. Not anyone's: one can serve several people.
 * One that nobody approved goes after a day.
 */
export const oauthClients = pgTable('oauth_clients', {
  id: text('id').primaryKey(),
  /** What it calls itself; '' without a name, or with one that would mislead */
  name: text('name').notNull(),
  redirectUris: jsonb('redirect_uris').$type<string[]>().notNull(),
  /** For an app that shows with a secret who it is */
  secretHash: text('secret_hash'),
  createdAt: ts('created_at').notNull().defaultNow(),
  /** When somebody last allowed it */
  approvedAt: ts('approved_at'),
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
    /** A refresh token: when it was spent. An access token: its first use */
    usedAt: ts('used_at'),
    /** A spent refresh token: something that came after it was used, so whoever sends it again has a copy */
    replaced: boolean('replaced').notNull().default(false),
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

/**
 * What the server remembers about itself. (`newCardsPerDay` and `theme` here are from before each person had
 * their own, in user_settings. Nothing reads them.)
 */
export const settings = pgTable('settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

/** Each person's own settings. What isn't here is as in DEFAULT_SETTINGS. */
export const userSettings = pgTable(
  'user_settings',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    value: jsonb('value').notNull(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.key] })],
);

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
    /** Whoever added it. An account with books can't be deleted before something is done about them. */
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    /** Set while everyone on the server can see it; null = only its owner. */
    sharedAt: ts('shared_at'),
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
    /**
     * Goes up by itself (`next_access`, migration 0020) whenever its owner, who sees it or whether it's in the trash
     * changes. So what someone agreed to about it counts for one change (services/effects.ts).
     */
    accessVersion: integer('access_version').notNull().default(0),
    /** From before each person had their own pick (user_books). Nothing reads or writes these. */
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
    index('books_owner_idx').on(t.ownerId),
    index('books_shared_idx')
      .on(t.sharedAt)
      .where(sql`${t.sharedAt} is not null`),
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
    /**
     * Who added it to someone else's book. Null = it goes with the book: its owner's, and seen by whoever
     * sees the book. Never the book's own owner.
     */
    addedBy: uuid('added_by').references(() => users.id, { onDelete: 'restrict' }),
    /** For one someone added to another's book: when they shared it; null = only they see it. */
    sharedAt: ts('shared_at'),
    /** Set while the book's owner keeps a shared one out of everyone else's way. */
    hiddenAt: ts('hidden_at'),
    /**
     * Someone else added it, and it became the book's when their account was deleted. Whoever has the book may hide
     * it, but it isn't theirs to lose: it doesn't go with their account as their own hidden files do.
     *
     * Nothing was handed on unmarked before 22 January 2027: account removal shipped on 23 December 2026 and takes
     * 30 days. On a server that updates later, such a file counts as the book owner's own hidden one, which the
     * People page counts before they are removed.
     */
    handedDown: boolean('handed_down').notNull().default(false),
    /** As the one of a book: whenever who sees it or whose it is changes, or the book it's in. */
    accessVersion: integer('access_version').notNull().default(0),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('editions_book_idx').on(t.bookId),
    index('editions_hash_idx').on(t.contentHash),
    index('editions_added_by_idx')
      .on(t.addedBy)
      .where(sql`${t.addedBy} is not null`),
  ],
);

/** What someone chose for a book, their own or a shared one: which ebook and audiobook open for them. */
export const userBooks = pgTable(
  'user_books',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    bookId: uuid('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    /** Null = Carrel chooses. */
    preferredEbookId: uuid('preferred_ebook_id').references(() => editions.id, {
      onDelete: 'set null',
    }),
    preferredAudiobookId: uuid('preferred_audiobook_id').references(() => editions.id, {
      onDelete: 'set null',
    }),
  },
  (t) => [primaryKey({ columns: [t.userId, t.bookId] }), index('user_books_book_idx').on(t.bookId)],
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

/** The same for folders of deleted books in LIBRARY_DIR: a row stays until the folder is gone (library.ts). */
export const removedFolders = pgTable('removed_folders', {
  folder: text('folder').primaryKey(),
  createdAt: ts('created_at').notNull().defaultNow(),
});

/**
 * Single files of books that stay, deleted with someone's account: a row stays until the file is gone, and one with no
 * path until the book's book.json is written again (services/removed-files.ts).
 */
export const removedFiles = pgTable('removed_files', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  bookId: uuid('book_id').references(() => books.id, { onDelete: 'set null' }),
  /** The book's folder then: where to look once the book is gone */
  folder: text('folder').notNull(),
  path: text('path'),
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
  /**
   * For `removed`: whose library it was removed from. Only theirs does without it from then on. (Null on rows from
   * before there were several: the server owner's.)
   */
  removedFor: uuid('removed_for').references(() => users.id, { onDelete: 'cascade' }),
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

export const shelves = pgTable(
  'shelves',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Whose it is. Null: it's the shared library's, and everyone sees it. */
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
    /** Who made a shelf of the shared library. Null once they are gone: the shelf stays. */
    madeBy: uuid('made_by').references(() => users.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('shelves_user_idx').on(t.userId),
    check('shelves_one_library_check', sql`${t.userId} is null or ${t.madeBy} is null`),
  ],
);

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

/** Where each person is in an edition. */
export const progress = pgTable(
  'progress',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    editionId: uuid('edition_id')
      .notNull()
      .references(() => editions.id, { onDelete: 'cascade' }),
    locator: jsonb('locator').$type<StoredLocator>().notNull(),
    fraction: doublePrecision('fraction').notNull(),
    label: text('label').notNull(),
    /** client clock (last writer wins by this) */
    updatedAt: ts('updated_at').notNull(),
    serverUpdatedAt: ts('server_updated_at').notNull().defaultNow(),
    device: text('device'),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.editionId] }),
    index('progress_edition_idx').on(t.editionId),
    index('progress_recent_idx').on(t.userId, t.updatedAt.desc()),
  ],
);

/** The versions and accepted change IDs of a highlight. */
export interface HighlightSync {
  version: number;
  noteVersion: number;
  colorAt: number | null;
  changes: string[];
  /** Its ebook was deleted and it came to this one, where its place isn't known (yet) */
  moved?: 'unchecked' | 'not_found';
}

/** A person's bookmarks and highlights, including their deletion markers. */
export const marks = pgTable(
  'marks',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    id: uuid('id').notNull(),
    editionId: uuid('edition_id')
      .notNull()
      .references(() => editions.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull().default('bookmark'),
    locator: jsonb('locator').$type<StoredLocator | HighlightLocator>().notNull(),
    fraction: doublePrecision('fraction').notNull(),
    label: text('label').notNull(),
    name: text('name'),
    text: text('text'),
    before: text('before'),
    after: text('after'),
    color: text('color'),
    note: text('note'),
    highlightSync: jsonb('highlight_sync').$type<HighlightSync>(),
    createdAt: ts('created_at').notNull(),
    changedAt: ts('changed_at').notNull(),
    // Recognize a retry even if the saved time was capped at the server's now.
    clientChangedAt: ts('client_changed_at'),
    deletedAt: ts('deleted_at'),
  },
  (t) => [primaryKey({ columns: [t.userId, t.id] }), index('marks_edition').on(t.editionId)],
);

/** Someone's cards from a book, their own or a shared one. */
export const decks = pgTable(
  'decks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bookId: uuid('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    /** Whoever makes its cards */
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** Not used: flashcards are always private. It goes with the next clean-up of the tables. */
    sharedAt: ts('shared_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('decks_book_id_owner_id_unique').on(t.bookId, t.ownerId),
    index('decks_owner_idx').on(t.ownerId),
  ],
);

/** What a card says. How it goes for someone who studies it is in card_states. */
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
    source: jsonb('source').$type<{ label: string; locator?: StoredLocator }>(),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    // From before each person had their own schedule (card_states). Nothing reads or writes these.
    suspended: boolean('suspended').notNull().default(false),
    state: smallint('state').notNull().default(0),
    due: ts('due').notNull().defaultNow(),
    stability: doublePrecision('stability').notNull().default(0),
    difficulty: doublePrecision('difficulty').notNull().default(0),
    scheduledDays: integer('scheduled_days').notNull().default(0),
    learningSteps: integer('learning_steps').notNull().default(0),
    reps: integer('reps').notNull().default(0),
    lapses: integer('lapses').notNull().default(0),
    lastReview: ts('last_review'),
  },
  (t) => [index('cards_deck_idx').on(t.deckId), index('cards_due_idx').on(t.due)],
);

/** When a card comes up for someone, and whether they put it aside. Without a row it is new to them. */
export const cardStates = pgTable(
  'card_states',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    cardId: uuid('card_id')
      .notNull()
      .references(() => cards.id, { onDelete: 'cascade' }),
    suspended: boolean('suspended').notNull().default(false),
    // FSRS state
    state: smallint('state').notNull().default(0),
    due: ts('due').notNull(),
    stability: doublePrecision('stability').notNull().default(0),
    difficulty: doublePrecision('difficulty').notNull().default(0),
    scheduledDays: integer('scheduled_days').notNull().default(0),
    learningSteps: integer('learning_steps').notNull().default(0),
    reps: integer('reps').notNull().default(0),
    lapses: integer('lapses').notNull().default(0),
    lastReview: ts('last_review'),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.cardId] }),
    index('card_states_card_idx').on(t.cardId),
    index('card_states_due_idx')
      .on(t.userId, t.due)
      .where(sql`not ${t.suspended}`),
  ],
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

/** What was there before an answer arrived that was given earlier than others. */
export interface ReplacedSchedules {
  /** The schedule both the new one and the first of those after it started from */
  from: CardSchedule;
  /** The answers after it (by `answer_id`), and the `prev` each had */
  answers: { id: string; prev: CardSchedule }[];
  /** What they all came to */
  now: CardSchedule;
}

/**
 * Each person's answers to cards (kind=review), and what takes one back (kind=void, Undo). Rows are only added, but
 * for `state_before` and `prev`: when an answer arrives late, or an older one is taken back, those of the later
 * answers to the card are worked out again. In order of `reviewed_at`, then `id`. (Behind a late answer the later ones
 * to the card also get new ids, so that the last one keeps the highest: older versions of Carrel go by that.)
 */
export const cardReviews = pgTable(
  'card_reviews',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    /** Whoever answered it */
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /**
     * What the answer goes by, made on the device: sent twice, it counts once. A void has the id of an answer that
     * was taken back before it arrived (and no `voids_id`), or one of its own that says nothing.
     */
    answerId: uuid('answer_id').notNull().defaultRandom(),
    /** The device made that id. (Only versions before 0.25 read it, so it matters when going back to one.) */
    named: boolean('named').notNull().default(false),
    cardId: uuid('card_id')
      .notNull()
      .references(() => cards.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<'review' | 'void'>().notNull().default('review'),
    /** 1 again, 2 hard, 3 good, 4 easy */
    rating: smallint('rating'),
    /** the card's state for them before this review (0 new, 1 learning, 2 review, 3 relearning) */
    stateBefore: smallint('state_before'),
    /** and their whole schedule for it: where to start again when an answer from before this one arrives */
    prev: jsonb('prev').$type<CardSchedule>(),
    /** Of an answer that arrived after later ones: what those said before it, to put back when it's taken back */
    replaced: jsonb('replaced').$type<ReplacedSchedules>(),
    voidsId: big('voids_id'),
    durationMs: integer('duration_ms').notNull().default(0),
    reviewedAt: ts('reviewed_at').notNull().defaultNow(),
  },
  (t) => [
    index('card_reviews_card_idx').on(t.cardId),
    index('card_reviews_at_idx').on(t.reviewedAt),
    index('card_reviews_user_idx').on(t.userId, t.reviewedAt),
    uniqueIndex('card_reviews_answer_idx').on(t.userId, t.answerId),
  ],
);

export const needsLook = pgTable(
  'needs_look',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Whose files it is about */
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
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
  (t) => [
    index('needs_look_status_idx').on(t.status),
    index('needs_look_user_idx')
      .on(t.userId)
      .where(sql`${t.status} = 'open'`),
  ],
);

export const sources = pgTable('sources', {
  id: uuid('id').primaryKey().defaultRandom(),
  /** Whose library its books go to */
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'restrict' }),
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
    kind: text('kind').$type<'scan' | 'import'>().notNull(),
    status: text('status')
      .$type<'queued' | 'running' | 'done' | 'failed' | 'cancelled'>()
      .notNull()
      .default('queued'),
    progress: real('progress'),
    label: text('label').notNull(),
    error: text('error'),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
    /** The book it's about. */
    bookId: uuid('book_id').references(() => books.id, { onDelete: 'cascade' }),
    /** Who asked for it (jobs started through MCP), and what it made. */
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
    result: jsonb('result').$type<Record<string, unknown>>(),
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

/** Made from editions, for those editions: of use only to whoever can open them. */
export const READ_ALONG = 'read_along';
export const TRANSCRIPT = 'transcript';

/** "Report a problem" (services/reports.ts). Only the admin reads them. */
export const problemReports = pgTable('problem_reports', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  text: text('text').notNull(),
  page: text('page').notNull(),
  /** The kind of phone or browser */
  system: text('system').notNull(),
  appVersion: text('app_version').notNull(),
  serverVersion: text('server_version').notNull(),
  /** The MIME type of its screenshot; null without one */
  screenshotType: text('screenshot_type'),
  /** The picture itself, so that it goes with the row. The list never loads it. */
  screenshot: bytea('screenshot'),
  createdAt: ts('created_at').notNull().defaultNow(),
  doneAt: ts('done_at'),
});

/** Something made from a book. Each row has one or more versions (derived_versions). */
export const derivedItems = pgTable(
  'derived_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bookId: uuid('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    /** Whoever made it, and the only one who sees it. (A transcript or read-along goes with its editions instead.) */
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /**
     * Set while its maker shares it with everyone who sees the book: summaries and notes only. A transcript or
     * read-along goes with its editions, and never has it.
     */
    sharedAt: ts('shared_at'),
    /** Set while the book's owner keeps a shared one out of everyone else's way. */
    hiddenAt: ts('hidden_at'),
    /** As the one of a book: whenever who sees it or whose it is changes, or the book it's in. */
    accessVersion: integer('access_version').notNull().default(0),
    /** summary | chapter_notes | study_guide | transcript | read_along | … (open-ended) */
    kind: text('kind').notNull(),
    title: text('title').notNull(),
    scope: jsonb('scope').$type<StoredDerivedScope>().notNull().default({}),
    /** Editions it was made from (read-along: the audiobook, then the ebook; a transcript: its audiobook). */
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
    index('derived_items_owner_idx').on(t.ownerId),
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

/**
 * What a person let Ask Carrel spend on one book's narration or transcript, once they were asked in the chat
 * (services/paid-audio.ts). It belongs to the agent's access token: turning Ask Carrel off, or changing what it may do,
 * deletes the token and ends it. In millionths of a US dollar.
 */
export const audioAllowances = pgTable(
  'audio_allowances',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tokenId: uuid('token_id')
      .notNull()
      .references(() => accessTokens.id, { onDelete: 'cascade' }),
    editionId: uuid('edition_id')
      .notNull()
      .references(() => editions.id, { onDelete: 'cascade' }),
    work: text('work').$type<'narrate' | 'transcribe'>().notNull(),
    /** The question's own name. A yes counts for just this one, and once. */
    mark: text('mark').notNull().unique(),
    /** The chat in which the person said yes. None yet: they were only asked. */
    chatId: uuid('chat_id'),
    /** Since when it may be spent: once the agent went on after the yes */
    openedAt: ts('opened_at'),
    agreed: integer('agreed').notNull(),
    spent: integer('spent').notNull().default(0),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('audio_allowances_chat_idx').on(t.chatId),
    check('audio_allowances_spent', sql`${t.spent} between 0 and ${t.agreed}`),
  ],
);
