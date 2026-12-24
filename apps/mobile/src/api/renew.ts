import type { QueryClient } from '@tanstack/react-query';

/**
 * Asks the server again for whatever of the library came from it, also what failed. (`books` is all of their pages
 * and letters: without the copy on this phone, and by when they were opened, the list is the server's.)
 */
export const renewLibrary = (qc: QueryClient, key: string) =>
  Promise.all(
    ['library-home', 'places', 'books', 'shelves', 'views', 'search'].map((what) =>
      qc.invalidateQueries({ queryKey: [key, what] }),
    ),
  );
