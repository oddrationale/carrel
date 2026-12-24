/**
 * Series in lists, as a filter and in search: for two people, one with private volumes. A series is known by its name,
 * and only the books a person can see are counted or named.
 */
import type { BooksResponse, LibraryHome, SearchResult, SeriesResponse } from '@carrel/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vite-plus/test';
import { shareBook } from '../src/services/sharing.js';
import {
  asOther,
  asOwner,
  ctx,
  library,
  owner,
  resetWithThree,
  startWorld,
  stopWorld,
} from './access-world.js';

beforeAll(() => startWorld('series'));
afterAll(stopWorld);
beforeEach(resetWithThree);

type As = typeof asOwner;

/** A further book of the owner's, as a volume of a series. */
async function volume(
  title: string,
  series: string,
  index: number | null,
  { shared = false } = {},
): Promise<string> {
  const [b] = await ctx.sql<{ id: string }[]>`
    insert into books (owner_id, title, sort_title, norm_title, norm_author, folder, cover_color, series_name, series_index)
    select owner_id, ${title}, ${title}, ${title.toLowerCase()}, norm_author, ${`series/${title}`}, cover_color, ${series}, ${index}
    from books where id = ${library.book}::uuid returning id`;
  // (A book is shared only when others would find something to open in it.)
  await ctx.sql`insert into editions (book_id, kind, format, title, content_hash)
    values (${b!.id}::uuid, 'ebook', 'epub', ${title}, ${title})`;
  if (shared) await shareBook(owner.ctx, b!.id);
  return b!.id;
}

const series = async (as: As) => ((await as('GET', '/series')) as SeriesResponse).items;
const titles = async (as: As, query: string) =>
  ((await as('GET', `/books?limit=500&${query}`)) as BooksResponse).items.map((b) => b.title);

/** The series of the books that a test makes. */
beforeEach(async () => {
  await ctx.sql`update books set series_name = null, series_index = null`;
  await volume('Ebbtide', 'The Harbour', 2, { shared: true });
  await volume('Zenith', 'the harbour ', 1);
  await volume('Appendix', 'The Harbour', null);
  await volume('Between', 'The Harbour', 1.5, { shared: true });
  await volume('Alone', 'Alderney', 1);
});

describe('series', () => {
  it('are listed by name, counting what the person can see', async () => {
    expect(await series(asOwner)).toEqual([
      { name: 'Alderney', bookCount: 1 },
      // (However the name is capitalized, it is one series. "The" doesn't sort it.)
      { name: expect.stringMatching(/^the harbour$/i), bookCount: 4 },
    ]);
    expect(await series(asOther)).toEqual([{ name: 'The Harbour', bookCount: 2 }]);
  });

  it('give their books in order, and only those', async () => {
    const harbour = 'series=the%20harbour';
    expect(await titles(asOwner, harbour)).toEqual(['Zenith', 'Between', 'Ebbtide', 'Appendix']);
    expect(await titles(asOther, harbour)).toEqual(['Between', 'Ebbtide']);
    // Another order, when asked for, and narrowed like any list.
    expect(await titles(asOwner, `${harbour}&sort=title`)).toEqual([
      'Appendix',
      'Between',
      'Ebbtide',
      'Zenith',
    ]);
    expect(await titles(asOwner, `${harbour}&audience=private`)).toEqual(['Zenith', 'Appendix']);
    expect(await titles(asOwner, 'series=Harbour')).toEqual([]);
    const list: BooksResponse = await asOwner('GET', `/books?${harbour}`);
    expect(list.items.map((b) => b.series?.index)).toEqual([1, 1.5, 2, undefined]);
  });

  it('are on every summary, and the home says whether there are any', async () => {
    expect(((await asOwner('GET', '/library/home')) as LibraryHome).hasSeries).toBe(true);
    expect(((await asOther('GET', '/library/home')) as LibraryHome).hasSeries).toBe(true);
    expect(((await asOther('GET', '/books?limit=500')) as BooksResponse).items).toContainEqual(
      expect.objectContaining({ title: 'Ebbtide', series: { name: 'The Harbour', index: 2 } }),
    );
    await ctx.sql`update books set series_name = null where shared_at is not null`;
    expect(((await asOther('GET', '/library/home')) as LibraryHome).hasSeries).toBe(false);
    expect(await series(asOther)).toEqual([]);
  });

  it('are found by name, with all of their books', async () => {
    const found = async (as: As, query: string) =>
      (await as('GET', `/search?q=${query}`)) as SearchResult;
    const mine = await found(asOwner, 'harbour');
    expect(mine.series).toEqual([{ name: expect.stringMatching(/harbour/i), bookCount: 4 }]);
    expect(mine.books.map((b) => b.title).sort()).toEqual([
      'Appendix',
      'Between',
      'Ebbtide',
      'Zenith',
    ]);
    expect((await found(asOther, 'harbour')).series).toEqual([
      { name: 'The Harbour', bookCount: 2 },
    ]);
    // Within part of the library: the series that has a book there, still with all of it.
    expect((await found(asOwner, 'harbour&audience=private')).series?.[0]!.bookCount).toBe(4);
    // A private series isn't named to anyone else.
    expect((await found(asOther, 'alderney')).series).toBeUndefined();
    expect((await found(asOther, 'alderney')).books).toEqual([]);
    expect(await titles(asOwner, 'q=alderney')).toEqual(['Alone']);
  });

  it('can be kept in a saved view', async () => {
    const view = await asOwner('POST', '/views', {
      name: 'Harbour',
      filters: { series: 'The Harbour', audience: 'private' },
    });
    expect((await asOwner('GET', '/views')).items).toContainEqual(view);
  });
});
