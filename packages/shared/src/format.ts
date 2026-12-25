import type { Edition } from './schemas.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export const plural = (n: number, one: string, many = `${one}s`): string =>
  `${n} ${n === 1 ? one : many}`;

/** "1:52", "10:23", "1:02:10" */
export function clock(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const two = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${two(m)}:${two(sec % 60)}` : `${m}:${two(sec % 60)}`;
}

const date = (options: Intl.DateTimeFormatOptions) => (iso: string) =>
  new Date(iso).toLocaleDateString('en-US', options);
/** "January 22" */
export const day = date({ month: 'long', day: 'numeric' });
/** "Dec 28" */
const shortDay = date({ month: 'short', day: 'numeric' });
/** "Dec 28, 2026" */
export const dayAndYear = date({ month: 'short', day: 'numeric', year: 'numeric' });

/** "just now", "5 minutes ago", "yesterday", "Dec 3, 2026" */
export function ago(iso: string, now = Date.now()): string {
  const ms = now - Date.parse(iso);
  if (ms < MIN) return 'just now';
  if (ms >= 30 * DAY) return dayAndYear(iso);
  const label = formatDurationLabel(ms);
  return label === '1 day' ? 'yesterday' : `${label} ago`;
}

/** When a card comes back: "Now", "In 10 minutes", "Tomorrow", "In 3 days", "Dec 28". */
export function dueLabel(iso: string, now = Date.now()): string {
  const ms = Date.parse(iso) - now;
  if (ms <= 0) return 'Now';
  const midnight = (t: number) => new Date(t).setHours(0, 0, 0, 0);
  // (Rounded: a day can have 23 or 25 hours.)
  const days = Math.round((midnight(now + ms) - midnight(now)) / DAY);
  if (ms < HOUR || days === 0) return `In ${formatDurationLabel(ms)}`;
  if (days === 1) return 'Tomorrow';
  return days < 7 ? `In ${days} days` : shortDay(iso);
}

/** The same in a line about a deck: "due now", "next due tomorrow", "next due Dec 28". */
export function nextDueCaption(iso: string | undefined, now = Date.now()): string {
  if (!iso) return '';
  const label = dueLabel(iso, now);
  return label === 'Now'
    ? 'due now'
    : `next due ${label.replace(/^(In|Tomorrow)/, (w) => w.toLowerCase())}`;
}

/** "Jane Austen, Charlotte Brontë". Empty when nobody is known. */
export const authorLine = (authors: { name: string }[]): string =>
  authors.map((a) => a.name).join(', ');

/** How far someone is, in whole percent. Whoever has begun is never at 0. */
export function pct(fraction: number | undefined): number {
  const f = Math.max(0, Math.min(1, fraction ?? 0));
  const p = Math.round(f * 100);
  return f > 0 && p === 0 ? 1 : p;
}

/**
 * Compact interval label for grade buttons: "10 min", "5 h", "1 day", "3 days", "2 mo", "1.5 yr".
 */
export function formatInterval(ms: number): string {
  const v = Math.max(0, ms);
  if (v < HOUR) return `${Math.max(1, Math.round(v / MIN))} min`;
  if (v < DAY) return `${Math.round(v / HOUR)} h`;
  const days = Math.round(v / DAY);
  if (days < 30) return days === 1 ? '1 day' : `${days} days`;
  if (days < 365) return `${Math.round(days / 30)} mo`;
  const years = Math.round((days / 365) * 10) / 10;
  return `${years} yr`;
}

/**
 * Longer label for captions: "10 minutes", "2 hours", "3 days".
 */
export function formatDurationLabel(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / MIN));
  if (minutes < 60) return plural(minutes, 'minute');
  const hours = Math.round(ms / HOUR);
  return hours < 24 ? plural(hours, 'hour') : plural(Math.round(ms / DAY), 'day');
}

/**
 * Whether study stats have a "remembered" figure to show. It needs reviews of cards that were
 * already in the review state; until then clients show "–".
 */
export function hasRetention(stats: { retentionSamples?: number }): boolean {
  return !!stats.retentionSamples;
}

interface ProvenanceLike {
  madeBy: 'import' | 'owner' | 'librarian';
  service?: string;
  model?: string;
  voiceName?: string;
  agent?: string;
}

/** AI-made notes and summaries: the provenance names a model or the agent that wrote them, or says an agent did. */
export function isAiMade(p: ProvenanceLike | undefined | null): boolean {
  return !!(p?.model || p?.agent || p?.madeBy === 'librarian');
}

/** What is said of how someone else's shared item was made: the model, and neither who added it nor which agent. */
export const othersProvenanceLine = (p: ProvenanceLike | undefined | null): string =>
  p?.model ? `Made with ${p.model}` : '';

/**
 * "Imported", "Added by you", "Made by Claude Code with claude-sonnet-5-5". Empty when unknown. When someone else than
 * the reader of this added it (`byReader` false), it doesn't say who.
 */
export function provenanceLine(p: ProvenanceLike | undefined | null, byReader = true): string {
  if (!p) return '';
  if (p.madeBy === 'owner' && !byReader)
    return p.model ? `Made with ${p.model}` : p.service ? `From ${p.service}` : '';
  const who =
    p.madeBy === 'import'
      ? 'Imported'
      : p.madeBy === 'owner'
        ? 'Added by you'
        : `Made by ${p.agent || 'Carrel'}`;
  if (p.model) return `${who} with ${p.model}`;
  if (p.service) return `${who} from ${p.service}`;
  return who;
}

interface EditionLike {
  kind: 'ebook' | 'audiobook';
  format: string;
  title: string;
  narrators: string[];
  narration?: { voiceName: string };
  provenance?: ProvenanceLike;
  segments?: { provenance?: ProvenanceLike }[];
  extent?: 'full' | 'excerpt' | 'adaptation' | 'companion';
}

const EXTENT_LABELS = {
  full: '',
  excerpt: 'Excerpt',
  adaptation: 'Adaptation',
  companion: 'Companion',
};

/** "Excerpt", "Adaptation" or "Companion" for an edition that isn't the full book, else ''. */
export const extentLabel = (e: Pick<EditionLike, 'extent'>): string =>
  (e.extent && EXTENT_LABELS[e.extent]) || '';

/**
 * A book's editions, split into the book itself and what goes with it. The book is every edition of
 * the full text; companions are the rest (a workbook, a condensed version, one chapter's audio, a
 * podcast about it). A book with nothing in full has no companions: what it has is the book.
 */
export function splitEditions<T extends Pick<EditionLike, 'extent'>>(
  editions: T[],
): { book: T[]; companions: T[] } {
  const full = editions.filter((e) => !extentLabel(e));
  return full.length
    ? { book: full, companions: editions.filter((e) => extentLabel(e)) }
    : { book: editions, companions: [] };
}

const FORMAT_NAMES: Record<string, string> = {
  epub: 'EPUB',
  pdf: 'PDF',
  m4b: 'M4B',
  mp3: 'MP3',
  m4a: 'M4A',
  kfx: 'KFX',
  other: 'File',
};

/**
 * A short name that tells editions of one book apart: "AI narration · Sarah", "Read by Jim Dale",
 * "EPUB". Audiobooks made from chapter audio in several voices list them: "AI narration · Sarah, George".
 */
export function editionName(e: EditionLike): string {
  // An excerpt or adaptation has a title of its own; "EPUB" would look like the book itself.
  if (extentLabel(e) && e.title) return e.title;
  if (e.kind === 'audiobook') {
    const voices = new Set<string>();
    // An agent can also add a recording it didn't make, so only a model means AI narration.
    let ai = !!e.provenance?.model || !!e.narration;
    const own = e.narration?.voiceName ?? e.provenance?.voiceName;
    if (own) voices.add(own);
    for (const s of e.segments ?? []) {
      if (s.provenance?.voiceName) voices.add(s.provenance.voiceName);
      if (s.provenance?.model) ai = true;
    }
    if (ai) return voices.size ? `AI narration · ${[...voices].join(', ')}` : 'AI narration';
    if (e.narrators.length) return `Read by ${e.narrators.slice(0, 2).join(', ')}`;
    return 'Audiobook';
  }
  return FORMAT_NAMES[e.format] ?? e.format.toUpperCase();
}

/** Each of these files in one line. Those that would read the same also give the name of their file. */
export function fileLines(editions: Edition[]): string[] {
  const lines = editions.map((e) =>
    [...new Set([e.kind === 'audiobook' && 'Audiobook', editionName(e), fileSize(e.sizeBytes)])]
      .filter(Boolean)
      .join(' · '),
  );
  return lines.map((line, i) => {
    const name = lines.indexOf(line) !== lines.lastIndexOf(line) && editions[i]!.files[0]?.name;
    return name ? `${line} · ${name}` : line;
  });
}

const KIND_LABELS: Record<string, string> = {
  summary: 'Summary',
  chapter_notes: 'Chapter notes',
  study_guide: 'Study guide',
  transcript: 'Transcript',
  read_along: 'Read-along',
};

/** "Summary", "Chapter notes"; unknown kinds become "Character list" from "character_list". */
export function derivedKindLabel(kind: string): string {
  const known = KIND_LABELS[kind];
  if (known) return known;
  const words = kind.replace(/_/g, ' ').trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : 'Notes';
}

/** Derived content the book page lists as reading (summaries, notes); sync data shows elsewhere. */
export function isReadableDerived(item: { kind: string; format: string }): boolean {
  return (
    item.kind !== 'read_along' &&
    item.kind !== 'transcript' &&
    /^(markdown|text|md)$/.test(item.format)
  );
}

/** As people type it: without accents and apostrophes, and with "Moby-Dick" and "Austen, Jane" as two words. */
export const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[’']/g, '')
    .replace(/[-‐-―.,:;\s]+/g, ' ')
    .toLowerCase()
    .trim();

/** The words typed, to look for in what `fold` made of a text. */
export const wordsOf = (typed: string) => fold(typed).split(' ').filter(Boolean);

/** Whether every word typed is in the book's title or authors (for picking a book from a list). */
export function matchesBook(
  book: { title: string; authors: { name: string }[] },
  typed: string,
): boolean {
  const text = fold([book.title, ...book.authors.map((a) => a.name)].join(' '));
  return wordsOf(typed).every((w) => text.includes(w));
}

/**
 * Opening the book at a search hit or a linked passage is a visit: the reading place stays where it
 * was until the reader has read on from there for a few pages (a hundredth of the book).
 */
export const readOnFrom = (visited: number, now: number) => Math.abs(now - visited) >= 0.01;

/** Whether someone may change or remove a book: only their own. */
export const canChangeBook = (book: { sharedBy?: unknown }): boolean => !book.sharedBy;

/**
 * Whether someone may change or remove one of a book's editions: what came with their own book, and what they added
 * to someone else's. (Which edition opens is everyone's own choice.)
 */
export const canChangeEdition = (
  book: { sharedBy?: unknown },
  edition: { addedBy?: unknown; yours?: boolean | undefined },
): boolean => !!edition.yours || (!edition.addedBy && canChangeBook(book));

/** Where an edition is from. Who added it to a shared book is said apart (`editionSharedLine`). */
export const editionProvenance = (
  book: { shared?: unknown; sharedBy?: unknown },
  edition: {
    addedBy?: unknown;
    yours?: boolean | undefined;
    provenance?: ProvenanceLike | undefined;
  },
): string => provenanceLine(edition.provenance, !edition.yours && canChangeEdition(book, edition));

/** "9 min", "1 h 12 min" */
export function hoursMinutes(ms: number): string {
  const min = Math.max(1, Math.round(ms / MIN));
  const h = Math.floor(min / 60);
  return [h && `${h} h`, min % 60 && `${min % 60} min`].filter(Boolean).join(' ');
}

/** "6 KB", "2.4 MB", "412 MB", "1.4 GB" */
export function fileSize(bytes: number): string {
  const units = ['KB', 'MB', 'GB', 'TB'];
  let n = bytes && Math.max(1, bytes / 1024);
  while (Math.round(n) >= 1024 && units.length > 1) {
    n /= 1024;
    units.shift();
  }
  return `${n < 10 && units[0] !== 'KB' ? Math.round(n * 10) / 10 : Math.round(n)} ${units[0]}`;
}

/** What else goes with someone's account, said before removing them. (`PersonOnServer.onlyTheirs`) */
export const onlyTheirsLine = (
  name: string,
  only: { files: number; sizeBytes: number },
): string => {
  const size = fileSize(only.sizeBytes);
  return only.files === 1
    ? `${name}’s 1 private file (${size}) in shared books is deleted too.`
    : `${name}’s ${only.files} private files (${size}) in shared books are deleted too.`;
};

/** The line both apps end their settings with. The version is shown as it is, "0.16.0" in full. */
export function aboutLine(version: string | undefined): string {
  return `${version ? `Carrel ${version}` : 'Carrel'} · open source, MIT licence`;
}
