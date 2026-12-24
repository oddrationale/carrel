/**
 * Carrel opens where one left it. For each person, on this device: which view of the library, its search and
 * filters, how far down it was, and how books are shown and sorted.
 */
import { useQuery } from '@tanstack/react-query';
import { isFrontPage, librarySearch, sameView, type LibrarySearch } from './library-search';
import { mark, meQuery } from './places';
import { readPref, usePref, writePref } from './prefs';

export interface Left {
  search: LibrarySearch;
  y: number;
}

export function readLeft(person: string): Left | undefined {
  const left = readPref<Partial<Left> | null>(`left.${person}`, null);
  if (!left?.search || typeof left.search !== 'object') return undefined;
  const search = librarySearch(left.search);
  delete search.add;
  return { search, y: typeof left.y === 'number' && left.y > 0 ? left.y : 0 };
}

export const keepLeft = (person: string, left: Left) => writePref(`left.${person}`, left);

/** Whose library has been shown since Carrel was opened, or since someone signed in. */
let shown: string | undefined;
/** The view that is being gone back to, until the library has taken it up. */
let resumed: Left | undefined;

export const openAnew = () => {
  shown = undefined;
  resumed = undefined;
};

/** Set when what is being gone back to is where Carrel opened, not a return to the library from elsewhere. */
let opened = false;

export function resume(left: Left, opening = false) {
  resumed = left;
  opened = opening;
}
export const openedThere = () => opened;
export const resuming = () => resumed;
export const resumeTaken = () => {
  resumed = undefined;
};

/**
 * Called once someone is known. When that opens Carrel, this answers with the view to go to instead of the front
 * page, if they left another one. An address that says where to go is left as it is.
 */
export function openWhereLeft(
  person: string,
  at: { pathname: string; search: unknown; searchStr: string },
): LibrarySearch | undefined {
  if (shown === person) return undefined;
  shown = person;
  const left = at.pathname === '/' ? readLeft(person) : undefined;
  if (!left) return undefined;
  const here = librarySearch(at.search as Record<string, unknown>);
  if (sameView(here, left.search)) {
    resume(left, true);
    return undefined;
  }
  if (at.searchStr || isFrontPage(left.search)) return undefined;
  resume(left, true);
  return left.search;
}

/** A choice of how to show things, of this person's own. Until they make one, what the device had before. */
export function useOwnPref<T>(key: string, fallback: T): [T, (v: T) => void] {
  const person = useQuery(meQuery).data?.user.id;
  const [before] = usePref<T>(key, fallback);
  return usePref<T>(person ? `${key}.${person}` : key, before);
}

/** The same before it is known who is here, for what is asked for early: whoever was here last. */
export function readOwnPref<T>(key: string, fallback: T): T {
  const person = mark()?.split(' ')[0];
  const before = readPref<T>(key, fallback);
  return person ? readPref<T>(`${key}.${person}`, before) : before;
}
