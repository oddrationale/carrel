import { bookListLetter } from './book-letter.js';
import { fold, wordsOf } from './format.js';
import {
  BookFormat,
  type AuthorsResponse,
  type BookLettersQuery,
  type BookLettersResponse,
  type CatalogBook,
  type LibraryCatalog,
  type LibraryHome,
  type SearchQuery,
  type Series,
  type ShelvesResponse,
} from './schemas.js';

/**
 * The library's lists, worked out from the catalog that a phone keeps instead of asked of the server. They say what
 * the server's own answers say (apps/server/test/library-lists.test.ts holds them against each other). Only names
 * are put in order by simpler rules than a database has, which can differ for unusual characters.
 */
export interface ListedBooks extends BookLettersResponse {
  items: CatalogBook[];
}

/** What a search is kept to, like the server's. */
export type SearchedPart = Pick<
  SearchQuery,
  'shelf' | 'whose' | 'sharedBy' | 'has' | 'lacks' | 'audience'
>;

/** When a book was last opened, as a number that grows. Nothing for one that never was. */
export type OpenedAt = (bookId: string) => number | undefined;

const plain = (name: string) => name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
const seriesKey = (name: string) => name.trim().toLowerCase();
const inOrder = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** In the order of what `key` says, each asked only once. Without a key it comes last. Equal ones stay as they are. */
function sortBy<T, K extends string | number>(
  items: readonly T[],
  key: (item: T) => K | undefined,
  { down = false } = {},
): T[] {
  return items
    .map((item) => ({ item, key: key(item) }))
    .sort((a, b) => {
      if (a.key === undefined || b.key === undefined)
        return Number(a.key === undefined) - Number(b.key === undefined);
      const by = a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
      return down ? -by : by;
    })
    .map(({ item }) => item);
}

/** The formats a filter names. */
const named = (list: string | undefined) => (list ? (list.split(',') as BookFormat[]) : []);

/** By the last word of the name first, as people look for them. */
function lastNameFirst(name: string): string {
  const parts = plain(name).split(/\s+/);
  return parts.length > 1 ? `${parts.at(-1)} ${parts.slice(0, -1).join(' ')}` : (parts[0] ?? '');
}

/** `me`: the person whose catalog it is. */
export function libraryLists(catalog: LibraryCatalog, me: { id: string; name: string }) {
  const { books } = catalog;
  const shelfBooks = new Map(catalog.shelves.map((s) => [s.id, new Set(s.bookIds)]));
  const sharerOf = (b: CatalogBook) => (b.shared ? (b.sharedBy ?? me) : undefined);

  /** Of many books this takes a moment, and it is asked for again and again. */
  let byAuthor: CatalogBook[] | undefined;
  let byAdded: CatalogBook[] | undefined;
  const authorOrder = () =>
    (byAuthor ??= sortBy(books, (b) => (b.authorSort ? plain(b.authorSort) : undefined)));
  const addedOrder = () =>
    (byAdded ??= sortBy(books, (b) => Date.parse(b.addedAt), { down: true }));

  /** The names a book is found by. */
  let folded: { title: string; from: string[]; all: string }[] | undefined;
  const names = () =>
    (folded ??= books.map((b) => {
      const title = fold(b.title);
      return {
        title,
        from: [title, fold(b.sortTitle)],
        all: [title, ...b.authors.map((a) => fold(a.name)), fold(b.series?.name ?? '')].join(' '),
      };
    }));

  function ordered(query: BookLettersQuery, openedAt: OpenedAt | undefined): CatalogBook[] {
    // (A series is read in its own order, unless another is asked for.)
    if (!query.sort && query.series !== undefined) return sortBy(books, (b) => b.series?.index);
    if (query.sort === 'author') return authorOrder();
    if (query.sort === 'added') return addedOrder();
    if (query.sort === 'opened')
      return sortBy(addedOrder(), (b) => openedAt?.(b.id), { down: true });
    // The catalog comes by title.
    return books;
  }

  function matches(query: BookLettersQuery): (b: CatalogBook) => boolean {
    const { author, whose, sharedBy, audience } = query;
    const shelf =
      query.shelf === undefined ? undefined : (shelfBooks.get(query.shelf) ?? new Set());
    const series = query.series === undefined ? undefined : seriesKey(query.series);
    const has = named(query.has);
    const lacks = named(query.lacks);
    return (b) =>
      (!author || b.authors.some((a) => a.id === author)) &&
      (!shelf || shelf.has(b.id)) &&
      (series === undefined || (!!b.series && seriesKey(b.series.name) === series)) &&
      (!whose || (whose === 'mine' ? !b.sharedBy : !!b.shared)) &&
      (!sharedBy || sharerOf(b)?.id === sharedBy) &&
      (!audience || !!b.shared === (audience === 'everyone')) &&
      has.every((f) => b.formats?.includes(f)) &&
      !lacks.some((f) => b.formats?.includes(f));
  }

  /** By name, without a leading "The". */
  function series(): Series[] {
    const found = new Map<string, Series>();
    for (const { series } of books) {
      if (!series) continue;
      const name = series.name.trim();
      const one = found.get(seriesKey(name));
      if (!one) found.set(seriesKey(name), { name, bookCount: 1 });
      else {
        one.bookCount++;
        // (However it is written: always the same one of the ways.)
        if (inOrder(name, one.name) < 0) one.name = name;
      }
    }
    return sortBy([...found.values()], (s) => plain(s.name).replace(/^(the|a|an) /, ''));
  }

  return {
    /** The books a list shows, all of them. (`q` isn't looked at: that is what `search` is for.) */
    list(query: Omit<BookLettersQuery, 'q'>, openedAt?: OpenedAt): ListedBooks {
      const items = ordered(query, openedAt).filter(matches(query));
      const sort = query.sort ?? (query.series === undefined ? 'title' : undefined);
      const letters = new Map<string, BookLettersResponse['letters'][number]>();
      if (sort === 'title' || sort === 'author')
        items.forEach((b, offset) => {
          const letter = bookListLetter(sort, b.sortTitle, b.authors[0]?.name);
          const entry = letters.get(letter);
          if (entry) entry.count++;
          else letters.set(letter, { letter, offset, count: 1 });
        });
      return {
        items,
        total: items.length,
        hasSharedBy: items.some((b) => b.sharedBy),
        letters: [...letters.values()],
      };
    },

    /**
     * The books with every word in their title, authors or series, and the series with every word in their name that
     * have a book where one searches. (Only the server can look inside books, and past a typing mistake.) First the
     * titles that begin with what was typed, then those that have all of it, then the rest; each by title.
     */
    search(q: string, only: SearchedPart = {}): { books: CatalogBook[]; series: Series[] } {
      const words = wordsOf(q);
      if (!words.length) return { books: [], series: [] };
      const typed = words.join(' ');
      const has = (text: string) => words.every((w) => text.includes(w));
      const inPart = matches(only);
      const found: [CatalogBook[], CatalogBook[], CatalogBook[]] = [[], [], []];
      const inSeries = new Set<string>();
      names().forEach(({ title, from, all }, i) => {
        const b = books[i]!;
        if (!has(all) || !inPart(b)) return;
        found[from.some((t) => t.startsWith(typed)) ? 0 : has(title) ? 1 : 2].push(b);
        if (b.series && has(fold(b.series.name))) inSeries.add(seriesKey(b.series.name));
      });
      return {
        books: found.flat(),
        series: series().filter((s) => inSeries.has(seriesKey(s.name))),
      };
    },

    /** By last name. */
    authors(): AuthorsResponse {
      const found = new Map<string, AuthorsResponse['items'][number]>();
      for (const b of books)
        for (const { id, name } of b.authors) {
          const author = found.get(id);
          if (author) author.bookCount++;
          else found.set(id, { id, name, bookCount: 1 });
        }
      return { items: sortBy([...found.values()], (a) => lastNameFirst(a.name)) };
    },

    series,

    shelves(): ShelvesResponse {
      return {
        items: catalog.shelves.filter((s) => !s.shared),
        shared: catalog.shelves.filter((s) => s.shared),
      };
    },

    /** What the front page says of the library as a whole. (Who else is on the server isn't in the catalog.) */
    home(): Required<
      Pick<
        LibraryHome,
        'recentlyAdded' | 'total' | 'ownCount' | 'sharing' | 'formats' | 'hasSeries'
      >
    > {
      const sharing = new Map<string, NonNullable<LibraryHome['sharing']>[number]>();
      const formats = new Set<BookFormat>();
      for (const b of books) {
        for (const f of b.formats ?? []) formats.add(f);
        const by = sharerOf(b);
        if (!by) continue;
        const one = sharing.get(by.id);
        if (one) one.bookCount++;
        else sharing.set(by.id, { id: by.id, name: by.name, bookCount: 1 });
      }
      return {
        recentlyAdded: addedOrder().slice(0, 20),
        total: books.length,
        ownCount: books.filter((b) => !b.sharedBy).length,
        sharing: sortBy([...sharing.values()], (p) => p.name.toLowerCase()),
        formats: BookFormat.options.filter((f) => formats.has(f)),
        hasSeries: books.some((b) => b.series),
      };
    },
  };
}

export type LibraryLists = ReturnType<typeof libraryLists>;
