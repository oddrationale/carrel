/**
 * Carrel API contract (first build), as zod schemas.
 * Mirrors the wiki's First-build-plan "API contract". Additions are listed on its API-changes page.
 * IDs are UUID strings, times are ISO strings, durations are milliseconds.
 *
 * Framework-free: only depends on zod, so it works in Node, Vite and React Native.
 */
import { z } from 'zod';
import { MAX_REPORT_TEXT, REPORT_PAGES } from './report.js';
import { knownTimeZone } from './time-zone.js';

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

/**
 * Addition (level 20): what there is of a book to read or listen to. `ebook` is one that isn't a PDF. What goes with
 * a book, such as a guide, counts only when the book has nothing else.
 */
export const BookFormat = z.enum(['ebook', 'pdf', 'audiobook', 'readalong']);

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

/** An AI narration's voice, from the edition's provenance (Addition). Apps from before provenance read it. */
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

/** Someone else on this server, by name: whoever shared a book, or a file on it. (Level 7) */
export const Sharer = z.object({ id, name: z.string() });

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
  /** Addition: when this edition was added, which tells two copies of a file apart. */
  addedAt: isoTime.optional(),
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
  /**
   * Addition: true when someone else added it to this person's book and this person hid it from everybody but them.
   * It then doesn't open by itself and isn't searched.
   */
  hidden: z.boolean().optional(),
  /**
   * Addition: true when this person added it to someone else's book and the book's owner hid it. This person keeps it;
   * nobody else sees it, also when it's shared.
   */
  hiddenByOwner: z.boolean().optional(),
  /** Addition: who added it, when that is neither this person nor the book's owner. Only they can change it. */
  addedBy: Sharer.optional(),
  /** Addition: true when this person added it to someone else's book, so they can change it. */
  yours: z.boolean().optional(),
  /**
   * Addition: true when whoever added it to someone else's book lets everyone who sees the book see it. Absent on
   * what came with the book, which everyone who sees the book sees.
   */
  shared: z.boolean().optional(),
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
  /**
   * Addition (level 24), of the person's own summaries and notes: they share it, so whoever sees the book can read
   * the newest version, once the book is shared.
   */
  shared: z.boolean().optional(),
  /**
   * Addition (level 24), of the person's own: the book's owner hides it from everyone else. It stays so when they stop
   * sharing it and share it again, and is said also meanwhile.
   */
  hiddenByOwner: z.boolean().optional(),
});

/**
 * A summary or notes that someone else shared (level 24). Only the newest version is theirs to read: there is no
 * history, and `provenance` says no more than who or what made it and with which model.
 */
export const SharedDerivedItem = DerivedItem.extend({
  /** Who shared it */
  by: Sharer,
  /** For the book's owner: they hide it from everyone else */
  hidden: z.boolean().optional(),
});

export const BookProgressSummary = z.object({
  kind: EditionKind,
  fraction: z.number(),
  label: z.string(),
  updatedAt: isoTime,
});

/** The series a book is in, and which volume of it. */
export const BookSeries = z.object({ name: z.string(), index: z.number().optional() });
/** A series and how many of its books the person asking can see. */
export const Series = z.object({ name: z.string(), bookCount: z.number() });
export const SeriesResponse = z.object({ items: z.array(Series) });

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
  /** Addition: true when everyone on this server sees it. */
  shared: z.boolean().optional(),
  /** Addition: whose it is, when it's someone else's. Only they can change or remove it. */
  sharedBy: Sharer.optional(),
  /** Addition (level 22): of a book you share, how many of its files only you see. Absent when none. */
  onlyYou: z.number().int().positive().optional(),
  /** Addition (level 20): what of the book the person asking can open. */
  formats: z.array(BookFormat).optional(),
  /** Addition (level 21): in lists too. (A book's own answer had it before.) */
  series: BookSeries.optional(),
});

export const Jump = z.object({
  /** The kind whose place is further along (where the position comes from). */
  from: EditionKind,
  /** The kind that is behind; `locator` points into this kind's edition. */
  to: EditionKind,
  /** Place label in the target edition, e.g. "Chapter 5" or "1:02:10". */
  label: z.string(),
  locator: Locator,
  /**
   * Addition (level 33): the same place in an ebook as its file and paragraph. Open this one when it's there: the
   * reader counts `fraction` by the size of the book's files, not by their text.
   */
  place: Locator.optional(),
});

export const DeckRef = z.object({
  id: z.string(),
  total: z.number(),
  due: z.number(),
  new: z.number(),
});

export const JobKind = z.enum(['scan', 'import']);
export const JobStatus = z.enum(['queued', 'running', 'done', 'failed', 'cancelled']);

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
  /** The book it adds to. */
  bookId: z.string().optional(),
});

/** Read-along for a book: an aligned (narrated) audiobook and the ebook it follows. */
export const ReadAlong = z.object({
  /** Addition: the read-along item in the book's derived content. */
  id: z.string().optional(),
  audioEditionId: z.string(),
  ebookEditionId: z.string(),
  /** What is followed: each phrase, or each paragraph. */
  granularity: z.enum(['phrase', 'paragraph']),
  /** Share of the ebook's narratable text that is synced, 0..1. */
  coverage: z.number(),
});

export const BookDetail = BookSummary.extend({
  description: z.string().optional(),
  editions: z.array(Edition),
  tags: z.array(z.string()),
  /** One's own shelves that it is on. */
  shelves: z.array(z.object({ id, name: z.string() })),
  /** Addition: shelves of the shared library that it is on. Only a shared book is on any. */
  sharedShelves: z.array(z.object({ id, name: z.string() })).optional(),
  reading: Progress.optional(),
  listening: Progress.optional(),
  jump: Jump.optional(),
  /** Every book has a deck (it may be empty); GET /decks lists only decks with cards. */
  deck: DeckRef,
  /** Active jobs for this book (queued or running), e.g. files being added. */
  jobs: z.array(Job),
  /** The read-along pair to use: the chosen audiobook and ebook when synced, else the newest, or null. */
  readAlong: ReadAlong.nullable(),
  /**
   * Addition: the edition of each kind that Read and Listen open: the owner's pick, else the one with
   * the most recent place, else the first (EPUBs, then from API level 13 PDFs; recorded audiobooks before AI
   * narrations).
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
   * Addition (level 24): summaries and notes that others shared on this book. They are apart from `derived`, which
   * apps from before take to be the person's own.
   */
  sharedDerived: z.array(SharedDerivedItem).optional(),
  /**
   * Addition: the furthest place reached in the book, 0..1 (for spoiler protection). Excerpts and
   * adaptations don't count, unless the book has nothing else.
   */
  furthest: z.number().optional(),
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
  /** In a PDF with the page: "Coming home · Page 12", or "Page 12" when it has no list of chapters */
  chapterLabel: z.string(),
  /** In a PDF `#page=12` */
  href: z.string(),
  /** HTML-escaped text with <mark>…</mark> around hits */
  snippet: z.string(),
  /** Paragraph index within href (0-based, counting non-empty block elements) */
  para: z.number(),
  /** Addition: transcript hits are in an audiobook edition; play from here (ms, whole-book time). */
  audioMs: z.number().optional(),
});

export const PASSAGE_BOOK_PAGE_SIZE = 20;

export const SearchResult = z.object({
  books: z.array(BookSummary),
  passages: z.array(Passage),
  passageTotalsByBook: z.array(z.object({ bookId: z.string(), total: z.number() })),
  /** When requested, summaries for one page of books with matching passages. */
  passageBooks: z.array(BookSummary).optional(),
  /** Addition (level 21): series whose names match, each with all of its books counted. */
  series: z.array(Series).optional(),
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
  /** Addition (level 6): whose library its books go to. While they are `removed` it isn't scanned. */
  person: z.object({ id, name: z.string(), removed: z.boolean() }).optional(),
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
  /** Addition: the second copy that `merge` would delete, on an item of kind `duplicate`, if you can see it. */
  editionId: z.string().optional(),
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
   * is measured over. 0 means there's no figure yet.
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

const TimeZone = z
  .string()
  .max(64)
  .refine((name) => knownTimeZone(name) !== undefined, 'Unknown time zone.');

export const Settings = z.object({
  newCardsPerDay: NewCardsPerDay,
  theme: Theme,
  /** Whose midnight starts this person's study day ("Europe/Paris"). Missing until an app said so: the server's. */
  timeZone: z.string().optional(),
});

export const Role = z.enum(['owner', 'member']);
export const User = z.object({
  id,
  name: z.string(),
  email: z.string(),
  /**
   * Addition (level 6). owner: runs the server, so has its sources, backups and people too. Servers from before
   * it don't say, and have only an owner.
   */
  role: Role.optional(),
});

// ---------------------------------------------------------------------------
// Requests and responses, per endpoint
// ---------------------------------------------------------------------------

export const OkResponse = z.object({ ok: z.literal(true) });

export const StatusResponse = z.object({
  setupNeeded: z.boolean(),
  version: z.string(),
  serverName: z.string(),
  /** Addition: when the server process started (ISO time); changes on every restart or deploy. */
  startedAt: isoTime.optional(),
  /** Addition: the server's API level (see version.ts). */
  apiLevel: z.number().int().optional(),
  /** Addition: the lowest app API level the server accepts. */
  minAppApiLevel: z.number().int().optional(),
  /** Addition (level 4): how people sign in here. */
  signIn: z.object({ password: z.boolean(), email: z.boolean() }).optional(),
});

/**
 * An email address as Carrel keeps it: plain ASCII, so that no other letter can look or count like one of these
 * (the Kelvin sign becomes a k in lower case), and in lower case.
 */
export const EmailAddress = z
  .string()
  .trim()
  .max(254)
  .email()
  .transform((a) => a.toLowerCase());

const newPassword = z.string().min(10).max(1024);
const deviceName = z.string().max(200);

export const SetupRequest = z.object({
  name: z.string().trim().min(1).max(200),
  email: z.string().trim().email().max(320),
  password: newPassword,
  /** Addition: the code from the server's log. Needed since level 2. */
  code: z.string().max(100).optional(),
  /** Addition */
  deviceName: deviceName.optional(),
});

export const SessionKind = z.enum(['web', 'device']);

export const LoginRequest = z.object({
  email: z.string().trim().min(1).max(320),
  password: z.string().min(1).max(1024),
  deviceName: deviceName.optional(),
  kind: SessionKind.optional(),
});

export const AuthResponse = z.object({ token: z.string(), user: User });
export const MeResponse = z.object({
  user: User,
  /**
   * Addition (level 6): when whoever runs the server made a sign-in link for this account, until that is put away on
   * this device (POST /auth/help-seen) or 30 days old. With it they could have signed in as this person.
   */
  helpedAt: isoTime.optional(),
});

// ---------------------------------------------------------------- Devices, password, one-time codes (level 2)

/** A signed-in browser or phone. */
export const Device = z.object({
  id,
  name: z.string(),
  kind: SessionKind,
  /** The one that asks */
  current: z.boolean(),
  signedInAt: isoTime,
  lastUsedAt: isoTime,
});
export const DevicesResponse = z.object({ items: z.array(Device) });

export const ChangePasswordRequest = z.object({
  currentPassword: z.string().min(1).max(1024),
  newPassword,
  /** Addition (level 4): also end every connection of agents and scripts */
  disconnectAgents: z.boolean().optional(),
});
/** Addition (level 4) */
export const SignOutOthersRequest = z.object({ disconnectAgents: z.boolean().optional() });

/** Sign in with a one-time code, typed or from a link. */
export const CodeSignInRequest = z.object({
  code: z.string().min(1).max(100),
  /** Also choose a new password. Signs out the other devices. */
  newPassword: newPassword.optional(),
  deviceName: deviceName.optional(),
  kind: SessionKind.optional(),
});

// ---------------------------------------------------------------- Email (level 4)

/**
 * The answer to asking for a code by email, the same whether or not one was sent. The 6-digit code in that email
 * only works together with `request`, so only for whoever asked. Asking again with it keeps codes sent before
 * working on the same screen.
 */
export const EmailCodeResponse = z.object({ request: z.string() });
const request = z.string().max(100);
const shortCode = z.string().min(1).max(20);

/** Ask for an email to sign in with. */
export const EmailSignInRequest = z.object({ email: EmailAddress, request: request.optional() });
export const EmailCodeSignInRequest = z.object({
  request,
  code: shortCode,
  deviceName: deviceName.optional(),
  kind: SessionKind.optional(),
});

/** Send a code to one's own address, as a test, or to a new one, which replaces it once the code comes back. */
export const ConfirmEmailRequest = z.object({ email: EmailAddress, request: request.optional() });
export const ConfirmEmailCodeRequest = z.object({ request, code: shortCode });

/** GET /auth/sign-in: one's address, and how signing in works here. */
export const SignInSettings = z.object({
  email: z.string(),
  /** A code sent to it has come back */
  emailConfirmed: z.boolean(),
  /** Has signed in with an email to it */
  emailUsed: z.boolean(),
  /** Runs this server, and may turn passwords off */
  owner: z.boolean(),
  /** The server can send email */
  canSend: z.boolean(),
  /** For the owner: what is wrong with the email settings, or with the last email */
  problem: z.string().optional(),
  /** Passwords work now */
  passwords: z.boolean(),
  /** Set to off. They still work while the server can't send email. */
  passwordsOff: z.boolean(),
});
export const PasswordsRequest = z.object({
  on: z.boolean(),
  /**
   * Addition (level 6), for turning them off: everyone who has no confirmed address and so can't sign in any more
   * (`emailConfirmed` in GET /people), by id. 409 `people_left_out` when someone isn't in it.
   */
  leaveOut: z.array(id).max(1000).optional(),
});

// ---------------------------------------------------------------- People and invitations (level 6)

/** A code that works once, and the page that takes it, for whoever it's for. Shown once. */
export const OneTimeCode = z.object({ code: z.string(), link: z.string(), expiresAt: isoTime });

export const SetAskCarrelAccess = z.object({ allowed: z.boolean() });

/** Someone with an account here, for whoever runs the server. */
export const PersonOnServer = z.object({
  /** Absent when the admin cannot change this person's access. */
  askCarrelAllowed: z.boolean().optional(),
  id,
  name: z.string(),
  email: z.string(),
  role: Role,
  /** A code sent to their address has come back, so they can sign in by email */
  emailConfirmed: z.boolean(),
  /** When one of the devices they are signed in on was last used; none: signed in nowhere */
  lastSeenAt: isoTime.optional(),
  /** What the files they added take, in bytes */
  sizeBytes: z.number(),
  /**
   * Files in books that stay which only they can open (level 25). Those are deleted for good with their account.
   * How many and how big, never which; absent when there are none.
   */
  onlyTheirs: z.object({ files: z.number().int(), sizeBytes: z.number() }).optional(),
  /** Set once they are removed. Until `keptUntil` everything of theirs is kept and they can be brought back. */
  removedAt: isoTime.optional(),
  keptUntil: isoTime.optional(),
});
/** An invitation nobody has accepted yet. */
export const Invitation = z.object({
  id,
  name: z.string(),
  email: z.string().optional(),
  /** It was sent to `email` */
  mailed: z.boolean(),
  invitedAt: isoTime,
  expiresAt: isoTime,
});
export const PeopleResponse = z.object({
  people: z.array(PersonOnServer),
  invitations: z.array(Invitation),
  /** The server can send email, so invitations too, and an invitation needs no address */
  canSend: z.boolean(),
});
export const InviteRequest = z.object({
  /** Who it's for. They can choose another name. */
  name: z.string().trim().min(1).max(200),
  /** What they sign in with. Needed when the server can't send email, which could ask them for it. */
  email: EmailAddress.optional(),
  /** Send it there. Otherwise the answer has the code and link, to pass on. */
  send: z.boolean().optional(),
});
export const InviteResponse = z.object({
  invitation: Invitation,
  /** Unless it was sent */
  code: OneTimeCode.optional(),
});

/** What someone with an invitation is asked for. Looking doesn't use it up. */
export const LookAtInvitationRequest = z.object({ code: z.string().min(1).max(100) });
export const InvitationDetails = z.object({
  serverName: z.string(),
  /** As whoever invited them wrote it */
  name: z.string(),
  email: z.string().optional(),
  /** That address can be used without a code from an email to it */
  emailNeedsNoCode: z.boolean(),
  /** They choose a password. Otherwise they sign in by email, and none is taken. */
  password: z.boolean(),
  /** Another address can be used, with a code from an email to it */
  canSend: z.boolean(),
});
/** Send a 6-digit code to the address someone wants to use. */
export const InvitationEmailRequest = z.object({
  code: z.string().min(1).max(100),
  email: EmailAddress,
  request: request.optional(),
});
export const AcceptInvitationRequest = z.object({
  code: z.string().min(1).max(100),
  name: z.string().trim().min(1).max(200),
  email: EmailAddress,
  /** From the email to that address, with the `request` that asking for it returned */
  emailCode: z.object({ request, code: shortCode }).optional(),
  password: newPassword.optional(),
  deviceName: deviceName.optional(),
  kind: SessionKind.optional(),
});

/** An address for one file or cover that works without signing in, for an hour or until this device signs out. */
export const MediaLink = z.object({ url: z.string(), expiresAt: isoTime });

export const LibraryHome = z.object({
  continue: z.array(BookSummary),
  recentlyAdded: z.array(BookSummary),
  total: z.number(),
  needsLookCount: z.number(),
  /** Addition: books in the trash. */
  trashCount: z.number().optional(),
  /** Addition: how many of `total` are this person's own. */
  ownCount: z.number().optional(),
  /** Addition: everyone who shares books here, this person too, and how many. Empty when nothing is shared. */
  sharing: z.array(Sharer.extend({ bookCount: z.number() })).optional(),
  /** Whether another person has an active account on the server. */
  hasOtherPeople: z.boolean().optional(),
  /** Addition (level 20): every format that some book the person can open has. */
  formats: z.array(BookFormat).optional(),
  /** Addition (level 20): whether the person has a place in any book here, finished ones too. */
  hasProgress: z.boolean().optional(),
  /** Addition (level 21): whether any book here is in a series. */
  hasSeries: z.boolean().optional(),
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

/** mine = the viewer's own books, shared or not; shared = those everyone here sees, the viewer's too (Addition). */
export const BooksOf = z.enum(['mine', 'shared']);

const formatList = () => {
  const one = BookFormat.options.join('|');
  return z
    .string()
    .regex(new RegExp(`^(${one})(,(${one}))*$`), `Name one or more of ${one}, with commas between.`)
    .optional();
};
/** Addition (level 20): books only the person asking sees, or books everyone sees. */
export const BookAudience = z.enum(['private', 'everyone']);
/** Addition (level 20): narrowing a list or a search by what a book has and who sees it. All of them must hold. */
const bookFilters = {
  /** Formats the book has, e.g. `pdf,audiobook` */
  has: formatList(),
  /** Formats it doesn't have */
  lacks: formatList(),
  audience: BookAudience.optional(),
};

export const BooksQuery = z.object({
  q: z.string().optional(),
  author: z.string().optional(),
  shelf: z.string().optional(),
  whose: BooksOf.optional(),
  /** Addition: only the books this person shares. */
  sharedBy: z.string().uuid().toLowerCase().optional(),
  /** Addition (level 21): only the books of this series. Without `sort`, in the series' order. */
  series: z.string().max(1000).optional(),
  ...bookFilters,
  sort: BookSort.optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

export const BooksResponse = z.object({ items: z.array(BookSummary), total: z.number() });
export const BookLettersQuery = BooksQuery.omit({ limit: true, offset: true });
export const BookLettersResponse = z.object({
  total: z.number().int().nonnegative(),
  /** Whether the list has books shared by another person. */
  hasSharedBy: z.boolean(),
  /** Each letter's first position and number of books in the filtered, sorted list. */
  letters: z.array(
    z.object({
      letter: z.string(),
      offset: z.number().int().nonnegative(),
      count: z.number().int().positive(),
    }),
  ),
});

// ---------------------------------------------------------------- Problem reports (addition, level 30)

export const NewReportRequest = z.object({
  text: z.string().trim().min(1).max(MAX_REPORT_TEXT),
  /** The kind of page, never its address or title */
  page: z.enum(REPORT_PAGES),
  /** The kind of phone or browser, e.g. "Pixel 8 · Android 15" */
  system: z.string().trim().max(80),
  appVersion: z.string().trim().max(20),
  /** A finished upload of a PNG, JPEG or WebP picture */
  screenshot: z.string().uuid().toLowerCase().optional(),
});

export const ProblemReport = z.object({
  id,
  createdAt: isoTime,
  from: z.object({ name: z.string() }),
  text: z.string(),
  page: z.string(),
  system: z.string(),
  appVersion: z.string(),
  serverVersion: z.string(),
  /** Whether it has one, at GET /reports/{id}/screenshot */
  screenshot: z.boolean(),
  done: z.boolean(),
});

export const ProblemReportsResponse = z.object({ items: z.array(ProblemReport) });

export const PatchReportRequest = z.object({ done: z.boolean() });

// ---------------------------------------------------------------- Saved views (addition, level 20)

export const VIEWS_MAX = 50;
export const VIEW_NAME_MAX = 60;

/** Which books a saved view shows: a place in the library, narrowed. */
export const ViewFilters = z.object({
  whose: BooksOf.optional(),
  shelf: z.string().uuid().toLowerCase().optional(),
  author: z.string().uuid().toLowerCase().optional(),
  /** Addition (level 21): a series, by name */
  series: z.string().max(1000).optional(),
  /** Whose books: the person who added them */
  addedBy: z.string().uuid().toLowerCase().optional(),
  ...bookFilters,
});

const viewName = z.string().trim().min(1).max(VIEW_NAME_MAX);
export const SavedView = z.object({
  id: z.string(),
  name: z.string(),
  filters: ViewFilters,
  sort: BookSort.optional(),
});
export const ViewsResponse = z.object({ items: z.array(SavedView) });
export const SaveViewRequest = z.object({
  name: viewName,
  filters: ViewFilters,
  sort: BookSort.optional(),
  /** Take the place of a view of the same name. Without it that is a 409, `name_taken`. */
  replace: z.boolean().optional(),
});
export const RenameViewRequest = z.object({ name: viewName });

export const PatchBookRequest = z.object({
  title: z.string().trim().min(1).max(1000).optional(),
  authors: z.array(z.string().trim().min(1).max(500)).optional(),
  year: z.number().int().min(-5000).max(3000).nullable().optional(),
  description: z.string().max(100_000).nullable().optional(),
});

/**
 * How wide a cover is at most: `lg` 1200, `sm` 320 and `xs` 240 pixels. `xs` is an addition (level 27) for lists on a
 * phone and for keeping many covers there. A server below that level sends the large one for it, so don't ask it.
 */
export const CoverSize = z.enum(['sm', 'lg', 'xs']);

export const AuthorsResponse = z.object({
  items: z.array(z.object({ id, name: z.string(), bookCount: z.number() })),
});

export const Shelf = z.object({
  id,
  name: z.string(),
  bookCount: z.number(),
  /** Addition: it is the shared library's, and everyone on this server sees it. */
  shared: z.boolean().optional(),
  /** Addition: who made a shared shelf, when it's someone else. */
  madeBy: Sharer.optional(),
  /** Addition: whether this person can rename and delete it. (They can put books on every shelf they see.) */
  canChange: z.boolean().optional(),
});
export const ShelvesResponse = z.object({
  /** One's own shelves. */
  items: z.array(Shelf),
  /** Addition: the shared library's shelves. */
  shared: z.array(Shelf).optional(),
});

// ---------------------------------------------------------------- Catalog (addition, level 27)

/**
 * A book as lists show it. Without the place in it: that changes with every page, and the catalog would never stay
 * the same.
 */
export const CatalogBook = BookSummary.omit({ progress: true }).extend({
  /** What it goes by in a list by author: the first author's name, last name first. Absent without authors. */
  authorSort: z.string().optional(),
  /**
   * Another one as soon as the person sees other files of the book, or a newer version of one, also when it looks the
   * same in a list. For a phone that keeps some of them: it then asks for the book itself.
   */
  filesTag: z.string(),
});
export const CatalogShelf = Shelf.extend({
  /** The books on it that the person sees, in the order of `books`. */
  bookIds: z.array(id),
});
/**
 * Every book and shelf a person sees, as of one moment. What isn't in it isn't there for them: it was deleted, isn't
 * shared any more, or never was theirs to see.
 */
export const LibraryCatalog = z.object({
  /** In the order of a list by title. */
  books: z.array(CatalogBook),
  /** One's own shelves by name, and then those of the shared library. */
  shelves: z.array(CatalogShelf),
});

/**
 * Addition (level 28): where a person was last in a book, as lists show it: in whichever of its editions that was. An
 * excerpt, adaptation or companion only counts when they see nothing else of the book.
 */
export const LibraryPlace = BookProgressSummary.extend({
  bookId: id,
  /** Whether they have finished it, in any of those editions. */
  finished: z.boolean(),
});
/** Of every book they see and have opened, the last opened first. To fill lists: a book opens with its own. */
export const LibraryPlacesResponse = z.object({ items: z.array(LibraryPlace) });

const shelfName = z.string().trim().min(1).max(200);
export const CreateShelfRequest = z.object({
  name: shelfName,
  /** Addition: make it a shelf of the shared library, which everyone on this server sees. */
  shared: z.boolean().optional(),
});
/** Addition: rename a shelf. */
export const PatchShelfRequest = z.object({ name: shelfName });
/** Addition: let everyone on this server see books of one's own, or keep them to oneself again. */
export const ShareBooksRequest = z.object({
  bookIds: z.array(z.string().uuid().toLowerCase()).min(1).max(500),
  shared: z.boolean(),
});
/** Those that couldn't be done just now, and are as they were. */
export const ShareBooksResponse = z.object({ failed: z.array(z.string()) });
/** Addition: let everyone who sees the book see a file one added to it, or keep that to oneself again. */
export const ShareEditionRequest = z.object({ shared: z.boolean() });
/** Addition: hide a file that someone else shared on one's own book, or show it again. */
export const HideEditionRequest = z.object({ hidden: z.boolean() });
/** Addition: move other books into a book, as something that goes with it or as the same book. */
export const MoveIntoBookRequest = z.object({
  bookIds: z.array(z.string().uuid().toLowerCase()).min(1).max(100),
  /**
   * What the moved books are to this one. companion (the default), excerpt and adaptation show under
   * Study; full = the same book in another format.
   */
  as: EditionExtent.default('companion'),
  /**
   * Addition (level 22): when the book is shared, let everyone see the files that others couldn't see before. Without
   * it they stay hidden from others. An access token can't send this request at all: an agent uses the MCP tool,
   * which asks first.
   */
  share: z.boolean().optional(),
});
export const ShelfBookRequest = z.object({ bookId: z.string() });
/** How many books can be put on a shelf in one request. */
export const SHELF_ADD_MAX = 200;
/** Addition (level 19): `bookIds` puts several books on a shelf at once, all of them or none. */
export const AddToShelfRequest = z
  .object({
    bookId: z.string().optional(),
    bookIds: z.array(z.string().uuid().toLowerCase()).min(1).max(SHELF_ADD_MAX).optional(),
  })
  .refine((v) => (v.bookId === undefined) !== (v.bookIds === undefined), {
    message: 'Give either bookId or bookIds.',
  });

export const TocResponse = z.object({ items: z.array(TocItem) });

export const AudioResponse = z.object({
  tracks: z.array(AudioTrack),
  chapters: z.array(Chapter),
  durationMs: z.number(),
});
/** The same, with addresses for the tracks that work without signing in until `expiresAt` or this device signs out. */
export const AudioLinks = AudioResponse.extend({ expiresAt: isoTime });

export const PutProgressRequest = z.object({
  locator: Locator,
  fraction: z.number().min(0).max(1),
  label: z.string().max(500),
  /** When the person moved there by the server's clock (`Carrel-Time`), not when it is sent. The newest wins. */
  clientUpdatedAt: isoTime,
  /** Addition: whose place it is. 409 `other_person` when someone else is signed in by now. */
  userId: z.string().max(100).optional(),
  /** Addition: optional device name for display */
  device: z.string().max(200).optional(),
});

export const Bookmark = z.object({
  id: z.uuid(),
  editionId: z.uuid(),
  locator: Locator.extend({
    editionId: z.uuid(),
    cfi: z.string().max(10_000).optional(),
    href: z.string().max(10_000).optional(),
  }),
  fraction: z.number().min(0).max(1),
  label: z.string().max(500),
  name: z.string().max(500).nullable(),
  createdAt: z.iso.datetime(),
  changedAt: z.iso.datetime(),
});
export const BookmarkList = z.object({ items: z.array(Bookmark) });
export type BookmarkList = z.infer<typeof BookmarkList>;
export const BookmarkPerson = z.object({ userId: z.uuid().toLowerCase() });
export const PutBookmarkRequest = Bookmark.omit({ id: true }).extend(BookmarkPerson.shape);
export type Bookmark = z.infer<typeof Bookmark>;
export type PutBookmarkRequest = z.infer<typeof PutBookmarkRequest>;

export const HighlightColor = z.enum(['yellow', 'orange', 'pink', 'blue']);
export type HighlightColor = z.infer<typeof HighlightColor>;

/** PDF areas are fractions of the page with their origin at the top left. */
const HighlightArea = z
  .object({
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
    width: z.number().gt(0).max(1),
    height: z.number().gt(0).max(1),
  })
  .refine(
    ({ x, y, width, height }) =>
      x + width <= 1 + Number.EPSILON && y + height <= 1 + Number.EPSILON,
    {
      message: 'Keep the highlight area inside the page.',
    },
  );

// Commas inside assertions or escaped with ^ are literal.
const cfiAssertion = String.raw`\[(?:\^.|[^\]^])*\]`;
const cfiPath = String.raw`(?:/\d+(?:${cfiAssertion})?!?)+`;
const cfiEnd = String.raw`(?:${cfiPath})?(?::\d+(?:${cfiAssertion})?)?`;
const cfiRange = new RegExp(String.raw`^epubcfi\(${cfiPath},${cfiEnd},${cfiEnd}\)$`);

export const HighlightLocator = z.union([
  z.strictObject({ cfi: z.string().max(10_000).regex(cfiRange) }),
  z.strictObject({
    page: z.number().int().min(1).max(1_000_000),
    areas: z.array(HighlightArea).min(1).max(500),
  }),
]);
export type HighlightLocator = z.infer<typeof HighlightLocator>;

export const Highlight = Bookmark.omit({ name: true }).extend({
  locator: HighlightLocator,
  text: z.string().max(5000).nullable().optional(),
  before: z.string().max(100).nullable().optional(),
  after: z.string().max(100).nullable().optional(),
  color: HighlightColor.nullable().optional(),
  note: z.string().nullable().optional(),
  version: z.number().int().positive(),
  /**
   * Addition (level 38): its ebook was deleted, and it came to this one. The place is still that of the other file.
   * `unchecked`: nobody has looked for the text here yet. `not_found`: it isn't here.
   */
  moved: z.enum(['unchecked', 'not_found']).optional(),
});
export const HighlightList = z.object({ items: z.array(Highlight) });
export const PutHighlightRequest = Highlight.omit({ id: true, version: true }).extend({
  ...BookmarkPerson.shape,
  /** Use the same change ID when retrying a write. */
  changeId: z.uuid().toLowerCase(),
  /** The version last read by this device. Use null when adding a highlight. */
  baseVersion: Highlight.shape.version.nullable(),
  /** Omit to keep the note. Send null to clear it. */
  note: z.string().max(20_000).nullable().optional(),
});
/** Where the text of a highlight that moved is in its new ebook. Null: it isn't there. */
export const PlaceHighlightRequest = BookmarkPerson.extend({
  /** The ebook that was looked in */
  editionId: Highlight.shape.editionId,
  place: Highlight.pick({ locator: true, fraction: true, label: true }).nullable(),
});
export type PlaceHighlightRequest = z.infer<typeof PlaceHighlightRequest>;
export type Highlight = z.infer<typeof Highlight>;
export type HighlightList = z.infer<typeof HighlightList>;
export type PutHighlightRequest = z.infer<typeof PutHighlightRequest>;

export const SearchQuery = z.object({
  q: z.string().min(1).max(500),
  bookId: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  /** Addition: passage offset for "Show all N passages" paging */
  offset: z.coerce.number().int().min(0).optional(),
  /** Zero-based offset into passage books, in preview order then by hit count. */
  passageBooksOffset: z.coerce.number().int().min(0).optional(),
  /**
   * Addition: "true" also returns transcript passages (they carry `audioMs`). Inside one book (`bookId`), a PDF's
   * passages come only with it too: without, it is an app that asks for the EPUB that is open.
   */
  transcripts: z.enum(['true', 'false']).optional(),
  /** Addition (level 19): only one's own books, or only shared ones, as for `GET /books`. */
  whose: BooksOf.optional(),
  /** Addition (level 19): only the books on this shelf. With `whose` too, only those that are both. */
  shelf: z.string().uuid().toLowerCase().optional(),
  /** Addition (level 20): as for `GET /books`. */
  sharedBy: z.string().uuid().toLowerCase().optional(),
  ...bookFilters,
});
export const SearchBooksQuery = SearchQuery.pick({
  q: true,
  transcripts: true,
  whose: true,
  shelf: true,
  sharedBy: true,
  has: true,
  lacks: true,
  audience: true,
}).extend(BooksQuery.pick({ limit: true, offset: true }).shape);

export const SourcesResponse = z.array(Source);
export const CreateSourceRequest = z.object({
  path: z.string().min(1).max(4096),
  label: z.string().trim().max(200).optional(),
  kind: SourceKind.optional(),
  /** Addition (level 6): whose library its books go to; the asking person's when left out */
  personId: z.string().uuid().toLowerCase().optional(),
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
  /** Addition (level 22): with `merge`, as `share` when books are moved into another. (Not for access tokens either.) */
  share: z.boolean().optional(),
});

export const JobsQuery = z.object({ active: z.string().optional() });
export const JobsResponse = z.object({ items: z.array(Job) });

export const PatchSettingsRequest = z.object({
  newCardsPerDay: NewCardsPerDay.optional(),
  theme: Theme.optional(),
  /** Change it. */
  timeZone: TimeZone.optional(),
  /** The zone of the device that asks. Only counts for someone who has none yet. */
  deviceTimeZone: TimeZone.optional(),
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
  /**
   * Addition (level 26): an id for this answer, made on the device. Sent again with it, the answer counts once and
   * gets the same `review` back. 409 `other_answer` if it was used for another card or rating.
   */
  id: z.string().uuid().toLowerCase().optional(),
  /**
   * Addition (level 26): when it was given by the server's clock (`Carrel-Time`), if not just now. Answers count in
   * that order, whichever arrives first. It's never taken for later than now, nor for older than the card.
   */
  answeredAt: z.string().datetime({ offset: true }).optional(),
});

/** What became of an answer. */
export const ReviewReceipt = z.object({
  /** Also for one that came without: `POST /review/undo` takes it back by this. */
  id: z.string(),
  answeredAt: isoTime,
  /** It was taken back, and doesn't count. */
  undone: z.boolean(),
});

export const ReviewResponse = z.object({
  next: ReviewItem.nullable(),
  remaining: z.number(),
  /** Addition (level 26) */
  review: ReviewReceipt.optional(),
});

/** All of someone's flashcards, for a copy on a device. With it and the time, it can say which card is next. */
export const StudyCards = z.object({
  /** Whose midnight starts the next day */
  zone: z.string(),
  /** When the day of this answer started */
  dayStart: isoTime,
  newCardsPerDay: z.number(),
  /** The answers since then that count, in their order. `first`: the card was new */
  today: z.array(z.object({ cardId: z.string(), rating: Rating, at: isoTime, first: z.boolean() })),
  decks: z.array(z.object({ id, bookId: z.string(), bookTitle: z.string() })),
  /** In the order they were made. `memory`: what the scheduler needs besides the card's own state and dates */
  cards: z.array(
    Card.extend({
      memory: z.object({
        stability: z.number(),
        difficulty: z.number(),
        scheduledDays: z.number(),
        learningSteps: z.number(),
        reps: z.number(),
        lapses: z.number(),
      }),
    }),
  ),
});

/** Which answer to take back, and of which card. */
export const UndoRequest = z.object({
  reviewId: z.string().uuid().toLowerCase(),
  cardId: z.string().uuid().toLowerCase(),
});

export const UndoResponse = z.object({ card: Card });

// ---------------------------------------------------------------------------
// Read-along
// ---------------------------------------------------------------------------

export const SyncGranularity = z.enum(['phrase', 'paragraph']);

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

/**
 * Level 8: a file sent in pieces, so that no request takes long and a lost connection costs little. Start (POST
 * /uploads/start), send each piece where the server is (PUT /uploads/:upload?at=…), and finish (POST
 * /uploads/:upload/finish), which gives the same `Upload` as sending it whole. After any failure, ask how far it got
 * (GET /uploads/:upload) and go on from there.
 */
export const StartUploadRequest = z.object({
  name: UploadQuery.shape.name,
  /** Of the whole file */
  sizeBytes: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  /**
   * The sender's own mark for exactly this file, such as a hash of parts of it and when it was changed. The same person
   * starting it again with the same mark, name and size goes on with what they sent before.
   */
  key: z.string().min(1).max(200).optional(),
});
export const UploadProgress = z.object({
  id,
  name: z.string(),
  sizeBytes: z.number(),
  /** The next piece starts here */
  receivedBytes: z.number(),
  finished: z.boolean(),
});
export const UploadPieceQuery = z.object({ at: z.coerce.number().int().min(0) });

const uploadRef = z.object({
  /** An upload id from POST /uploads, or of a file sent in pieces */
  upload: z.string().toLowerCase(),
  /** Track or chapter title; defaults to the file's own */
  title: z.string().trim().min(1).max(500).optional(),
  /** Chapter audio: where this file came from, when it differs from the edition */
  provenance: Provenance.optional(),
});

/** Level 6: uploaded files that are a book: one ebook file, or the files of one audiobook in order. */
export const NewBookRequest = z.object({ files: z.array(z.string()).min(1).max(2000) });
/** One of the two: many or large files are added by a job. */
export const NewBookResponse = z.object({
  /** `joined`: it belonged to a book already in the library, and is another edition of that now */
  book: z
    .object({
      id,
      title: z.string(),
      joined: z.boolean(),
      /** It joined a book you share, and only you see it until you show it (level 22) */
      onlyYou: z.boolean().optional(),
    })
    .optional(),
  job: Job.optional(),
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
  /**
   * Addition (level 22): on a book you share, let everyone see it. Without it a new file there is hidden from others.
   * Not taken from a request with an access token: showing it asks first.
   */
  share: z.boolean().optional(),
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
  /** Addition (level 24), when it's someone else's: who shared it */
  by: Sharer.optional(),
  /** Addition (level 24), for the book's owner about someone else's: they hide it from everyone else */
  hidden: z.boolean().optional(),
});

export const DerivedListQuery = z.object({ kind: z.string().optional() });
export const DerivedListResponse = z.object({
  items: z.array(DerivedItem),
  /** Addition (level 24): what others shared on this book */
  shared: z.array(SharedDerivedItem).optional(),
});
export const DerivedItemQuery = z.object({ version: z.coerce.number().int().min(1).optional() });

export const NewDerivedVersionRequest = z.object({
  provenance: Provenance,
  /** markdown | text | json | vtt | epub | … */
  format: derivedFormat,
  /** Inline content (up to 2 MB); or `upload` for a file */
  body: z.string().max(2_000_000).optional(),
  upload: z.string().toLowerCase().optional(),
  title: z.string().trim().min(1).max(500).optional(),
  reaches: z.number().min(0).max(1).nullable().optional(),
});

export const CreateDerivedRequest = NewDerivedVersionRequest.extend({
  kind: derivedKind,
  title: z.string().trim().min(1).max(500),
  scope: DerivedScope.optional(),
  sources: z.array(z.string().toLowerCase()).max(20).optional(),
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
  /** EPUBs: every paragraph in reading order. */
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

/**
 * read = look at the library; write = Full access: what the person can do in the app, but for giving others access
 * (connect.ts has the words for both).
 */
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
      /** e.g. "Claude". With `unknown`: what the app calls itself, or its host when that would mislead */
      name: z.string(),
      /** Where the app's details come from, e.g. "claude.ai". For an app that registered itself, `returnHost` */
      host: z.string(),
      /** Where the browser goes after approving, e.g. "claude.ai" */
      returnHost: z.string(),
      /** The answer goes to a program on the user's own computer */
      local: z.boolean(),
      /** Addition (level 40): Carrel can't confirm who made this app */
      unknown: z.boolean().optional(),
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

// Carrel's own agent, and chats with it. The chats have the paths and names of LangGraph's own API, as far as
// `useStream` (@langchain/react) needs them.

/** `available`: this server has the settings for it. `on`: this person turned it on, with `scope` (level 42). */
export const OwnAgent = z.object({
  available: z.boolean(),
  on: z.boolean(),
  scope: TokenScope.optional(),
});
/** `scope`: `read` if left out */
export const SetOwnAgentRequest = z.object({ on: z.boolean(), scope: TokenScope.optional() });

export const Chat = z.object({
  id,
  /** How the first message starts */
  title: z.string(),
  updatedAt: isoTime,
  /** An answer is being written */
  busy: z.boolean(),
});
export const ChatsResponse = z.object({ items: z.array(Chat) });

export const ChatMessage = z.looseObject({
  id: z.string().optional(),
  type: z.string(),
  content: z.union([z.string(), z.array(z.looseObject({ type: z.string() }))]),
});
export const ChatState = z.object({
  values: z.object({ messages: z.array(ChatMessage) }),
  next: z.array(z.string()),
  /** With the questions that wait for an answer */
  tasks: z.array(
    z.looseObject({
      interrupts: z.array(z.object({ id: z.string().optional(), value: z.unknown() })),
    }),
  ),
  checkpoint: z.looseObject({}),
  created_at: z.string().nullable(),
});
/** An answer that is being written, or waits for its turn */
export const ChatRun = z.object({
  run_id: z.string(),
  status: z.string(),
  created_at: z.string(),
  kwargs: z.looseObject({ input: z.object({ messages: z.array(ChatMessage) }) }),
});

const few = (r: object) => Object.keys(r).length <= 20;
/** One message, or answers to the questions of a chat. Everything else that comes along is ignored. */
export const SendToChatRequest = z
  .object({
    input: z
      .object({
        messages: z
          .array(
            z.object({
              id: z.string().uuid().optional(),
              content: z.string().trim().min(1).max(20_000),
            }),
          )
          .length(1),
      })
      .nullish(),
    command: z
      .object({
        /** By the id of the question's stop, and then by the question's own key */
        resume: z
          .record(
            z.string().max(100),
            z.object({
              responses: z
                .record(z.string().max(100), z.object({ action: z.enum(['accept', 'decline']) }))
                .refine(few),
            }),
          )
          .refine(few),
      })
      .nullish(),
  })
  .refine((r) => !r.input !== !r.command, 'Send one message, or answers.');
/** `text`: what the person could read of the answer when they stopped it. It stays in the chat. */
export const StopChatRequest = z.object({ text: z.string().max(100_000).optional() });

// SSE events on GET /events
export const LibraryEvent = z.object({
  /**
   * `helped` (level 6): GET /me says something new, `helpedAt`.
   * `book_shared`, `book_unshared` (level 7): without a `bookId` it's about several books. What someone had on one
   * that isn't shared any more may be in a book of their own now.
   */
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
export type SyncGranularity = z.infer<typeof SyncGranularity>;
export type AlignmentSpan = z.infer<typeof AlignmentSpan>;
export type AlignmentResponse = z.infer<typeof AlignmentResponse>;
export type Edition = z.infer<typeof Edition>;
export type BookProgressSummary = z.infer<typeof BookProgressSummary>;
export type BookSummary = z.infer<typeof BookSummary>;
export type Sharer = z.infer<typeof Sharer>;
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
export type LoginRequest = z.infer<typeof LoginRequest>;
export type AuthResponse = z.infer<typeof AuthResponse>;
export type MeResponse = z.infer<typeof MeResponse>;
export type SessionKind = z.infer<typeof SessionKind>;
export type Device = z.infer<typeof Device>;
export type DevicesResponse = z.infer<typeof DevicesResponse>;
export type ChangePasswordRequest = z.infer<typeof ChangePasswordRequest>;
export type CodeSignInRequest = z.infer<typeof CodeSignInRequest>;
export type SignOutOthersRequest = z.infer<typeof SignOutOthersRequest>;
export type EmailCodeResponse = z.infer<typeof EmailCodeResponse>;
export type EmailSignInRequest = z.infer<typeof EmailSignInRequest>;
export type EmailCodeSignInRequest = z.infer<typeof EmailCodeSignInRequest>;
export type ConfirmEmailRequest = z.infer<typeof ConfirmEmailRequest>;
export type ConfirmEmailCodeRequest = z.infer<typeof ConfirmEmailCodeRequest>;
export type SignInSettings = z.infer<typeof SignInSettings>;
export type PasswordsRequest = z.infer<typeof PasswordsRequest>;
export type OneTimeCode = z.infer<typeof OneTimeCode>;
export type PersonOnServer = z.infer<typeof PersonOnServer>;
export type Invitation = z.infer<typeof Invitation>;
export type PeopleResponse = z.infer<typeof PeopleResponse>;
export type InviteRequest = z.infer<typeof InviteRequest>;
export type InviteResponse = z.infer<typeof InviteResponse>;
export type InvitationDetails = z.infer<typeof InvitationDetails>;
export type InvitationEmailRequest = z.infer<typeof InvitationEmailRequest>;
export type AcceptInvitationRequest = z.infer<typeof AcceptInvitationRequest>;
export type MediaLink = z.infer<typeof MediaLink>;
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
export type BooksOf = z.infer<typeof BooksOf>;
export type BookFormat = z.infer<typeof BookFormat>;
export type BookAudience = z.infer<typeof BookAudience>;
export type ViewFilters = z.infer<typeof ViewFilters>;
export type BookSeries = z.infer<typeof BookSeries>;
export type Series = z.infer<typeof Series>;
export type SeriesResponse = z.infer<typeof SeriesResponse>;
export type SavedView = z.infer<typeof SavedView>;
export type ViewsResponse = z.infer<typeof ViewsResponse>;
export type SaveViewRequest = z.infer<typeof SaveViewRequest>;
export type BooksQuery = z.input<typeof BooksQuery>;
export type BooksResponse = z.infer<typeof BooksResponse>;
export type BookLettersQuery = z.input<typeof BookLettersQuery>;
export type BookLettersResponse = z.infer<typeof BookLettersResponse>;
export type PatchBookRequest = z.infer<typeof PatchBookRequest>;
export type CoverSize = z.infer<typeof CoverSize>;
export type AuthorsResponse = z.infer<typeof AuthorsResponse>;
export type Shelf = z.infer<typeof Shelf>;
export type ShelvesResponse = z.infer<typeof ShelvesResponse>;
export type CatalogBook = z.infer<typeof CatalogBook>;
export type CatalogShelf = z.infer<typeof CatalogShelf>;
export type LibraryCatalog = z.infer<typeof LibraryCatalog>;
export type LibraryPlace = z.infer<typeof LibraryPlace>;
export type LibraryPlacesResponse = z.infer<typeof LibraryPlacesResponse>;
export type CreateShelfRequest = z.infer<typeof CreateShelfRequest>;
export type PatchShelfRequest = z.infer<typeof PatchShelfRequest>;
export type MoveIntoBookRequest = z.input<typeof MoveIntoBookRequest>;
export type ShareBooksRequest = z.infer<typeof ShareBooksRequest>;
export type ShareBooksResponse = z.infer<typeof ShareBooksResponse>;
export type ShareEditionRequest = z.infer<typeof ShareEditionRequest>;
export type HideEditionRequest = z.infer<typeof HideEditionRequest>;
export type ShelfBookRequest = z.infer<typeof ShelfBookRequest>;
export type AddToShelfRequest = z.infer<typeof AddToShelfRequest>;
export type TocResponse = z.infer<typeof TocResponse>;
export type AudioResponse = z.infer<typeof AudioResponse>;
export type AudioLinks = z.infer<typeof AudioLinks>;
export type PutProgressRequest = z.infer<typeof PutProgressRequest>;
export type SearchQuery = z.input<typeof SearchQuery>;
export type SearchBooksQuery = z.input<typeof SearchBooksQuery>;
export type SourcesResponse = z.infer<typeof SourcesResponse>;
export type CreateSourceRequest = z.infer<typeof CreateSourceRequest>;
export type BrowseResponse = z.infer<typeof BrowseResponse>;
export type NewReportRequest = z.infer<typeof NewReportRequest>;
export type ProblemReport = z.infer<typeof ProblemReport>;
export type ProblemReportsResponse = z.infer<typeof ProblemReportsResponse>;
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
export type ReviewReceipt = z.infer<typeof ReviewReceipt>;
export type ReviewResponse = z.infer<typeof ReviewResponse>;
export type StudyCards = z.infer<typeof StudyCards>;
export type UndoRequest = z.infer<typeof UndoRequest>;
export type UndoResponse = z.infer<typeof UndoResponse>;
export type LibraryEvent = z.infer<typeof LibraryEvent>;
export type ProvenanceMadeBy = z.infer<typeof ProvenanceMadeBy>;
export type Provenance = z.infer<typeof Provenance>;
export type AudioSegment = z.infer<typeof AudioSegment>;
export type Upload = z.infer<typeof Upload>;
export type StartUploadRequest = z.infer<typeof StartUploadRequest>;
export type UploadProgress = z.infer<typeof UploadProgress>;
export type NewBookRequest = z.infer<typeof NewBookRequest>;
export type NewBookResponse = z.infer<typeof NewBookResponse>;
export type CreateEditionRequest = z.infer<typeof CreateEditionRequest>;
export type AddSegmentsRequest = z.infer<typeof AddSegmentsRequest>;
export type PatchEditionRequest = z.infer<typeof PatchEditionRequest>;
export type EditionExtent = z.infer<typeof EditionExtent>;
export type DerivedScope = z.infer<typeof DerivedScope>;
export type DerivedVersionInfo = z.infer<typeof DerivedVersionInfo>;
export type DerivedItem = z.infer<typeof DerivedItem>;
export type DerivedItemDetail = z.infer<typeof DerivedItemDetail>;
export type SharedDerivedItem = z.infer<typeof SharedDerivedItem>;
export type DerivedListResponse = z.infer<typeof DerivedListResponse>;
export type NewDerivedVersionRequest = z.infer<typeof NewDerivedVersionRequest>;
export type CreateDerivedRequest = z.infer<typeof CreateDerivedRequest>;
export type PatchDerivedRequest = z.infer<typeof PatchDerivedRequest>;
export type PutAlignmentRequest = z.infer<typeof PutAlignmentRequest>;
export type TranscriptSegment = z.infer<typeof TranscriptSegment>;
export type PutTranscriptRequest = z.infer<typeof PutTranscriptRequest>;
export type TranscriptResponse = z.infer<typeof TranscriptResponse>;
export type EditionWorkFile = z.infer<typeof EditionWorkFile>;

export type TokenScope = z.infer<typeof TokenScope>;
export type AccessToken = z.infer<typeof AccessToken>;
export type AccessTokensResponse = z.infer<typeof AccessTokensResponse>;
export type CreateAccessTokenRequest = z.infer<typeof CreateAccessTokenRequest>;
export type CreateAccessTokenResponse = z.infer<typeof CreateAccessTokenResponse>;
export type TokenActivityItem = z.infer<typeof TokenActivityItem>;
export type TokenActivityResponse = z.infer<typeof TokenActivityResponse>;
export type SkillInfo = z.infer<typeof SkillInfo>;
export type ConnectionsResponse = z.infer<typeof ConnectionsResponse>;
export type OwnAgent = z.infer<typeof OwnAgent>;
export type SetOwnAgentRequest = z.infer<typeof SetOwnAgentRequest>;
export type Chat = z.infer<typeof Chat>;
export type ChatsResponse = z.infer<typeof ChatsResponse>;
export type ChatMessage = z.infer<typeof ChatMessage>;
export type ChatState = z.infer<typeof ChatState>;
export type ChatRun = z.infer<typeof ChatRun>;
export type SendToChatRequest = z.infer<typeof SendToChatRequest>;
export type StopChatRequest = z.infer<typeof StopChatRequest>;
export type OAuthRequestResponse = z.infer<typeof OAuthRequestResponse>;
export type OAuthDecisionRequest = z.infer<typeof OAuthDecisionRequest>;
export type OAuthDecisionResponse = z.infer<typeof OAuthDecisionResponse>;
