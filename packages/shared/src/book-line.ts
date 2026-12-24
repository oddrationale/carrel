/** What a list for organizing says of a book: what it has, and who sees it. */
import { pct } from './format.js';
import { FORMAT_NAMES, FORMAT_ORDER } from './library-filters.js';
import type { BookFormat, BookSummary } from './schemas.js';
import { onlyYouLine } from './sharing.js';

/** Who sees a book, in the fewest words. */
export const audienceWord = (book: Pick<BookSummary, 'shared' | 'sharedBy'>) =>
  book.sharedBy ? `From ${book.sharedBy.name}` : book.shared ? 'Everyone' : 'Only you';

/** Which volume of its series it is. */
export function volumeLabel(book: { series?: { index?: number } }): string | undefined {
  const index = book.series?.index;
  // (Halves and tenths are used for what comes between two volumes.)
  return index === undefined ? undefined : `Book ${Math.round(index * 100) / 100}`;
}

/** What says something in this library. */
export interface BookLineOf {
  /** What some book here has */
  formats: readonly BookFormat[] | undefined;
  /** Whether others are here, or something is shared */
  audience: boolean;
}

/** "Ebook", "Audiobook", "Everyone": the short line under a title on a phone. */
export const bookFacts = (book: BookSummary, { formats, audience }: BookLineOf): string[] => [
  ...FORMAT_ORDER.filter((f) => formats?.includes(f) && book.formats?.includes(f)).map(
    (f) => FORMAT_NAMES[f],
  ),
  ...(audience ? [audienceWord(book)] : []),
];

/** The same in one piece, with how far they are (`fraction`) and the files of a shared book that others don't see. */
export const bookFactsLine = (book: BookSummary, of: BookLineOf, fraction?: number): string =>
  [
    ...bookFacts(book, of),
    ...(fraction === undefined ? [] : [`${pct(fraction)}%`]),
    ...(book.onlyYou ? [onlyYouLine(book.onlyYou)] : []),
  ].join(' · ');
