import type { BooksResponse, BookSummary } from '@carrel/shared';

/** Fetch a full set when explicitly requested, keeping each book once if the list shifts. */
export async function loadBookPages(
  load: (offset: number, limit: number) => Promise<BooksResponse>,
  current: () => boolean = () => true,
): Promise<BookSummary[]> {
  const limit = 500;
  const items = new Map<string, BookSummary>();
  for (let offset = 0; current(); offset += limit) {
    const page = await load(offset, limit);
    for (const book of page.items) items.set(book.id, book);
    if (page.items.length < limit || offset + limit >= page.total) break;
  }
  return [...items.values()];
}
