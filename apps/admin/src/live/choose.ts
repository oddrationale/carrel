/** Which books a check opens: one of each kind, preferably none that the owner is in the middle of. */
import type { BookDetail, Edition, ReadAlong } from '@carrel/client';
import { isFixedLayout } from './epub.js';

export interface Choice {
  book: BookDetail;
  edition: Edition;
}
export interface Pair {
  book: BookDetail;
  pair: ReadAlong;
}

const RECENT_MS = 3 * 24 * 3600_000;
const MB = 1024 * 1024;

/** Opened in the last few days, on any device: left alone when there is another. */
export function isRecent(book: BookDetail, now = Date.now()): boolean {
  return book.editions.some(
    (e) => e.progress && now - Date.parse(e.progress.updatedAt) < RECENT_MS,
  );
}

const whole = (e: Edition) => !e.extent || e.extent === 'full';
/** Books left alone go last; otherwise the order stays. */
const calmFirst = <T extends { book: BookDetail }>(all: T[], now?: number): T[] => {
  const rank = new Map(all.map((c) => [c, isRecent(c.book, now) ? 1 : 0]));
  return [...all].sort((a, b) => rank.get(a)! - rank.get(b)!);
};
const editions = (books: BookDetail[], kind: Edition['kind']): Choice[] =>
  books.flatMap((book) =>
    book.editions
      .filter((e) => e.kind === kind && e.files.length > 0)
      .map((edition) => ({ book, edition })),
  );

export function epubs(books: BookDetail[], now?: number): Choice[] {
  const all = editions(books, 'ebook').filter((c) => c.edition.format === 'epub');
  return calmFirst(all, now);
}

/**
 * A few PDFs, as the first may be locked or a single page. Those that are quick to fetch come first; one the
 * owner is reading only when there aren't enough others.
 */
export function pickPdfs(books: BookDetail[], now?: number): Choice[] {
  const all = editions(books, 'ebook').filter((c) => c.edition.format === 'pdf');
  const quick = (c: Choice) => whole(c.edition) && c.edition.files[0]!.sizeBytes < 50 * MB;
  return calmFirst([...all.filter(quick), ...all.filter((c) => !quick(c))], now).slice(0, 4);
}

export function pickAudiobook(books: BookDetail[], now?: number): Choice | undefined {
  const all = editions(books, 'audiobook').filter((c) => (c.edition.durationMs ?? 0) > 60_000);
  return calmFirst([...all.filter((c) => whole(c.edition)), ...all], now)[0];
}

/** AI narrations before other audiobooks, the ones with the most text synced first. */
export function pickReadAlong(books: BookDetail[], now?: number): Pair | undefined {
  const all = books.flatMap((book) => {
    const pairs = book.readAlongs ?? (book.readAlong ? [book.readAlong] : []);
    return pairs.map((pair) => ({ book, pair }));
  });
  const narrated = ({ book, pair }: Pair) => {
    const e = book.editions.find((x) => x.id === pair.audioEditionId);
    return e?.narration || e?.provenance?.model ? 1 : 0;
  };
  all.sort((a, b) => narrated(b) - narrated(a) || b.pair.coverage - a.pair.coverage);
  return calmFirst(all, now)[0];
}

export interface Layouts {
  ordinary?: Choice;
  fixed?: Choice;
  /** How many EPUBs were looked into, of how many, and how many couldn't be read. */
  looked: number;
  total: number;
  unreadable: number;
}

/**
 * Looks into EPUBs until it has an ordinary one and one with a fixed layout, or time is up. The ordinary
 * one is the first in the order given, so a book the owner is reading only when there is no other. For
 * the fixed one big files go first, as those are mostly pictures; again the owner's current ones last.
 */
export async function findLayouts(
  choices: Choice[],
  read: (fileUrl: string, start: number, end: number) => Promise<Buffer>,
  { timeMs = 25_000, atOnce = 6 } = {},
): Promise<Layouts> {
  const until = Date.now() + timeMs;
  const found: Layouts = { looked: 0, total: choices.length, unreadable: 0 };
  const file = (c: Choice) => c.edition.files[0]!;
  const look = async (c: Choice): Promise<boolean | null> => {
    found.looked++;
    try {
      return await isFixedLayout((start, end) => read(file(c).url, start, end), file(c).sizeBytes);
    } catch {
      found.unreadable++;
      return null;
    }
  };

  const small = choices.filter((c) => file(c).sizeBytes < 10 * MB && whole(c.edition));
  const first = (small.length ? small : choices).slice(0, atOnce);
  const layouts = await Promise.all(first.map(look));
  found.ordinary = first[layouts.indexOf(false)];
  found.fixed = first[layouts.indexOf(true)];

  const rest = choices.filter((c) => !first.includes(c));
  const queue = calmFirst(rest.sort((a, b) => file(b).sizeBytes - file(a).sizeBytes));
  await Promise.all(
    Array.from({ length: atOnce }, async () => {
      while (Date.now() < until && !(found.ordinary && found.fixed)) {
        const c = queue.shift();
        if (!c) return;
        const fixed = await look(c);
        if (fixed !== null) found[fixed ? 'fixed' : 'ordinary'] ??= c;
      }
    }),
  );
  return found;
}
