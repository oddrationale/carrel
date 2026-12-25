import {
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
import { goOnWith } from '@/offline/library';
import { useSession } from '@/session/SessionProvider';

import {
  BOOKS_PAGE_SIZE,
  useAuthors,
  useBookLetters,
  useBookPages,
  useLibraryHome,
  useQueryKey,
  useShelves,
} from './queries';

/**
 * The library's lists come from the copy of the library on this phone, with and without a connection. The server is
 * asked for them only while there is no copy yet.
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
  const { library } = state;
  return { state, lists: user && library ? listsOf(library, user) : null };
}

/** Whether the server couldn't be reached when it was last asked. */
export function useAway(): boolean {
  const { catalog } = useSession().phone;
  return useSyncExternalStore(catalog.subscribe, () => catalog.reachable === false);
}

/**
 * Where they were last in each book, wherever that was. The phone keeps it, so it is there at once and without a
 * connection. Until the server has told (`phone.placesTold`), these are only the places that this phone knows. Looked
 * up again when the screen comes back, and asked again if that is a while ago: nothing says when they read on another
 * device.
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
  });
  // (After the sign-in has ended, what the library says isn't shown.)
  return session && !session.ended ? phone.placesOfBooks() : null;
}

type Home = Omit<LibraryHome, 'needsLookCount'> & Partial<Pick<LibraryHome, 'needsLookCount'>>;

/** The front page. What the server alone knows, like the trash, is there only when it was asked. */
export function useHome() {
  const { lists, state } = useLibraryLists();
  const home = useLibraryHome();
  const asked = home.data;
  const places = usePlaces();
  const told = !!useSession().phone.placesTold;
  const data = useMemo((): Home | undefined => {
    if (!lists) return asked;
    // (Until it has told all places, the server knows more than this phone, if it can be asked.)
    const named = told || state.reachable === false ? undefined : asked?.continue;
    const toContinue = named ?? goOnWith(state.library!.books, places ?? new Map());
    return { ...asked, ...lists.home(), continue: toContinue };
  }, [lists, state, asked, places, told]);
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

/** (Only from the copy on this phone.) */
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
  const told = !!useSession().phone.placesTold;
  const here = query.sort === 'opened' ? places : null;
  const scope = JSON.stringify(query);
  // (When books were opened isn't in the copy. Until the server has told, it is asked for the list, if it can be.)
  const known =
    lists && (query.sort !== 'opened' || told || state.reachable === false) ? lists : null;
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

/** The same from the server, by pages. */
function useAskedBookList(query: Omit<BookLettersQuery, 'q'>, enabled: boolean): BookList {
  const { client } = useSession();
  const scope = JSON.stringify(query);
  const { sort } = query;
  const byLetter = sort === 'title' || sort === 'author';
  const index = useBookLetters(query, enabled);
  const [wanted, setWanted] = useState<{ scope: string; offsets: number[] }>();
  const offsets = wanted?.scope === scope ? wanted.offsets : FIRST_PAGE;
  const pages = useBookPages(query, offsets, enabled);
  const first = pages[0]!;
  const total = first.data?.total;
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
    // Unloaded rows keep their places, so a letter can jump straight to its page.
    const slots = Array.from({ length: total ?? 0 }, (): BookSummary | undefined => undefined);
    pages.forEach((page, n) =>
      page.data?.items.forEach((book, i) => {
        const at = offsets[n]! + i;
        if (at < slots.length) slots[at] = book;
      }),
    );
    return slots;
  }, [total, pages, offsets]);
  const letters = useMemo(
    () => lettersOf(byLetter ? index.data?.letters : undefined),
    [byLetter, index.data],
  );
  const missed = pages.slice(1).filter((page) => page.isError && !page.data);
  const noLetters = index.isError && byLetter;
  return {
    scope,
    fromPhone: false,
    items,
    total,
    letters,
    hasSharedBy: index.data?.hasSharedBy ?? items.some((b) => b?.sharedBy),
    failed: total == null && first.isError,
    missing: missed.length ? 'books' : noLetters ? 'letters' : null,
    tryAgain: () => {
      if (total == null) return void first.refetch();
      if (noLetters) void index.refetch();
      for (const page of missed) void page.refetch();
    },
    onShown,
    all: (current) =>
      loadBookPages((offset, limit) => client.books({ ...query, offset, limit }), current),
  };
}
