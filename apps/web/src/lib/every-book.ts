import { matchesBook, type BooksQuery, type BookSummary } from '@carrel/shared';
import { api } from './api';

const PAGE = 500;

/** Every book in the library that matches, however many there are. */
export async function everyBook(query: BooksQuery = {}): Promise<BookSummary[]> {
  const items = new Map<string, BookSummary>();
  for (let offset = 0; ; offset += PAGE) {
    const page = await api.books({ sort: 'title', ...query, limit: PAGE, offset });
    // (One that was added or renamed meanwhile can come twice.)
    for (const b of page.items) items.set(b.id, b);
    if (page.items.length < PAGE || offset + PAGE >= page.total) return [...items.values()];
  }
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
