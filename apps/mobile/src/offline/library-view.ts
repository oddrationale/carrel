import {
  knownViews,
  librarySearch,
  sameAsView,
  type BookSort,
  type LibrarySearch,
  type SavedView,
} from '@carrel/client';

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
/** (The first book right under what stays at the top isn't the top of the page.) */
export const isTop = (at: At) => !at.inBooks && at.y <= 0;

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
  /** A search that was left open and couldn't be asked when Carrel was opened again: it is offered later. */
  unanswered: { q: string; in?: LibrarySearch['in'] } | null;
  /** Their saved views, as the server last said. */
  views: SavedView[];
  /** Which groups of shelves are folded away, and which show all of theirs. */
  folded: string[];
  opened: string[];
  /** What stands in the search field. `search.q` follows it, and never says anything else for longer. Not kept. */
  text: string;
  /** Another one: they were put somewhere, instead of having scrolled there. Not kept. */
  visit: number;
}

const ROOT = 'view';
/** After the last letter. */
const ASK_MS = 250;
/** Not with every move of a finger. */
const WAIT_MS = 1000;
const safe = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, '');
/** Of what goes with how someone looks at their library. */
export const folderOf = (person: string) => `${ROOT}/${safe(person)}`;
const names = (list: unknown) =>
  Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];

const words = (kept: unknown) => {
  const { q, in: reach } = librarySearch({ ...(kept as object | null) });
  return q ? { q, ...(reach ? { in: reach } : {}) } : null;
};

/**
 * Whether there is anywhere else to go in the library: another library, a shelf or a saved view. Also from what is left
 * of a view of an author or a series that was deleted elsewhere, or nothing would lead back to all books.
 */
export const hasPlaces = (
  libraries: { two: boolean; own: readonly unknown[]; shared: readonly unknown[] },
  { views, search }: Pick<LibraryView, 'views' | 'search'>,
) =>
  libraries.two ||
  !!libraries.own.length ||
  !!libraries.shared.length ||
  !!views.length ||
  !!search.author ||
  search.series !== undefined;

/** What of a view is kept. (Anything can be in a file, also from another version of the app.) */
function whole(kept: Partial<LibraryView> | undefined, before: Partial<LibraryView>): LibraryView {
  const search = kept?.search && typeof kept.search === 'object' ? kept.search : {};
  // (There are pages of their own for lists of shelves, authors and series, and for choosing books.)
  const { view: _view, add: _add, ...place } = librarySearch({ ...search });
  const y = kept?.at?.y;
  const at = {
    y: typeof y === 'number' && y > 0 && Number.isFinite(y) ? y : 0,
    inBooks: typeof y === 'number' && kept?.at?.inBooks === true,
  };
  const layout = kept?.layout ?? before.layout;
  return {
    search: clean(place),
    at: isTop(at) ? TOP : at,
    layout: layout === 'list' ? 'list' : 'gallery',
    sort: SORT_ORDERS.find((s) => s === (kept?.sort ?? before.sort)) ?? 'title',
    others: kept?.others === true,
    unanswered: words(kept?.unanswered),
    views: knownViews(kept?.views),
    folded: names(kept?.folded),
    opened: names(kept?.opened),
    text: place.q ?? '',
    visit: 0,
  };
}

const clean = (search: LibrarySearch) =>
  Object.fromEntries(Object.entries(search).filter(([, v]) => v !== undefined)) as LibrarySearch;

type Look = Partial<Omit<LibraryView, 'search' | 'text' | 'at' | 'visit' | 'unanswered' | 'views'>>;
/** What knows how the library looks, wherever in it one is. */
interface Looks {
  readonly now: LibraryView;
  set: (next: Look) => void;
  hearViews: (views: SavedView[]) => void;
  isSaved: (view: SavedView) => void;
  subscribe: (listener: () => void) => () => void;
}

export type LibraryViewKeeper = ReturnType<typeof createLibraryView>;

/**
 * Carrel opens where someone left it: this keeps how they look at their library. It is no loss when that can't be
 * kept, so nothing here ever fails.
 */
export function createLibraryView({
  disk,
  person,
  before,
  beside,
}: {
  disk: Disk;
  person: string | null;
  /** What the phone kept for everyone together, before each had their own. */
  before: () => Partial<LibraryView>;
  /**
   * Another look at the same library, for as long as it takes to choose books from it. How it looks is that one's,
   * and where one goes in it stays out of that one, so nothing of it is kept.
   */
  beside?: Looks;
}) {
  const file = new SmallFile<Partial<LibraryView>>(disk, `${folderOf(person ?? '')}/library`);
  const listeners = new Set<() => void>();
  let view: LibraryView | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let asking: ReturnType<typeof setTimeout> | undefined;
  /** How far down one was when the search began. */
  let beforeSearch = TOP;

  const read = (): LibraryView => {
    view ??= whole(person === null ? undefined : file.look()[0], person === null ? {} : before());
    if (!beside) return view;
    const { search, at, text, visit, unanswered } = view;
    return { ...beside.now, search, at, text, visit, unanswered };
  };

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

  const show = (next: Partial<LibraryView>) => {
    change(next);
    for (const listener of listeners) listener();
  };
  /** Puts them somewhere, with the search field as the search there is. */
  const put = (search: LibrarySearch, at: At, more?: Partial<LibraryView>) => {
    clearTimeout(asking);
    show({
      search: clean(search),
      text: search.q ?? '',
      at,
      visit: read().visit + 1,
      unanswered: null,
      ...more,
    });
  };
  const unsearched = () => {
    const { q: _q, in: _in, ...rest } = read().search;
    return rest;
  };
  const ask = () => {
    const { search, text } = read();
    const q = text.trim();
    // (What they typed stays as it is, also a space at its end.)
    if (q && q !== search.q) put({ ...search, q }, TOP, { text });
  };

  return {
    get now(): LibraryView {
      return read();
    },
    /** Another order, layout, or whatever else is about the place they are in. */
    set: (next: Look) => (beside ? beside.set(next) : show(next)),
    /** Other filters, or another reach of the search, in the same place. */
    narrow: (search: Omit<LibrarySearch, 'q'>) =>
      show({ search: clean({ ...search, q: read().search.q }) }),
    /** Another place. */
    go: (search: LibrarySearch, at: At = TOP) => {
      beforeSearch = TOP;
      put(search, at);
    },
    /** Something was typed in the search field. It is asked a moment after the last letter. */
    type: (text: string) => {
      const { search, text: before, at } = read();
      // (Not only once it is asked: the books go with the first letter.)
      if (text.trim() && !before.trim()) beforeSearch = at;
      clearTimeout(asking);
      if (text.trim()) {
        show({ text });
        asking = setTimeout(ask, ASK_MS);
      } else if (search.q || before.trim()) put(unsearched(), beforeSearch, { text });
      else show({ text });
    },
    /** The search can't be asked now: the place it was made in shows, and the words are offered again later. */
    postpone: () => {
      const { q, in: reach } = read().search;
      if (q) put(unsearched(), TOP, { unanswered: words({ q, in: reach }) });
    },
    /** Their saved views, from the server. One they are in that isn't there any more is only a place with filters. */
    hearViews: (views: SavedView[]) => {
      beside?.hearViews(views);
      const { search, views: before } = read();
      const { saved, sort: _sort, ...rest } = search;
      const gone = !!saved && !views.some((v) => v.id === saved);
      if (!gone && JSON.stringify(views) === JSON.stringify(before)) return;
      show({ views, ...(gone ? { search: rest } : {}) });
    },
    /** What they look at is this view now, and its order the view's own. (Unless they went elsewhere meanwhile.) */
    isSaved: (view: SavedView) => {
      beside?.isSaved(view);
      const { search, views } = read();
      show({
        views: [...views.filter((v) => v.id !== view.id), view],
        ...(sameAsView(search, view)
          ? { search: clean({ ...search, saved: view.id, sort: undefined }) }
          : {}),
      });
    },
    /** Nobody has to hear of this. */
    scrolled: (at: At) => change({ at }),
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      const stop = beside?.subscribe(listener);
      return () => {
        listeners.delete(listener);
        stop?.();
      };
    },
    /** The app may be ended from here on. */
    flush,
  };
}

/** The library to choose books from: from the top of `search`, while the library itself stays where it was left. */
export const viewBeside = (
  library: LibraryViewKeeper,
  disk: Disk,
  search: LibrarySearch,
): LibraryViewKeeper => {
  const view = createLibraryView({ disk, person: null, before: () => ({}), beside: library });
  view.go(search);
  return view;
};

/** Who has this here. It takes next to no room. */
export const viewsOnPhone = (disk: Disk): { person: string; bytes: number }[] =>
  disk
    .list(ROOT)
    .flatMap((person) => (disk.list(`${ROOT}/${person}`).length ? [{ person, bytes: 0 }] : []));

export function removeView(disk: Disk, person: string) {
  if (disk.list(folderOf(person)).length) disk.remove(folderOf(person));
}
