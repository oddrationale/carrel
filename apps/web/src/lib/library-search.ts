/** What an address of the library says: which view, searched and narrowed how. */
export type LibrarySearch = {
  q?: string;
  /** How far the search reaches, when that isn't the place one is in */
  in?: 'library' | 'all';
  view?: 'authors' | 'shelves';
  author?: string;
  shelf?: string;
  /** Only one's own books, or only shared ones, and then perhaps only one person's */
  whose?: 'mine' | 'shared';
  by?: string;
  /** Choosing books from the library for this shelf */
  add?: string;
};

const str = (v: unknown) => (typeof v === 'string' && v.length ? v : undefined);

export const librarySearch = (s: Record<string, unknown>): LibrarySearch => ({
  q: str(s.q),
  in: str(s.q) && (s.in === 'library' || s.in === 'all') ? s.in : undefined,
  view: s.view === 'authors' || s.view === 'shelves' ? s.view : undefined,
  author: str(s.author),
  shelf: str(s.shelf),
  whose: s.whose === 'mine' || s.whose === 'shared' ? s.whose : undefined,
  by: s.whose === 'shared' ? str(s.by) : undefined,
  // (An address may have it in capitals. The server's ids have none, and they are compared.)
  add: str(s.add)?.toLowerCase(),
});

const PARTS = ['q', 'in', 'view', 'author', 'shelf', 'whose', 'by'] as const;

export const sameView = (a: LibrarySearch, b: LibrarySearch) =>
  PARTS.every((part) => a[part] === b[part]);

/** The page Carrel has always opened on: all books, unsearched. */
export const isFrontPage = (search: LibrarySearch) => sameView(search, {});
