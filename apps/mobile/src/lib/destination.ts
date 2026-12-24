import type { BookSelectionAction, BookSummary, Shelf } from '@carrel/client';

/** The shelf that books are being chosen for, and the books that are on it already. */
export interface Destination {
  shelf: Shelf;
  taken: ReadonlySet<string>;
}

/** Why a book can't be chosen for the shelf. Null: it can. */
export function notForShelf(
  destination: Destination | undefined,
  book: Pick<BookSummary, 'id' | 'shared'>,
): 'On this shelf' | 'Share it first' | null {
  if (!destination) return null;
  if (destination.taken.has(book.id)) return 'On this shelf';
  return destination.shelf.shared && !book.shared ? 'Share it first' : null;
}

/** What of a change to the choice holds while it is for a shelf. */
export function forShelf(
  destination: Destination | undefined,
  action: BookSelectionAction,
): BookSelectionAction | null {
  const fits = (book: BookSummary) => !notForShelf(destination, book);
  if (action.type === 'add') return { type: 'add', books: action.books.filter(fits) };
  return action.type === 'toggle' && !fits(action.book) ? null : action;
}
