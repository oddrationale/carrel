import {
  ApiError,
  bookListLetter,
  libraryLists,
  loadBookPages,
  type BookLettersQuery,
  type BookSummary,
  type LibraryCatalog,
  type LibraryHome,
  type LibraryLists,
  type PlaceInBook,
} from '@carrel/client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useState, useSyncExternalStore } from 'react';

import type { CatalogState } from '@/offline/catalog';
import { useOffline } from '@/offline/hooks';
import { booksToContinue, goOnWith, placesHere } from '@/offline/library';
import type { Asked } from '@/offline/phone';
import { useSession } from '@/session/SessionProvider';

import {
  BOOKS_PAGE_SIZE,
  useAllBooks,
  useAuthors,
  useBookLetters,
  useBookPages,
  useLibraryHome,
  useQueryKey,
  useShelves,
} from './queries';

/**
 * The library's lists come from the copy of the library on this phone, with and without a connection. The server is
 * asked for them only while there is no copy yet, and when it is too old to give one.
 */

/** (What they can't open after their sign-in has ended isn't shown either.) */
const NONE: CatalogState = {
  library: null,
  at: null,
  heard: undefined,
  reachable: null,
  behind: false,
  late: false,
  tooOld: false,
};

/** One for all screens. */
const made = new WeakMap<LibraryCatalog, { id: string; name: string; lists: LibraryLists }>();
function listsOf(library: LibraryCatalog, { id, name }: { id: string; name: string }) {
  const known = made.get(library);
  if (known && known.id === id && known.name === name) return known.lists;
  const lists = libraryLists(library, { id, name });
  made.set(library, { id, name, lists });
  return lists;
}

export function useLibraryLists() {
  const { session, phone } = useSession();
  const { catalog } = phone;
  const user = session && !session.ended ? session.user : null;
  const state = useSyncExternalStore(catalog.subscribe, () => (user ? catalog.state() : NONE));
  const { library, tooOld } = state;
  return { state, lists: user && library && !tooOld ? listsOf(library, user) : null };
}

/** Whether the server couldn't be reached when it was last asked. */
export function useAway(): boolean {
  const { catalog } = useSession().phone;
  return useSyncExternalStore(catalog.subscribe, () => catalog.reachable === false);
}

/**
 * Where they were last in each book, wherever that was. The phone keeps it, so it is there at once and without a
 * connection. Null: the server hasn't told yet, or is too old to. Looked up again when the screen comes back, and
 * asked again if that is a while ago: nothing says when they read on another device.
 */
export function usePlaces(): ReadonlyMap<string, PlaceInBook> | null {
  const { session, client, phone } = useSession();
  const qc = useQueryClient();
  const key = useQueryKey();
  const [, again] = useState(0);
  useFocusEffect(
    useCallback(() => {
      again((n) => n + 1);
      void qc.refetchQueries(
        {
          queryKey: [key, 'places'],
          type: 'active',
          // (What failed is asked again when the server is back.)
          predicate: (q) => q.isStale() && q.state.status === 'success',
        },
        { cancelRefetch: false },
      );
    }, [qc, key]),
  );
  useOffline();
  useSyncExternalStore(phone.onPlacesTold, () => phone.placesTold);
  useQuery({
    queryKey: [key, 'places'],
    queryFn: async () => {
      await phone.askPlaces(client);
      return true;
    },
    retry: (tries, error) =>
      tries < 1 && !(error instanceof ApiError && error.code === 'server_too_old'),
  });
  // (After the sign-in has ended, what the library says isn't shown.)
  return session && !session.ended ? phone.placesOfBooks() : null;
}

/** Where they are in the books on this phone. Looked up again when the screen comes back. (See `placesHere`.) */
function usePlacesOfBooks(beside?: Asked) {
  const { phone } = useSession();
  const { revision } = useOffline();
  const [seen, again] = useState(0);
  useFocusEffect(useCallback(() => again((n) => n + 1), []));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => placesHere(phone, beside), [phone, beside, revision, seen]);
}

type Home = Omit<LibraryHome, 'needsLookCount'> & Partial<Pick<LibraryHome, 'needsLookCount'>>;

/** The front page. What the server alone knows, like the trash, is there only when it was asked. */
export function useHome() {
  const { lists, state } = useLibraryLists();
  const home = useLibraryHome();
  const asked = home.data;
  const places = usePlaces();
  const here = usePlacesOfBooks(asked?.asked);
  const data = useMemo((): Home | undefined => {
    if (!lists) return asked;
    const { books } = state.library!;
    const toContinue = places
      ? goOnWith(books, places)
      : booksToContinue(books, asked?.continue, here);
    return { ...asked, ...lists.home(), continue: toContinue };
  }, [lists, state.library, asked, places, here]);
  return { ...home, data, isLoading: home.isLoading && !data };
}

export function useShelfLists() {
  const { lists } = useLibraryLists();
  const asked = useShelves(!lists);
  const data = useMemo(() => lists?.shelves(), [lists]) ?? asked.data;
  return { ...asked, data, isLoading: asked.isLoading && !data };
}

export function useAuthorList() {
  const { lists } = useLibraryLists();
  const asked = useAuthors(!lists);
  const data = useMemo(() => lists?.authors(), [lists]) ?? asked.data;
  return { ...asked, data, isLoading: asked.isLoading && !data };
}

/** (Only from the copy on this phone: older servers don't list them.) */
export function useSeriesList() {
  const { lists } = useLibraryLists();
  return useMemo(() => lists?.series(), [lists]);
}

/** A list of books, however it was come by. */
export interface BookList {
  /** Another one when it is about other books, or in another order: then it begins at the top. */
  scope: string;
  /** From the copy on this phone, and the same object until something changes. */
  fromPhone: boolean;
  /** Those that are still to come are undefined, and keep their places. */
  items: readonly (BookSummary | undefined)[];
  /** Undefined: not known yet. */
  total: number | undefined;
  /** Where each letter starts, for the orders that go by letter. */
  letters: ReadonlyMap<string, number>;
  hasSharedBy: boolean;
  /** It still shows another list while this one is on its way. */
  waiting: boolean;
  /** It couldn't be loaded at all. */
  failed: boolean;
  /** What of it couldn't be loaded. */
  missing: 'books' | 'letters' | null;
  tryAgain: () => void;
  /** These are on screen. */
  onShown: (indexes: number[]) => void;
  /** Every book in it, to select them. */
  all: (current: () => boolean) => Promise<readonly BookSummary[]>;
}

const NO_LETTERS: ReadonlyMap<string, number> = new Map();
const lettersOf = (letters: { letter: string; offset: number }[] | undefined) =>
  letters ? new Map(letters.map((l) => [l.letter, l.offset])) : NO_LETTERS;

/** `ready`: whether the order is known yet. */
export function useBookList(query: Omit<BookLettersQuery, 'q'>, ready: boolean): BookList {
  const { lists, state } = useLibraryLists();
  const places = usePlaces();
  const onPhone = usePlacesOfBooks();
  const here = query.sort === 'opened' ? (places ?? onPhone) : null;
  const scope = JSON.stringify(query);
  // (When books were opened isn't in the copy. If the server can't tell all of that by itself, it is asked for the
  // list, and without a connection it goes by those on this phone.)
  const known =
    lists && (query.sort !== 'opened' || places || state.reachable === false) ? lists : null;
  const asked = useAskedBookList(query, ready && !known);
  const own = useMemo((): BookList | null => {
    if (!known || !ready) return null;
    const openedAt = (id: string) => {
      const place = here?.get(id);
      return place && Date.parse(place.updatedAt);
    };
    const { items, total, hasSharedBy, letters } = known.list(
      JSON.parse(scope) as typeof query,
      openedAt,
    );
    return {
      scope,
      fromPhone: true,
      items,
      total,
      hasSharedBy,
      letters: lettersOf(letters),
      waiting: false,
      failed: false,
      missing: null,
      tryAgain: () => {},
      onShown: () => {},
      all: () => Promise.resolve(items),
    };
  }, [known, here, scope, ready]);
  return own ?? asked;
}

const FIRST_PAGE = [0];

/** The same from the server, by pages. (Servers from before it could say where the letters are: the whole list.) */
function useAskedBookList(query: Omit<BookLettersQuery, 'q'>, enabled: boolean): BookList {
  const { client } = useSession();
  const scope = JSON.stringify(query);
  const { sort } = query;
  const byLetter = sort === 'title' || sort === 'author';
  const index = useBookLetters(query, enabled);
  const older = index.error instanceof ApiError && index.error.code === 'server_too_old';
  const whole = useAllBooks(query, enabled && older);
  const [wanted, setWanted] = useState<{ scope: string; offsets: number[] }>();
  const offsets = wanted?.scope === scope ? wanted.offsets : FIRST_PAGE;
  const pages = useBookPages(query, offsets, enabled && !older);
  const first = pages[0]!;
  const total = older ? whole.data?.length : first.data?.total;
  const onShown = useCallback(
    (indexes: number[]) => {
      const visible = indexes.map((i) => Math.floor(i / BOOKS_PAGE_SIZE) * BOOKS_PAGE_SIZE);
      setWanted((previous) => {
        const current = previous?.scope === scope ? previous.offsets : FIRST_PAGE;
        const next = [...new Set([...current, ...visible])];
        return next.length === current.length ? previous : { scope, offsets: next };
      });
    },
    [scope],
  );
  const items = useMemo(() => {
    if (older) return whole.data ?? [];
    // Unloaded rows keep their places, so a letter can jump straight to its page.
    const slots = Array.from({ length: total ?? 0 }, (): BookSummary | undefined => undefined);
    pages.forEach((page, n) =>
      page.data?.items.forEach((book, i) => {
        const at = offsets[n]! + i;
        if (at < slots.length) slots[at] = book;
      }),
    );
    return slots;
  }, [older, whole.data, total, pages, offsets]);
  const letters = useMemo(() => {
    if (!byLetter) return NO_LETTERS;
    if (!older) return lettersOf(index.data?.letters);
    const at = new Map<string, number>();
    items.forEach((b, i) => {
      if (!b) return;
      const letter = bookListLetter(sort, b.sortTitle, b.authors[0]?.name);
      if (!at.has(letter)) at.set(letter, i);
    });
    return at;
  }, [byLetter, sort, older, index.data, items]);
  const missed = older ? [] : pages.slice(1).filter((page) => page.isError && !page.data);
  const noLetters = !older && index.isError && byLetter;
  return {
    scope,
    fromPhone: false,
    items,
    total,
    letters,
    hasSharedBy: index.data?.hasSharedBy ?? items.some((b) => b?.sharedBy),
    waiting: older && whole.isPlaceholderData,
    failed: total == null && (older ? whole.isError : first.isError),
    missing: missed.length ? 'books' : noLetters ? 'letters' : null,
    tryAgain: () => {
      if (total == null) return void (older ? whole.refetch() : first.refetch());
      if (noLetters) void index.refetch();
      for (const page of missed) void page.refetch();
    },
    onShown,
    all: (current) =>
      older && whole.data && !whole.isPlaceholderData
        ? Promise.resolve(whole.data)
        : loadBookPages((offset, limit) => client.books({ ...query, offset, limit }), current),
  };
}
