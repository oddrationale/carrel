import { sharedLine, volumeLabel, type BookSummary } from '@carrel/client';

import { authorLine } from './format';

export interface RowSays {
  /** In place of the author and everything else. */
  caption?: string;
  /** What the book has and who sees it, in one short line. */
  facts?: string;
  /** Its series is what was found: says which one it is. */
  series?: boolean;
  /** They are one series: says which volume it is. */
  volume?: boolean;
}

const together = (...parts: (string | false | undefined)[]) => parts.filter(Boolean).join(' · ');

/** The lines under the title of a book in a list. Only the facts already say who shares it. */
export function rowLines(book: BookSummary, { caption, facts, series, volume }: RowSays): string[] {
  if (caption !== undefined) return [caption];
  return [
    together(volume && volumeLabel(book), authorLine(book.authors), !facts && sharedLine(book)),
    together(series && book.series?.name, series && volumeLabel(book)),
    facts ?? '',
  ].filter(Boolean);
}
