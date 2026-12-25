import type { BooksQuery } from '@carrel/shared';
import { loadBookPages } from '@carrel/client';
import { api } from './api';

/** Every book in the library that matches, however many there are. A series comes in its own order. */
export function everyBook(query: BooksQuery = {}, current?: () => boolean) {
  const sort = query.series === undefined ? 'title' : undefined;
  return loadBookPages((offset, limit) => api.books({ sort, ...query, limit, offset }), current);
}
