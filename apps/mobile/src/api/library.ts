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
} from '@carrel/client';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';

import type { CatalogState } from '@/offline/catalog';
import { useOffline } from '@/offline/hooks';
import { booksToContinue, placesHere } from '@/offline/library';
import { useSession } from '@/session/SessionProvider';

import {
  BOOKS_PAGE_SIZE,
  useAllBooks,
  useAuthors,
  useBookLetters,
  useBookPages,
  useLibraryHome,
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
  reachable: null,
  behind: false,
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

/** How long something may be on its way before the lists say so. */
const NOTICE_MS = 8_000;

/** Whether the library has been out of date for longer than a moment. */
export function useBehind(): boolean {
  const { behind, reachable, library } = useLibraryLists().state;
  const waiting = behind && reachable !== false && !!library;
  const [long, setLong] = useState(false);
  useEffect(() => {
    // (While books are being added it is right for a moment again and again. That doesn't show.)
    const timer = setTimeout(() => setLong(waiting), waiting ? NOTICE_MS : NOTICE_MS / 2);
    return () => clearTimeout(timer);
  }, [waiting]);
  return long;
}

/** Where they are in the books on this phone. Looked up again when the screen comes back. */
function usePlacesOfBooks() {
  const { phone } = useSession();
  const { revision } = useOffline();
  const [seen, again] = useState(0);
  useFocusEffect(useCallback(() => again((n) => n + 1), []));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => placesHere(phone), [phone, revision, seen]);
}

type Home = Omit<LibraryHome, 'needsLookCount'> & Partial<Pick<LibraryHome, 'needsLookCount'>>;

/** The front page. What the server alone knows, like the trash, is there only when it was asked. */
export function useHome() {
  const { lists, state } = useLibraryLists();
  const home = useLibraryHome();
  const here = usePlacesOfBooks();
  const asked = home.data;
  const data = useMemo((): Home | undefined => {
    if (!lists) return asked;
    const toContinue = booksToContinue(state.library!.books, asked?.continue, here);
    return { ...asked, ...lists.home(), continue: toContinue };
  }, [lists, state.library, asked, here]);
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
  const places = usePlacesOfBooks();
  const here = query.sort === 'opened' ? places : null;
  const scope = JSON.stringify(query);
  // (When books were opened isn't in the copy. Without a connection it goes by those on this phone.)
  const known = lists && (query.sort !== 'opened' || state.reachable === false) ? lists : null;
  const asked = useAskedBookList(query, ready && !known);
  const own = useMemo((): BookList | null => {
    if (!known) return null;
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
  }, [known, here, scope]);
  return ready && own ? own : asked;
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
