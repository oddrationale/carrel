import type { Answer, BookSummary, LibraryCatalog, Sure } from '@carrel/client';

const byId = new WeakMap<LibraryCatalog, Map<string, BookSummary>>();
/** The book as the copy of the library on this phone has it now. One that was chosen earlier can say something else. */
export function newestInLists(library: LibraryCatalog | null, id: string): BookSummary | undefined {
  if (!library) return undefined;
  let books = byId.get(library);
  if (!books) byId.set(library, (books = new Map(library.books.map((b) => [b.id, b]))));
  return books.get(id);
}

/**
 * Whether a list can say of a book that only they see it. It has no room for how sure that is, so otherwise it says
 * nothing. What is said, and how sure it is, come from the same answer.
 */
export function isOnlyYours(
  { library, heard }: { library: LibraryCatalog | null; heard: Answer['heard'] },
  sure: (bookId: string, answers: readonly Answer[]) => Sure,
  id: string,
): boolean {
  const book = newestInLists(library, id);
  return !!book && !book.shared && sure(id, [{ id: 'library', heard }]) === 'now';
}
