import { useCallback, useSyncExternalStore } from 'react';
import { onlineManager } from '@tanstack/react-query';
import {
  createHowSure,
  type Answer,
  type BookSummary,
  type CarrelClient,
  type Sure,
} from '@carrel/client';

/**
 * How sure it is who sees something of a book, by the same rule as in the Android app. Nothing of it is kept on the
 * device, so it lasts until the page is loaded again. Whatever can change who sees a book goes through `change`.
 */
export const howSure = createHowSure({ isReached: () => onlineManager.isOnline() });

/** What the lists ask for. Each book in them carries when that was. */
const LISTS = 'library';

/** The same client, whose answers about books say when they were asked for. */
export function dated(client: CarrelClient): CarrelClient {
  const inList = async <T extends object>(
    ask: () => Promise<T>,
    dateEach: (answer: T, each: (books: BookSummary[]) => BookSummary[]) => T,
  ) => {
    const { heard, ...answer } = await howSure.about(LISTS, ask);
    return dateEach(answer as unknown as T, (books) => books.map((b) => ({ ...b, heard })));
  };
  const items = <T extends { items: BookSummary[] }>(
    answer: T,
    each: (books: BookSummary[]) => BookSummary[],
  ) => ({ ...answer, items: each(answer.items) });
  return {
    ...client,
    book: (id) => howSure.about(id, () => client.book(id)),
    derived: (id, version) => howSure.about(id, () => client.derived(id, version)),
    // (It answers with the whole book. When it's refused, that says nothing of who sees it.)
    updateBook: async (id, body) => {
      const heard = howSure.ask();
      return { ...(await client.updateBook(id, body)), heard };
    },
    books: (query) => inList(() => client.books(query), items),
    searchBooks: (query) => inList(() => client.searchBooks(query), items),
    libraryHome: () =>
      inList(client.libraryHome, (home, each) => ({
        ...home,
        continue: each(home.continue),
        recentlyAdded: each(home.recentlyAdded),
      })),
    search: (query) =>
      inList(
        () => client.search(query),
        (found, each) => ({
          ...found,
          books: each(found.books),
          ...(found.passageBooks && { passageBooks: each(found.passageBooks) }),
        }),
      ),
  };
}

const onOnline = (listener: () => void) => onlineManager.subscribe(listener);

/** Of something of a book that these answers say together. Renders again when that changes. */
export function useHowSure(): (bookId: string, answers: readonly Answer[]) => Sure {
  const online = useSyncExternalStore(onOnline, () => onlineManager.isOnline());
  const revision = useSyncExternalStore(howSure.subscribe, () => howSure.revision);
  // (A new one each time there can be something new to say.)
  return useCallback(
    (bookId, answers) => howSure.sure(bookId, answers),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [revision, online],
  );
}

/** Whether a list can say who sees a book. It has no room for how sure that is, so otherwise it says nothing. */
export function useListSays(): (book: BookSummary) => boolean {
  const sure = useHowSure();
  return ({ id, heard }: BookSummary & Answer) =>
    sure(id, [{ id: LISTS, ...(heard && { heard }) }]) === 'now';
}
