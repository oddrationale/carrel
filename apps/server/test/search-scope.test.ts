/**
 * Searching one shelf, or one's own or the shared books, and putting several books on a shelf at once: for
 * three people who each have a library of their own. Narrowing never shows more than a person could see.
 */
import { randomUUID } from 'node:crypto';
import { SHELF_ADD_MAX, type BooksResponse, type SearchResult } from '@carrel/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vite-plus/test';
import { shareBook, stopSharingBook } from '../src/services/sharing.js';
import {
  asOther,
  asOwner,
  asThird,
  ctx,
  library,
  other,
  otherLibrary,
  owner,
  resetWithThree,
  startWorld,
  stopWorld,
  thirdLibrary,
} from './access-world.js';

beforeAll(() => startWorld('scope'));
afterAll(stopWorld);

/** Pip's, in the shared library, with the owner's shared book and one of Pip's own shared ones on it. */
let shared: string;

beforeEach(async () => {
  await resetWithThree();
  await shareBook(owner.ctx, library.book);
  await shareBook(other.ctx, otherLibrary.other);
  shared = (await asOther('POST', '/shelves', { name: 'For everyone', shared: true })).id;
  await asOther('POST', `/shelves/${shared}/books`, {
    bookIds: [library.book, otherLibrary.other],
  });
});

/** Every text in these libraries says something of a road, so this finds all that may be found. */
const WORD = 'road';

/** Which books each of the two routes finds: by every count, hit and total it gives. */
async function found(as: typeof asOwner, narrow = '') {
  const all: SearchResult = await as(
    'GET',
    `/search?q=${WORD}&limit=100&passageBooksOffset=0&transcripts=true${narrow}`,
  );
  const books: BooksResponse = await as(
    'GET',
    `/library/search-books?q=${WORD}&transcripts=true${narrow}`,
  );
  const sorted = (ids: string[]) => [...new Set(ids)].sort();
  // What one says it found, the others agree with.
  const inText = sorted(all.passageTotalsByBook.map((t) => t.bookId));
  expect(sorted(all.passages.map((p) => p.bookId))).toEqual(inText);
  expect(sorted(all.passageBooks!.map((b) => b.id))).toEqual(inText);
  expect(all.passages).toHaveLength(all.passageTotalsByBook.reduce((n, t) => n + t.total, 0));
  expect(books.total).toBe(books.items.length);
  expect(sorted(books.items.map((b) => b.id))).toEqual(inText);
  // (By title there is nothing of this word, unless a test gives one.)
  expect(all.books.filter((b) => !inText.includes(b.id))).toEqual([]);
  return inText;
}
const set = (...ids: string[]) => ids.sort();

describe('searching part of what one can see', () => {
  it('finds one’s own and the shared books, and never another person’s own', async () => {
    const mine = [library.book, library.other];
    expect(await found(asOwner)).toEqual(set(...mine, otherLibrary.other));
    expect(await found(asOwner, '&whose=mine')).toEqual(set(...mine));
    expect(await found(asOwner, '&whose=shared')).toEqual(set(library.book, otherLibrary.other));
    const third = [thirdLibrary.book, thirdLibrary.other];
    expect(await found(asThird)).toEqual(set(...third, library.book, otherLibrary.other));
  });

  it('keeps to a shelf, and with `whose` to what is both', async () => {
    await asOwner('POST', `/shelves/${library.shelf}/books`, { bookIds: [library.other] });
    const onMine = await found(asOwner, `&shelf=${library.shelf}`);
    expect(onMine).toContain(library.other);
    expect(onMine.every((id) => [library.book, library.other].includes(id))).toBe(true);
    expect(await found(asOwner, `&shelf=${shared}`)).toEqual(set(library.book, otherLibrary.other));
    expect(await found(asOwner, `&shelf=${shared}&whose=mine`)).toEqual([library.book]);
    // As `GET /books` says of the same.
    for (const narrow of [`shelf=${shared}&whose=mine`, `shelf=${shared}`, 'whose=shared']) {
      const list: BooksResponse = await asOwner('GET', `/books?${narrow}&limit=100`);
      const hits = await found(asOwner, `&${narrow}`);
      expect(hits).toEqual(list.items.map((b) => b.id).sort());
    }
  });

  it('counts passages after narrowing, on every page', async () => {
    const q = `/search?q=${WORD}&shelf=${shared}&limit=1`;
    const first: SearchResult = await asThird('GET', q);
    const total = first.passageTotalsByBook.reduce((n, t) => n + t.total, 0);
    const seen: string[] = [];
    for (let offset = 0; offset < total; offset++) {
      const page: SearchResult = await asThird('GET', `${q}&offset=${offset}`);
      expect(page.passages).toHaveLength(1);
      seen.push(page.passages[0]!.bookId);
    }
    expect([...new Set(seen)].sort()).toEqual(set(library.book, otherLibrary.other));
    const past: SearchResult = await asThird('GET', `${q}&offset=${total}`);
    expect(past.passages).toEqual([]);
  });

  it('answers for another person’s shelf as for one that isn’t there', async () => {
    for (const narrow of [`&shelf=${library.shelf}`, `&shelf=${randomUUID()}`])
      expect(await found(asThird, narrow)).toEqual([]);
    // Titles too: everyone's titles have their mark in them.
    const theirs: SearchResult = await asThird('GET', `/search?q=Zanzibar&shelf=${library.shelf}`);
    expect([theirs.books, theirs.passages, theirs.passageTotalsByBook]).toEqual([[], [], []]);
  });

  it('forgets a book that stopped being shared, on the shared shelf too', async () => {
    await stopSharingBook(owner.ctx, library.book);
    expect(await found(asThird, `&shelf=${shared}`)).toEqual([otherLibrary.other]);
    expect(await found(asThird, '&whose=shared')).toEqual([otherLibrary.other]);
  });

  it('narrows the books found by their titles', async () => {
    const narrowed: SearchResult = await asOwner('GET', `/search?q=Nights&shelf=${shared}`);
    expect(narrowed.books.map((b) => b.id)).toEqual([library.book]);
    const days: SearchResult = await asOwner('GET', '/search?q=Days&whose=shared');
    expect(days.books.map((b) => b.id)).toEqual([otherLibrary.other]);
  });
});

describe('putting several books on a shelf at once', () => {
  const onShelf = async (id: string) =>
    (await ctx.sql`select book_id from shelf_books where shelf_id = ${id}::uuid`)
      .map((r) => r.book_id as string)
      .sort();
  const refused = (work: Promise<unknown>): Promise<string> =>
    work.then(
      () => 'done',
      (e: Error) => e.message,
    );

  it('adds them all, taking doubles and books already there as they are', async () => {
    const own = (await asOwner('POST', '/shelves', { name: 'Mine' })).id;
    await asOwner('POST', `/shelves/${own}/books`, { bookId: library.book });
    await asOwner('POST', `/shelves/${own}/books`, {
      bookIds: [library.book, library.other, library.other.toUpperCase(), otherLibrary.other],
    });
    expect(await onShelf(own)).toEqual(set(library.book, library.other, otherLibrary.other));
  });

  it('adds none when one of one’s own isn’t shared and the shelf is', async () => {
    const before = await onShelf(shared);
    const why = await refused(
      asOwner('POST', `/shelves/${shared}/books`, { bookIds: [library.book, library.other] }),
    );
    expect(why).toMatch(/^409 .*not_shared/);
    expect(await onShelf(shared)).toEqual(before);
  });

  it('adds none when one isn’t there for this person, and says no more than that', async () => {
    const own = (await asThird('POST', '/shelves', { name: 'Mine' })).id;
    for (const id of [library.other, randomUUID()]) {
      const why = await refused(
        asThird('POST', `/shelves/${own}/books`, { bookIds: [thirdLibrary.book, id] }),
      );
      expect(why).toMatch(/^404 /);
      expect(why).not.toContain('Zanzibar');
      expect(await onShelf(own)).toEqual([]);
    }
    // Nor does another person's own shelf take any.
    expect(
      await refused(
        asThird('POST', `/shelves/${library.shelf}/books`, { bookIds: [thirdLibrary.book] }),
      ),
    ).toMatch(/^404 /);
  });

  it('takes one of `bookId` and `bookIds`, and not too many', async () => {
    for (const body of [
      {},
      { bookId: library.book, bookIds: [library.other] },
      { bookIds: [] },
      { bookIds: ['not-a-book'] },
      { bookIds: Array.from({ length: SHELF_ADD_MAX + 1 }, () => randomUUID()) },
    ])
      expect(await refused(asOther('POST', `/shelves/${shared}/books`, body))).toMatch(/^400 /);
  });
});
