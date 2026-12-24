/**
 * What narrows the books being looked at, beyond the place one is in: their formats, who sees them and who added
 * them. It is part of the view, so it holds through a change of layout and is found again with the view.
 */
import { formatsIn, type LibrarySearch } from './library-search.js';
import type { BookFormat, BooksQuery, LibraryHome, SavedView, ViewFilters } from './schemas.js';

export const FORMAT_NAMES: Record<BookFormat, string> = {
  ebook: 'Ebook',
  audiobook: 'Audiobook',
  pdf: 'PDF',
  readalong: 'Read along',
};
/** In the order they are shown in */
export const FORMAT_ORDER: BookFormat[] = ['ebook', 'audiobook', 'pdf', 'readalong'];

export type Wish = 'any' | 'has' | 'lacks';

export const wishFor = (search: LibrarySearch, format: BookFormat): Wish =>
  formatsIn(search.has).includes(format)
    ? 'has'
    : formatsIn(search.lacks).includes(format)
      ? 'lacks'
      : 'any';

export function withWish(search: LibrarySearch, format: BookFormat, wish: Wish): LibrarySearch {
  const set = (list: string | undefined, on: boolean) => {
    const rest = formatsIn(list).filter((f) => f !== format);
    return formatsIn((on ? [...rest, format] : rest).join(',')).join(',') || undefined;
  };
  return {
    ...search,
    has: set(search.has, wish === 'has'),
    lacks: set(search.lacks, wish === 'lacks'),
  };
}

export const isFiltered = (search: LibrarySearch) =>
  !!(search.has || search.lacks || search.audience || search.by);

/** The address without any filter, in the same place. */
export const unfiltered = (search: LibrarySearch): LibrarySearch => ({
  ...search,
  has: undefined,
  lacks: undefined,
  audience: undefined,
  by: undefined,
  saved: undefined,
  sort: undefined,
});

/**
 * The filters as the server is asked. `whose` is what the request is narrowed to by the place one is in: one's own
 * books added by oneself are "mine", but among the shared ones they are those that one shares.
 */
export function filterQuery(
  search: LibrarySearch,
  me: string | undefined,
  whose?: 'mine' | 'shared',
): Pick<BooksQuery, 'has' | 'lacks' | 'audience' | 'sharedBy' | 'whose'> {
  return {
    ...(search.has ? { has: search.has } : {}),
    ...(search.lacks ? { lacks: search.lacks } : {}),
    ...(search.audience ? { audience: search.audience } : {}),
    ...(!search.by
      ? {}
      : search.by === me && whose !== 'shared'
        ? { whose: 'mine' as const }
        : { sharedBy: search.by }),
  };
}

export interface FilterChip {
  label: string;
  /** The address without this filter */
  without: LibrarySearch;
}

/** The filters that are on, each to be shown and taken off by itself. */
export function filterChips(
  search: LibrarySearch,
  me: string | undefined,
  people: LibraryHome['sharing'],
): FilterChip[] {
  const out: FilterChip[] = [];
  for (const f of FORMAT_ORDER) {
    const wish = wishFor(search, f);
    if (wish === 'any') continue;
    // (PDF keeps its capitals.)
    const name = f === 'pdf' ? 'PDF' : FORMAT_NAMES[f].toLowerCase();
    out.push({
      label: wish === 'has' ? FORMAT_NAMES[f] : `No ${name}`,
      without: withWish(search, f, 'any'),
    });
  }
  if (search.audience)
    out.push({
      label: search.audience === 'private' ? 'Only you see it' : 'Everyone sees it',
      without: { ...search, audience: undefined },
    });
  // (The shared library has its own row of people.)
  if (search.by && search.whose !== 'shared')
    out.push({
      label:
        search.by === me
          ? 'Added by you'
          : `Added by ${people?.find((p) => p.id === search.by)?.name ?? 'someone else'}`,
      without: { ...search, by: undefined },
    });
  return out;
}

/** A saved view as an address. */
export const viewSearch = (view: SavedView): LibrarySearch => ({
  whose: view.filters.whose,
  shelf: view.filters.shelf,
  author: view.filters.author,
  series: view.filters.series,
  by: view.filters.addedBy,
  has: view.filters.has,
  lacks: view.filters.lacks,
  audience: view.filters.audience,
  saved: view.id,
});

/** What of an address a saved view keeps. */
export function viewFilters(search: LibrarySearch): ViewFilters {
  const all: ViewFilters = {
    whose: search.whose,
    shelf: search.shelf?.toLowerCase(),
    author: search.author?.toLowerCase(),
    series: search.series,
    addedBy: search.by?.toLowerCase(),
    has: search.has,
    lacks: search.lacks,
    audience: search.audience,
  };
  return Object.fromEntries(Object.entries(all).filter(([, v]) => v !== undefined));
}

/** Whether what is being looked at is still what was saved. */
export const sameAsView = (search: LibrarySearch, view: SavedView) => {
  const [a, b] = [viewFilters(search), viewFilters(viewSearch(view))];
  return (
    Object.keys(a).length === Object.keys(b).length &&
    Object.entries(a).every(([k, v]) => b[k as keyof ViewFilters] === v)
  );
};
