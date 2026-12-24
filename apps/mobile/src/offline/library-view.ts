import { librarySearch, type BookSort, type LibrarySearch } from '@carrel/client';

import type { Disk } from './disk';
import { SmallFile } from './small-file';

export type Layout = 'gallery' | 'list';
export const SORT_ORDERS = ['title', 'author', 'added', 'opened'] as const satisfies BookSort[];

/** How far down: from the top of the page, or once the books begin, from the first of them. */
export interface At {
  y: number;
  inBooks: boolean;
}
export const TOP: At = { y: 0, inBooks: false };

/** A view of the library, and how far down one was in it. */
export interface Left {
  search: LibrarySearch;
  at: At;
}

/** How someone looks at their library on this phone. */
export interface LibraryView extends Left {
  layout: Layout;
  sort: BookSort;
  /** Whether others have an account on the server, as it last said. It is what the libraries are called by. */
  others: boolean;
  /** Which groups of shelves are folded away, and which show all of theirs. */
  folded: string[];
  opened: string[];
  /** Another one: they were put somewhere, instead of having scrolled there. Not kept. */
  visit: number;
}

const ROOT = 'view';
/** Not with every move of a finger. */
const WAIT_MS = 1000;
const safe = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, '');
const folderOf = (person: string) => `${ROOT}/${safe(person)}`;
const names = (list: unknown) =>
  Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];

/** What of a view is kept. (Anything can be in a file, also from another version of the app.) */
function whole(kept: Partial<LibraryView> | undefined, before: Partial<LibraryView>): LibraryView {
  const search = kept?.search && typeof kept.search === 'object' ? kept.search : {};
  const { q, in: reach, shelf, whose, by, has, lacks, audience } = librarySearch({ ...search });
  const y = kept?.at?.y;
  const layout = kept?.layout ?? before.layout;
  return {
    search: clean({ q, in: reach, shelf, whose, by, has, lacks, audience }),
    at:
      typeof y === 'number' && y > 0 && Number.isFinite(y)
        ? { y, inBooks: kept?.at?.inBooks === true }
        : TOP,
    layout: layout === 'list' ? 'list' : 'gallery',
    sort: SORT_ORDERS.find((s) => s === (kept?.sort ?? before.sort)) ?? 'title',
    others: kept?.others === true,
    folded: names(kept?.folded),
    opened: names(kept?.opened),
    visit: 0,
  };
}

const clean = (search: LibrarySearch) =>
  Object.fromEntries(Object.entries(search).filter(([, v]) => v !== undefined)) as LibrarySearch;

export type LibraryViewKeeper = ReturnType<typeof createLibraryView>;

/**
 * Carrel opens where someone left it: this keeps how they look at their library. It is no loss when that can't be
 * kept, so nothing here ever fails.
 */
export function createLibraryView({
  disk,
  person,
  before,
}: {
  disk: Disk;
  person: string | null;
  /** What the phone kept for everyone together, before each had their own. */
  before: () => Partial<LibraryView>;
}) {
  const file = new SmallFile<Partial<LibraryView>>(disk, `${folderOf(person ?? '')}/library`);
  const listeners = new Set<() => void>();
  let view: LibraryView | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const read = () =>
    (view ??= whole(person === null ? undefined : file.look()[0], person === null ? {} : before()));

  const flush = () => {
    if (timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
    try {
      file.write(read());
    } catch {
      // (A full phone.) It opens as it was before.
    }
  };
  const change = (next: Partial<LibraryView>) => {
    view = { ...read(), ...next };
    if (person === null) return;
    clearTimeout(timer);
    timer = setTimeout(flush, WAIT_MS);
  };

  return {
    get now(): LibraryView {
      return read();
    },
    /** Another place, order or layout. */
    set: (next: Partial<LibraryView>) => {
      change({
        ...next,
        ...(next.search ? { search: clean(next.search) } : {}),
        ...(next.at ? { visit: read().visit + 1 } : {}),
      });
      for (const listener of listeners) listener();
    },
    /** Nobody has to hear of this. */
    scrolled: (at: At) => change({ at }),
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** The app may be ended from here on. */
    flush,
  };
}

/** Who has this here. It takes next to no room. */
export const viewsOnPhone = (disk: Disk): { person: string; bytes: number }[] =>
  disk
    .list(ROOT)
    .flatMap((person) => (disk.list(`${ROOT}/${person}`).length ? [{ person, bytes: 0 }] : []));

export function removeView(disk: Disk, person: string) {
  if (disk.list(folderOf(person)).length) disk.remove(folderOf(person));
}
