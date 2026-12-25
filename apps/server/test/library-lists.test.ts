/**
 * The lists that an app works out from its catalog say what the server's own answers say: for three people who share
 * some books and shelves, in every order, place and filter.
 */
import { randomUUID } from 'node:crypto';
import {
  libraryLists,
  placeInBook,
  type AuthorsResponse,
  type BookDetail,
  type BookLettersQuery,
  type BookLettersResponse,
  type BooksResponse,
  type CatalogBook,
  type LibraryCatalog,
  type LibraryHome,
  type SearchedPart,
  type SearchResult,
  type Series,
  type SeriesResponse,
  type ShelvesResponse,
} from '@carrel/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test';
import { putAlignment } from '../src/services/derived.js';
import { shareBook } from '../src/services/sharing.js';
import {
  asOther,
  asOwner,
  asThird,
  ctx,
  ids,
  library,
  other,
  otherLibrary,
  owner,
  resetWithThree,
  startWorld,
  stopWorld,
  thirdLibrary,
} from './access-world.js';

type As = typeof asOwner;
const PEOPLE = { owner: asOwner, other: asOther, third: asThird };

/** A further book of someone's, with its own author, files and place in a series. */
async function book(
  as: 'owner' | 'other',
  title: string,
  author: string | null,
  {
    formats = ['epub'],
    series,
    shared,
    daysAgo = 0,
  }: {
    formats?: ('epub' | 'pdf' | 'mp3')[];
    series?: [string, number | null];
    shared?: boolean;
    daysAgo?: number;
  } = {},
): Promise<string> {
  const { sql } = ctx;
  const [b] = await sql<{ id: string }[]>`
    insert into books (owner_id, title, sort_title, norm_title, folder, cover_color, series_name, series_index, created_at)
    values (${ids[as]}, ${title}, ${title.replace(/^The /, '')}, ${title.toLowerCase()}, ${`more/${randomUUID()}`}, '#334455',
      ${series?.[0] ?? null}, ${series?.[1] ?? null}, now() - ${daysAgo + 1} * interval '1 day') returning id`;
  for (const f of formats) {
    const [e] = await sql<{ id: string }[]>`
      insert into editions (book_id, kind, format, title, content_hash) values (${b!.id},
        ${f === 'mp3' ? 'audiobook' : 'ebook'}, ${f}, ${title}, ${randomUUID()}) returning id`;
    await sql`insert into files (edition_id, name, rel_path, size_bytes, mime, sha256)
      values (${e!.id}, ${`file.${f}`}, ${`file.${f}`}, 1, 'any', ${randomUUID()})`;
  }
  if (author) {
    const [a] = await sql<{ id: string }[]>`
      insert into authors (name, sort_name, norm_name)
      values (${author}, ${author.split(' ').pop()!}, ${author.toLowerCase()})
      on conflict (norm_name) do update set name = excluded.name returning id`;
    await sql`insert into book_authors (book_id, author_id, position) values (${b!.id}, ${a!.id}, 0)`;
  }
  if (shared) await shareBook((as === 'owner' ? owner : other).ctx, b!.id);
  return b!.id;
}

let sharedShelf: string;

beforeAll(async () => {
  await startWorld('lists');
  await resetWithThree();
  await shareBook(owner.ctx, library.book);
  const ebb = await book('owner', 'Ebbtide', 'Ann Winter', {
    series: ['The Harbour', 2],
    shared: true,
    daysAgo: 3,
  });
  await book('owner', 'The Zenith', 'Bert Adams', { series: ['the harbour ', 1], daysAgo: 1 });
  await book('owner', 'appendix', 'Ann Winter', { series: ['The Harbour', null], daysAgo: 9 });
  await book('owner', 'Élan', null, { formats: ['pdf'], daysAgo: 5 });
  await book('owner', '1984 and after', 'Cher', { formats: ['mp3'], shared: true, daysAgo: 7 });
  const tide = await book('other', 'Tideline', 'Ann Winter', {
    formats: ['epub', 'mp3'],
    series: ['Alderney', 1],
    shared: true,
    daysAgo: 4,
  });
  await book('other', 'Zenith', 'Bert Adams', { formats: ['pdf', 'epub'], daysAgo: 2 });
  // Two books of one name are always in the same order.
  await book('owner', 'Twice', 'Ann Winter', { daysAgo: 6 });
  await book('owner', 'Twice', 'Ann Winter', { daysAgo: 6, shared: true });

  // A file that only the person who added it sees, with a read-along to it.
  const [theirs] = await ctx.sql<{ id: string }[]>`
    insert into editions (book_id, kind, format, title, content_hash, duration_ms, added_by)
    values (${library.book}, 'audiobook', 'mp3', 'Theirs', ${randomUUID()}, 1000, ${ids.other}) returning id`;
  await putAlignment(other.ctx, theirs!.id, {
    ebookEditionId: library.ebook,
    granularity: 'paragraph',
    coverage: 1,
    spans: [{ href: 'c1.xhtml', para: 0, startMs: 0, endMs: 500 }],
    provenance: { madeBy: 'owner' },
  });

  sharedShelf = (await asOther('POST', '/shelves', { name: 'For all of us', shared: true })).id;
  for (const id of [ebb, tide, library.book])
    await asOther('POST', `/shelves/${sharedShelf}/books`, { bookId: id });
  // The catalog tells when a book came only to the millisecond: no two came in the same one.
  await ctx.sql`with o as (select id, row_number() over (order by created_at, id) as n from books)
    update books b set created_at = date_trunc('day', created_at) + n * interval '1 ms',
      shared_at = date_trunc('day', shared_at) + n * interval '1 ms' from o where o.id = b.id`;
});
afterAll(stopWorld);

/** Someone's catalog, and the lists in it. */
async function listsOf(as: As) {
  const catalog: LibraryCatalog = await as('GET', '/library/catalog');
  const me = await as('GET', '/me');
  return { catalog, lists: libraryLists(catalog, { id: me.user.id, name: me.user.name }) };
}
const search = (query: object) => new URLSearchParams(query as Record<string, string>).toString();
const byId = <T extends { id: string }>(items: readonly T[]) =>
  [...items].sort((a, b) => (a.id < b.id ? -1 : 1));

/** Every place, each with a few ways to narrow it. */
function queries(catalog: LibraryCatalog): BookLettersQuery[] {
  const places: BookLettersQuery[] = [
    {},
    { whose: 'mine' },
    { whose: 'shared' },
    ...Object.values(ids).map((sharedBy) => ({ sharedBy })),
    ...catalog.shelves.map((s) => ({ shelf: s.id })),
    { shelf: otherLibrary.shelf },
    { shelf: thirdLibrary.shelf, whose: 'shared' },
    ...[...new Set(catalog.books.flatMap((b) => b.authors.map((a) => a.id)))].map((author) => ({
      author,
    })),
    { author: randomUUID() },
    { series: 'the harbour' },
    { series: ' THE HARBOUR' },
    { series: 'Harbour' },
  ];
  const narrow: BookLettersQuery[] = [
    {},
    { has: 'pdf' },
    { has: 'ebook,audiobook' },
    { has: 'readalong' },
    { has: 'audiobook', lacks: 'ebook' },
    { lacks: 'pdf,readalong' },
    { audience: 'everyone' },
    { audience: 'private' },
  ];
  return places.flatMap((p) => narrow.map((n) => ({ ...p, ...n })));
}

describe.each(Object.keys(PEOPLE) as (keyof typeof PEOPLE)[])('for %s', (name) => {
  const as = PEOPLE[name];

  it.each([undefined, 'title', 'author', 'added', 'opened'] as const)(
    'every list has the server’s books, by %s',
    { timeout: 60_000 },
    async (sort) => {
      const { catalog, lists } = await listsOf(as);
      // (When they were opened isn't in the catalog: here it is what the server's order says.)
      const opened: BooksResponse = await as('GET', '/books?limit=500&sort=opened');
      const places = opened.items.filter((b) => b.progress).map((b) => b.id);
      const openedAt = (id: string) => {
        const i = places.indexOf(id);
        return i < 0 ? undefined : places.length - i;
      };
      let shown = 0;
      for (const place of queries(catalog)) {
        const query = { ...place, ...(sort ? { sort } : {}) };
        const what = JSON.stringify(query);
        const theirs: BooksResponse = await as('GET', `/books?limit=500&${search(query)}`);
        const letters: BookLettersResponse = await as('GET', `/library/letters?${search(query)}`);
        const { items, ...rest } = lists.list(query, openedAt);
        expect(
          items.map((b) => b.title),
          what,
        ).toEqual(theirs.items.map((b) => b.title));
        expect(
          items.map((b) => b.id),
          what,
        ).toEqual(theirs.items.map((b) => b.id));
        expect(rest, what).toEqual(letters);
        shown += items.length;
      }
      expect(shown).toBeGreaterThan(50);
    },
  );

  it('authors, series, shelves and the front page are the server’s', async () => {
    const { catalog, lists } = await listsOf(as);
    const authors: AuthorsResponse = await as('GET', '/authors');
    // (By last name, where the server goes by how its files write them.)
    expect(byId(lists.authors().items)).toEqual(byId(authors.items));
    const series: SeriesResponse = await as('GET', '/series');
    const key = (s: { name: string; bookCount: number }) => [s.name.toLowerCase(), s.bookCount];
    expect(lists.series().map(key)).toEqual(series.items.map(key));
    const shelves: ShelvesResponse = await as('GET', '/shelves');
    const mine = lists.shelves();
    expect(mine.items).toMatchObject(shelves.items);
    expect(mine.shared).toMatchObject(shelves.shared!);
    expect(mine.items.length + mine.shared!.length).toBe(catalog.shelves.length);
    const home: LibraryHome = await as('GET', '/library/home');
    const { recentlyAdded, ...rest } = lists.home();
    expect(home).toMatchObject(rest);
    expect(recentlyAdded.map((b) => b.id)).toEqual(home.recentlyAdded.map((b) => b.id));
  });
});

describe('a search without the server', () => {
  const PARTS: SearchedPart[] = [
    {},
    { whose: 'mine' },
    { whose: 'shared' },
    { has: 'pdf' },
    { lacks: 'audiobook' },
    { audience: 'private' },
  ];

  it.each(Object.keys(PEOPLE) as (keyof typeof PEOPLE)[])(
    'finds what the server finds by a name, in the same part of the library, for %s',
    { timeout: 60_000 },
    async (who) => {
      const as = PEOPLE[who];
      const { catalog, lists } = await listsOf(as);
      const names = catalog.books.flatMap((b) => [
        b.title,
        ...b.authors.map((a) => a.name),
        ...(b.series ? [b.series.name] : []),
      ]);
      const parts = [...PARTS, ...catalog.shelves.map((s) => ({ shelf: s.id }))];
      let found = 0;
      for (const q of new Set(names.map((n) => n.trim())))
        for (const part of parts) {
          const what = JSON.stringify({ q, ...part });
          const theirs: SearchResult = await as('GET', `/search?${search({ q, ...part })}`);
          const here = lists.search(q, part);
          const has = (name: string) => name.toLowerCase().includes(q.toLowerCase());
          // (The server also finds what only looks like it.)
          const sure = theirs.books.filter((b) =>
            [b.title, ...b.authors.map((a) => a.name), b.series?.name ?? ''].some(has),
          );
          const ids = here.books.map((b) => b.id);
          expect(ids, what).toEqual(expect.arrayContaining(sure.map((b) => b.id)));
          expect(
            theirs.books.map((b) => b.id),
            what,
          ).toEqual(expect.arrayContaining(ids));
          // (Two ways of writing one series can come out as either.)
          const key = (s: Series) => [s.name.toLowerCase(), s.bookCount];
          expect(here.series.map(key), what).toEqual(
            (theirs.series ?? []).filter((s) => has(s.name)).map(key),
          );
          found += ids.length;
        }
      expect(found).toBeGreaterThan(20);
    },
  );

  it('takes the words in any order, and as people type them', async () => {
    const { lists } = await listsOf(asOwner);
    const titles = (q: string, part?: SearchedPart) =>
      lists.search(q, part).books.map((b) => b.title);
    expect(titles('elan')).toEqual(['Élan']);
    expect(titles('  ZEN adams ')).toEqual(['The Zenith']);
    expect(titles('adams, bert')).toEqual(['The Zenith']);
    // A word from its series, and one from its author.
    expect(titles('harbour winter').sort()).toEqual(['Ebbtide', 'appendix']);
    expect(titles('harbour winter', { audience: 'everyone' })).toEqual(['Ebbtide']);
    expect(titles('zenith nobody')).toEqual([]);
    for (const nothing of ['', '  ', ' . ']) expect(titles(nothing)).toEqual([]);
  });

  it('puts the titles that begin with it first, then the others that have it', () => {
    const one = (title: string, more: Partial<CatalogBook> = {}) =>
      ({ id: title, title, sortTitle: title.replace(/^The /, ''), authors: [], ...more }) as never;
    const lists = libraryLists(
      {
        books: [
          one('A dark sea'),
          one('Harbour lights', { authors: [{ id: 'a', name: 'Sea Dark' }] }),
          one('Sea-Dark'),
          one('The Sea dark'),
          one('Zebra', { series: { name: 'Dark Sea' } }),
        ],
        shelves: [],
      } as never,
      { id: 'me', name: 'Me' },
    );
    const found = lists.search('sea dark');
    expect(found.books.map((b) => b.title)).toEqual([
      'Sea-Dark',
      'The Sea dark',
      'A dark sea',
      'Harbour lights',
      'Zebra',
    ]);
    expect(found.series).toEqual([{ name: 'Dark Sea', bookCount: 1 }]);
  });
});

describe('the place in a book', () => {
  /** A file of a book, with how far each has got in it, and when. (The book's own unless `by` added it.) */
  const file = async (
    bookId: string,
    { by, hidden, extent = 'full' }: { by?: 'other'; hidden?: boolean; extent?: string },
    places: Partial<Record<keyof typeof PEOPLE, [fraction: number, minute: number]>>,
  ) => {
    const { sql } = ctx;
    const [e] = await sql<{ id: string }[]>`
      insert into editions (book_id, kind, format, title, content_hash, extent, added_by, shared_at, hidden_at)
      values (${bookId}, 'ebook', 'epub', ${extent}, ${randomUUID()}, ${extent}, ${by ? ids[by] : null},
        ${by ? new Date() : null}, ${hidden ? new Date() : null}) returning id`;
    for (const [who, [fraction, minute]] of Object.entries(places))
      await sql`insert into progress (user_id, edition_id, locator, fraction, label, updated_at)
        values (${ids[who as keyof typeof PEOPLE]}, ${e!.id}, '{}', ${fraction}, ${`${extent} ${minute}`},
          ${new Date(Date.UTC(2026, 11, 24, 10, minute))})`;
  };

  it('is the server’s, from the editions with the places in them', async () => {
    const make = (title: string) => book('owner', title, null, { formats: [] });
    const everyone = (fraction: number, minute: number) => ({
      owner: [fraction, minute] as [number, number],
      other: [fraction, minute] as [number, number],
    });
    const withCompanion = await make('With a companion');
    await file(withCompanion, {}, everyone(0.3, 1));
    await file(withCompanion, { extent: 'companion' }, everyone(1, 20));
    const notBegun = await make('Only its excerpt was begun');
    await file(notBegun, {}, {});
    await file(notBegun, { extent: 'excerpt' }, everyone(0.4, 21));
    const nothingElse = await make('Nothing but an excerpt and an adaptation');
    await file(nothingElse, { extent: 'excerpt' }, everyone(0.2, 3));
    await file(nothingElse, { extent: 'adaptation' }, everyone(0.5, 2));
    const finished = await make('Finished before, in another file');
    await file(finished, {}, everyone(0.996, 4));
    await file(finished, {}, everyone(0.1, 5));
    // The owner hid another person's file: it is still that person's book, and nobody else's.
    const hidden = await make('With a hidden file of someone else');
    await file(hidden, {}, everyone(0.6, 6));
    await file(hidden, { by: 'other', hidden: true }, everyone(1, 22));
    // Only the owner sees the full text: for others the excerpt is the book.
    const ownText = await make('With a full text that the owner keeps');
    await file(ownText, { hidden: true }, everyone(0.7, 7));
    await file(ownText, { extent: 'excerpt' }, everyone(0.8, 23));

    const books = [withCompanion, notBegun, nothingElse, finished, hidden, ownText];
    for (const id of books) await shareBook(owner.ctx, id);

    const seen: Record<string, (string | undefined)[]> = {};
    for (const [name, as] of Object.entries(PEOPLE)) {
      const all: BooksResponse = await as('GET', '/books?limit=500');
      const home: LibraryHome = await as('GET', '/library/home');
      const going: [string, string][] = [];
      for (const summary of all.items) {
        const detail: BookDetail = await as('GET', `/books/${summary.id}`);
        const place = placeInBook(detail.editions);
        const { finished, ...progress } = place ?? { finished: false };
        expect(place ? progress : undefined, `${name}: ${summary.title}`).toEqual(summary.progress);
        if (place && !finished) going.push([place.updatedAt, summary.id]);
      }
      going.sort(([a], [b]) => (a < b ? 1 : -1));
      expect(home.continue.map((b) => b.id)).toEqual(going.map(([, id]) => id));
      seen[name] = books.map((id) => all.items.find((b) => b.id === id)!.progress?.label);
    }
    expect(seen).toEqual({
      owner: ['full 1', undefined, 'excerpt 3', 'full 5', 'full 6', 'full 7'],
      other: ['full 1', undefined, 'excerpt 3', 'full 5', 'full 22', 'excerpt 23'],
      third: Array.from({ length: 6 }),
    });
  });
});

it('names are in the order people look for them', () => {
  const author = (name: string) => ({ id: name, name });
  const book = (name: string, series: string) =>
    ({ id: name, title: name, authors: [author(name)], series: { name: series } }) as never;
  const lists = libraryLists(
    {
      books: [
        book('Émile Zola', 'The Tide'),
        book('Cher', 'an Island'),
        book('Ursula de Ruiter', 'Émigrés'),
        book('Ann Ćosić', 'Zeal'),
        book('Bo Cosic', 'eel'),
      ],
      shelves: [],
    },
    { id: 'me', name: 'Me' },
  );
  expect(lists.authors().items.map((a) => a.name)).toEqual([
    'Cher',
    'Ann Ćosić',
    'Bo Cosic',
    'Ursula de Ruiter',
    'Émile Zola',
  ]);
  expect(lists.series().map((s) => s.name)).toEqual([
    'eel',
    'Émigrés',
    'an Island',
    'The Tide',
    'Zeal',
  ]);
});
