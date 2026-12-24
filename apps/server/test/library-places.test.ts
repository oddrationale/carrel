/**
 * Where someone was last in each book, for the lists that a phone makes from its catalog. Only their own places, only
 * in books and files they see at that moment, and the same as every other list says of the book.
 */
import { LibraryPlacesResponse, type LibraryPlace } from '@carrel/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vite-plus/test';
import {
  NAMES,
  app,
  asOther,
  asOwner,
  asThird,
  ctx,
  everything,
  expectNothingOf,
  ids,
  library,
  other,
  otherLibrary,
  resetWithThree,
  settle,
  startWorld,
  stopWorld,
  thirdLibrary,
  type Name,
} from './access-world.js';
import { addTo, gather, place, type Added } from './added-world.js';

beforeAll(() => startWorld('places'));
afterAll(stopWorld);

const AS = { owner: asOwner, other: asOther, third: asThird };

/** Someone's places, held against what the other lists say of every book they see. */
async function placesOf(name: Name): Promise<LibraryPlace[]> {
  const as = AS[name];
  const answer = await as('GET', '/library/places');
  const { items } = LibraryPlacesResponse.strict().parse(answer);
  expect(answer).toEqual({ items });
  const books = (await as('GET', '/books?limit=200&sort=opened')).items;
  expect(
    items.map(({ bookId, kind, fraction, label, updatedAt }) => ({
      bookId,
      progress: { kind, fraction, label, updatedAt },
    })),
    name,
  ).toEqual(
    books.filter((b: any) => b.progress).map((b: any) => ({ bookId: b.id, progress: b.progress })),
  );
  const home = await as('GET', '/library/home');
  expect(
    items.filter((p) => !p.finished).map((p) => p.bookId),
    `${name}, to continue`,
  ).toEqual(home.continue.map((b: any) => b.id));
  expect(home.hasProgress).toBe(items.length > 0);
  return items;
}
const read = (as: typeof asOwner, edition: string, fraction: number) =>
  as('PUT', `/progress/${edition}`, place(edition, fraction));
const inBook = (places: LibraryPlace[], book: string) => places.find((p) => p.bookId === book);
const setShared = async (as: typeof asOwner, book: string, shared: boolean) => {
  await as('PUT', '/books/sharing', { bookIds: [book], shared });
  await settle();
};
/** Whether their place is still kept, whatever they see. */
const kept = async (name: Name, edition: string) =>
  (
    await ctx.sql`select 1 from progress
      where user_id = ${ids[name]}::uuid and edition_id = ${edition}::uuid`
  ).length === 1;

describe('with three libraries of which nothing is shared', () => {
  beforeEach(resetWithThree);

  it('gives each of them their own, and nothing of the others', async () => {
    const libraries = { owner: library, other: otherLibrary, third: thirdLibrary };
    for (const n of NAMES) await read(AS[n], libraries[n].ebook, 0.4);
    for (const n of NAMES) {
      const places = await placesOf(n);
      expect(inBook(places, libraries[n].book)).toMatchObject({
        kind: 'ebook',
        fraction: 0.4,
        finished: false,
      });
      const mine = [libraries[n].book, libraries[n].other];
      for (const p of places) expect(mine).toContain(p.bookId);
      const marks = NAMES.filter((o) => o !== n).map((o) => libraries[o].mark);
      expectNothingOf(await everything(ids[n]), JSON.stringify(places), n, { marks, me: ids[n] });
    }
  });

  it('is for whoever is signed in', async () => {
    expect((await app.request('/api/v1/library/places')).status).toBe(401);
    const res = await app.request('/api/v1/library/places', {
      headers: { authorization: `Bearer ${other.readToken}` },
    });
    expect(await res.json()).toEqual({ items: await placesOf('other') });
  });

  it('leaves out a book in the trash, and has it again when it is restored', async () => {
    await read(asOwner, library.ebook, 0.4);
    const before = await placesOf('owner');
    expect(inBook(before, library.book)).toBeDefined();
    await asOwner('DELETE', `/books/${library.book}`);
    expect(inBook(await placesOf('owner'), library.book)).toBeUndefined();
    await asOwner('POST', `/trash/${library.book}/restore`);
    expect(await placesOf('owner')).toEqual(before);
  });
});

describe('in a book that three people read', () => {
  let had: Added;
  beforeEach(async () => {
    had = await gather();
  });
  const theirs = async (name: Name) => inBook(await placesOf(name), library.book);

  it('is each person’s own', async () => {
    await read(asOther, library.ebook, 0.61);
    await read(asThird, had.audio, 0.91);
    await read(asOwner, had.audio, 0.71);
    expect(await theirs('owner')).toMatchObject({ kind: 'audiobook', fraction: 0.71 });
    expect(await theirs('other')).toMatchObject({ kind: 'ebook', fraction: 0.61 });
    expect(await theirs('third')).toMatchObject({ kind: 'audiobook', fraction: 0.91 });
  });

  it('is gone with a book that isn’t shared any more, and back when it is again', async () => {
    const before = await theirs('third');
    expect(before).toBeDefined();
    await setShared(asOwner, library.book, false);
    expect(await placesOf('third')).toEqual([]);
    // (It isn't lost: they just can't see it.)
    expect(await kept('third', library.ebook)).toBe(true);
    expect(await theirs('owner')).toBeDefined();
    // What the other one added is a book of their own now, with their place in it.
    const others = await placesOf('other');
    expect(others).toHaveLength(1);
    expect(others[0]!.bookId).not.toBe(library.book);
    await setShared(asOwner, library.book, true);
    expect(await theirs('third')).toMatchObject({ kind: 'ebook', fraction: 0.8 });
  });

  it('isn’t in a file that they don’t see any more', async () => {
    await read(asThird, had.audio, 1);
    expect(await theirs('third')).toMatchObject({ kind: 'audiobook', finished: true });
    await asOther('PUT', `/editions/${had.audio}/sharing`, { shared: false });
    // The one before, in a file that everyone has.
    expect(await theirs('third')).toMatchObject({ kind: 'ebook', fraction: 0.8, finished: false });
    expect(await kept('third', had.audio)).toBe(true);
    await asOther('PUT', `/editions/${had.audio}/sharing`, { shared: true });
    // For the book's owner a file they hid isn't part of the book either, though they see that it is there.
    await read(asOwner, library.ebook, 0.2);
    await read(asOwner, had.audio, 1);
    await asOwner('PUT', `/editions/${had.audio}/hiding`, { hidden: true });
    expect(await theirs('owner')).toMatchObject({ kind: 'ebook', fraction: 0.2, finished: false });
    expect(await theirs('third')).toMatchObject({ kind: 'ebook', fraction: 0.8, finished: false });
  });

  it('isn’t the one in a companion or an excerpt, unless there is nothing else', async () => {
    await read(asOther, library.ebook, 0.3);
    await read(asOther, had.draft, 1);
    expect(await theirs('other')).toMatchObject({ fraction: 0.3, finished: false });
    // (The same with the first place anyone has in a book.)
    const days = library.other;
    const excerpt = await addTo(asOwner, days, 'x.epub', 'One chapter', { extent: 'excerpt' });
    await read(asOwner, excerpt, 0.5);
    expect(inBook(await placesOf('owner'), days)).toBeUndefined();
    const all = (await asOwner('GET', `/books/${days}`)).editions;
    for (const e of all) await asOwner('PATCH', `/editions/${e.id}`, { extent: 'excerpt' });
    expect(inBook(await placesOf('owner'), days)).toMatchObject({ fraction: 0.5 });
  });

  it('says that a book is finished also when they go on in another file of it', async () => {
    await read(asThird, library.ebook, 0.994);
    expect((await theirs('third'))!.finished).toBe(false);
    await read(asThird, library.ebook, 0.995);
    await read(asThird, had.audio, 0.1);
    expect(await theirs('third')).toMatchObject({ fraction: 0.1, finished: true });
    // For nobody else.
    expect((await theirs('owner'))!.finished).toBe(false);
  });
});
