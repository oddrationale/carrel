import { BookFormat, BookSort } from './schemas.js';

/** Which view of the library, searched and narrowed how. On the web it is the address, in the app it is kept. */
export type LibrarySearch = {
  q?: string;
  /** How far the search reaches, when that isn't the place one is in */
  in?: 'library' | 'all';
  view?: 'authors' | 'shelves' | 'series';
  author?: string;
  /** A series, by name */
  series?: string;
  shelf?: string;
  /** Only one's own books, or only shared ones */
  whose?: 'mine' | 'shared';
  /** Filters: who added the books, the formats they have or haven't, and who sees them */
  by?: string;
  has?: string;
  lacks?: string;
  audience?: 'private' | 'everyone';
  /** The saved view that is being looked at */
  saved?: string;
  /** An order chosen in a saved view, instead of the view's own */
  sort?: BookSort;
  /** Choosing books from the library for this shelf */
  add?: string;
};

const str = (v: unknown) => (typeof v === 'string' && v.length ? v : undefined);

/** The formats a part of an address names, in one order, so that the same filters are the same address. */
export const formatsIn = (v: unknown): BookFormat[] => {
  const named = str(v)?.split(',') ?? [];
  return BookFormat.options.filter((f) => named.includes(f));
};
const formatList = (v: unknown) => formatsIn(v).join(',') || undefined;

export const librarySearch = (s: Record<string, unknown>): LibrarySearch => ({
  q: str(s.q),
  in: str(s.q) && (s.in === 'library' || s.in === 'all') ? s.in : undefined,
  view: s.view === 'authors' || s.view === 'shelves' || s.view === 'series' ? s.view : undefined,
  author: str(s.author),
  series: str(s.series),
  shelf: str(s.shelf),
  whose: s.whose === 'mine' || s.whose === 'shared' ? s.whose : undefined,
  by: str(s.by),
  has: formatList(s.has),
  lacks: formatList(s.lacks),
  audience: s.audience === 'private' || s.audience === 'everyone' ? s.audience : undefined,
  saved: str(s.saved),
  sort: str(s.saved) ? BookSort.safeParse(s.sort).data : undefined,
  // (An address may have it in capitals. The server's ids have none, and they are compared.)
  add: str(s.add)?.toLowerCase(),
});

const PARTS = [
  'q',
  'in',
  'view',
  'author',
  'series',
  'shelf',
  'whose',
  'by',
  'has',
  'lacks',
  'audience',
  'saved',
  'sort',
] as const;

export const sameView = (a: LibrarySearch, b: LibrarySearch) =>
  PARTS.every((part) => a[part] === b[part]);

/** The page Carrel has always opened on: all books, unsearched. */
export const isFrontPage = (search: LibrarySearch) => sameView(search, {});

/** Whether two names are of one series, as the server takes them. */
export const sameSeries = (a: string, b: string) =>
  a.trim().toLowerCase() === b.trim().toLowerCase();
