import type { BookSelectionAction, BookSummary, Shelf } from '@carrel/client';

/** The shelf that books are being chosen for, and the books that are on it already. */
export interface Destination {
  shelf: Shelf;
  taken: ReadonlySet<string>;
}

/** What of a change to the choice holds while it is for a shelf: books that are on it can't be chosen. */
export function forShelf(
  destination: Destination | undefined,
  action: BookSelectionAction,
): BookSelectionAction | null {
  const fits = ({ id }: BookSummary) => !destination?.taken.has(id);
  if (action.type === 'add') return { type: 'add', books: action.books.filter(fits) };
  return action.type === 'toggle' && !fits(action.book) ? null : action;
}
