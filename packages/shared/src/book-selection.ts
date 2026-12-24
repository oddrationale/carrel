import type { BookSummary, SearchResult } from './schemas.js';

export interface BookSelection {
  active: boolean;
  books: ReadonlyMap<string, BookSummary>;
}

export const emptyBookSelection: BookSelection = { active: false, books: new Map() };

export type BookSelectionAction =
  | { type: 'start' }
  | { type: 'end' }
  | { type: 'toggle'; book: BookSummary }
  | { type: 'add'; books: readonly BookSummary[] }
  | { type: 'remove'; ids: readonly string[] };

/** The summaries outlive the current results, so an action can still use a book after a filter changes. */
export function changeBookSelection(
  state: BookSelection,
  action: BookSelectionAction,
): BookSelection {
  if (action.type === 'end') return emptyBookSelection;
  if (action.type === 'start') return state.active ? state : { ...state, active: true };
  const books = new Map(state.books);
  if (action.type === 'toggle') {
    if (!books.delete(action.book.id)) books.set(action.book.id, action.book);
  } else if (action.type === 'add') {
    for (const book of action.books) books.set(book.id, book);
  } else {
    for (const id of action.ids) books.delete(id);
  }
  return { active: true, books };
}

/** The result set a server without search-book paging can describe. */
export function searchResultIds(result: SearchResult): Set<string> {
  return new Set([
    ...result.books.map((b) => b.id),
    ...result.passageTotalsByBook.map((p) => p.bookId),
  ]);
}

/** Search previews show a limited group of title and author matches. */
export function searchBooksHeading(shown: number, total: number) {
  return total > shown ? `Books · ${shown} of ${total}` : `Books · ${shown}`;
}

export const SEARCH_SELECT_ALL_NOTE = 'Select all includes books found in the text or audio.';

/** Wait for this shelf's membership, even when the list is still showing another shelf's result. */
export function booksForShelf<T extends Pick<BookSummary, 'id'>>(
  books: readonly T[],
  membership: { data?: readonly Pick<BookSummary, 'id'>[]; isPlaceholderData: boolean },
  adding: boolean,
): T[] | undefined {
  if (membership.isPlaceholderData || !membership.data) return undefined;
  const existing = new Set(membership.data.map((book) => book.id));
  return books.filter((book) => existing.has(book.id) !== adding);
}

export function sharingSelection(books: BookSummary[], share: boolean) {
  const applicable = books.filter((book) => !book.sharedBy && !!book.shared !== share);
  const remainder = books.length - applicable.length;
  if (!remainder) return { applicable, note: undefined };
  const other = books.filter((book) => book.sharedBy);
  const names = new Set(other.map((book) => book.sharedBy!.name));
  const single = remainder === 1;
  const reason =
    other.length === remainder
      ? names.size === 1
        ? `${single ? 'belongs' : 'belong'} to ${other[0]!.sharedBy!.name}.`
        : 'belong to other people.'
      : !other.length
        ? share
          ? `${single ? 'is' : 'are'} already shared.`
          : `${single ? 'is' : 'are'} already private.`
        : share
          ? 'are already shared or belong to other people.'
          : 'are private or belong to other people.';
  return {
    applicable,
    note: `${applicable.length} of ${books.length} selected. The other ${single ? 'book' : remainder} ${reason}`,
  };
}
