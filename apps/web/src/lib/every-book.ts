import { matchesBook, type BooksQuery, type BookSummary } from '@carrel/shared';
import { loadBookPages } from '@carrel/client';
import { api } from './api';

/** Every book in the library that matches, however many there are. A series comes in its own order. */
export function everyBook(query: BooksQuery = {}, current?: () => boolean) {
  const sort = query.series === undefined ? 'title' : undefined;
  return loadBookPages((offset, limit) => api.books({ sort, ...query, limit, offset }), current);
}

/**
 * The books that match what was typed. `near` is what the library's search found for it, which also has titles and
 * names that are only nearly spelled like that.
 */
export function booksFound<B extends Pick<BookSummary, 'id' | 'title' | 'authors'>>(
  books: B[],
  q: string,
  near: { id: string }[] = [],
): B[] {
  const ids = new Set(near.map((b) => b.id));
  return books.filter((b) => matchesBook(b, q) || ids.has(b.id));
}
