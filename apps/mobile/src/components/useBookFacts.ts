import { bookFactsLine, type BookSummary } from '@carrel/client';
import { useCallback } from 'react';

import { useHome } from '@/api/library';

import { useLibraries } from './LibrariesSheet';

/** The short line of a book in the list for organizing: "Ebook · Audiobook · Everyone". */
export function useBookFacts(): (book: BookSummary) => string | undefined {
  const formats = useHome().data?.formats;
  const { two: audience } = useLibraries();
  return useCallback(
    // (Older servers don't say what a book has. Then the list is as it was.)
    (book) => (book.formats ? bookFactsLine(book, { formats, audience }) || undefined : undefined),
    [formats, audience],
  );
}
