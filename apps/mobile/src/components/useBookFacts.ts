import { bookFactsLine, type BookSummary } from '@carrel/client';
import { useCallback } from 'react';

import { useHome, useLibraryLists, usePlaces } from '@/api/library';
import { newestInLists } from '@/lib/in-lists';
import { useHowSure } from '@/offline/hooks';

import { useLibraries } from './LibrariesSheet';

/** The short line of a book in the list for organizing: "Ebook · Audiobook · Everyone · 42%". */
export function useBookFacts(): (book: BookSummary) => string | undefined {
  const formats = useHome().data?.formats;
  const { two } = useLibraries();
  const places = usePlaces();
  const { library, heard, reachable } = useLibraryLists().state;
  const howSure = useHowSure();
  return useCallback(
    (drawn) => {
      // (A list that is being moved waits with what is new, and `heard` doesn't.)
      const newest = newestInLists(library, drawn.id);
      const book = newest ?? drawn;
      // (Older servers don't say what a book has. Then the list is as it was.)
      if (!book.formats) return undefined;
      const sure = howSure(book.id, [{ id: 'library', heard }]);
      // The list has no room for how sure it is. So who sees a book is only there when it is so, or without a
      // connection: the foot of the list says then from when all of it is (LibraryNote.tsx).
      const says = !!newest && (sure === 'now' || (sure === 'kept' && reachable === false));
      const { onlyYou, ...others } = book;
      const audience = two && says;
      return (
        bookFactsLine(
          says && onlyYou ? book : others,
          { formats, audience },
          places?.get(book.id)?.fraction,
        ) || undefined
      );
    },
    [formats, two, places, library, heard, reachable, howSure],
  );
}
