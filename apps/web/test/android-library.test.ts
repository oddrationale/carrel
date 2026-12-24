/**
 * What the Android app's library screens work out themselves: which books to go on with, of when the library is, and
 * how a list stays where it is when books come and go.
 */
import type { BookDetail, BookSummary, CatalogBook, Edition } from '@carrel/client';
import { describe, expect, it } from 'vite-plus/test';
import { asOf, booksToContinue, offsetAfter, placesHere } from '../../mobile/src/offline/library';

const time = (minute: number) => new Date(Date.UTC(2026, 11, 24, 10, minute)).toISOString();
const place = (minute: number, fraction = 0.3) => ({
  kind: 'ebook' as const,
  fraction,
  label: `At ${minute}`,
  updatedAt: time(minute),
});
const book = (id: string) => ({ id, title: id }) as CatalogBook;
const named = (id: string, minute: number, fraction?: number) =>
  ({ ...book(id), progress: place(minute, fraction) }) as BookSummary;
type Place = ReturnType<typeof place> & Pick<Edition, 'extent'>;
const phoneWith = (books: Record<string, (Place | undefined)[]>) => {
  const all = Object.entries(books).map(
    ([id, places]) =>
      ({
        id,
        editions: places.map((p) => ({ progress: p, kind: 'ebook', extent: p?.extent })),
      }) as never,
  );
  return { downloads: { books: () => all }, withPlaces: (b: BookDetail) => b } as never;
};

describe('the books to go on with', () => {
  const library = ['a', 'b', 'c', 'd'].map(book);
  const lines = (books: BookSummary[]) => books.map((b) => `${b.id} ${b.progress!.label}`);

  it('are those on the phone when the server says nothing', () => {
    const here = placesHere(phoneWith({ a: [place(1)], b: [place(5), place(3)], c: [] }));
    expect(lines(booksToContinue(library, undefined, here))).toEqual(['b At 5', 'a At 1']);
  });

  it('go by the book itself, not by an excerpt or companion of it', () => {
    const but = (extent: 'full' | 'companion' | 'excerpt', p: ReturnType<typeof place>) => ({
      ...p,
      extent,
    });
    const phone = phoneWith({
      a: [place(1), but('companion', place(9, 1))],
      b: [but('full', place(2)), but('excerpt', place(8))],
      // Not begun, though what goes with it is.
      c: [undefined, but('companion', place(7))],
      // There is nothing else of this one.
      d: [but('excerpt', place(3))],
    });
    expect(lines(booksToContinue(library, undefined, placesHere(phone)))).toEqual([
      'd At 3',
      'b At 2',
      'a At 1',
    ]);
  });

  it('go by the newer place, wherever it is from', () => {
    const here = placesHere(phoneWith({ a: [place(4)], b: [place(5)] }));
    const theirs = [named('b', 9), named('d', 6), named('a', 2)];
    expect(lines(booksToContinue(library, theirs, here))).toEqual(['b At 9', 'd At 6', 'a At 4']);
  });

  it('leave out finished ones, in any edition, and those that aren’t in the library', () => {
    const here = placesHere(
      phoneWith({ a: [place(8, 1), place(9, 0.1)], b: [place(5, 0.996)], gone: [place(7)] }),
    );
    const theirs = [named('b', 4), named('c', 3), named('other', 9)];
    expect(lines(booksToContinue(library, theirs, here))).toEqual(['c At 3']);
  });
});

it('says of when the library is', () => {
  const now = new Date(2026, 11, 24, 10, 12).getTime();
  expect(asOf(now, now)).toMatch(/^10:12\sAM$/);
  expect(asOf(new Date(2026, 11, 23, 22, 5).getTime(), now)).toMatch(/^yesterday, 10:05\sPM$/);
  expect(asOf(new Date(2026, 11, 5).getTime(), now)).toBe('December 5');
  // (A phone's clock can be set back.)
  expect(asOf(now + 3_600_000, now)).toMatch(/^11:12\sAM$/);
});

describe('a list that changes above what is on screen', () => {
  const items = (text: string) => text.split('').map((id) => ({ id }));
  const at = (offset: number, columns = 1) => ({ offset, row: 100, columns });

  it('stays where it is', () => {
    // C and what follows is at the top of the screen, a little scrolled past.
    expect(offsetAfter(items('ABCDEF'), items('ABxCDEF'), at(230))).toBe(330);
    expect(offsetAfter(items('ABCDEF'), items('CDEF'), at(230))).toBe(30);
    expect(offsetAfter(items('ABCDEF'), items('ABCDxEF'), at(230))).toBe(230);
    // It is gone itself: then what came after it.
    expect(offsetAfter(items('ABCDEF'), items('xyABDEF'), at(230))).toBe(330);
  });

  it('goes by rows when there are several beside each other', () => {
    expect(offsetAfter(items('ABCDEFGHI'), items('xABCDEFGHI'), at(130, 3))).toBe(130);
    expect(offsetAfter(items('ABCDEFGHI'), items('xyzABCDEFGHI'), at(130, 3))).toBe(230);
  });

  it('shows what is new at its very top, and is left alone when nothing of it is known', () => {
    expect(offsetAfter(items('ABC'), items('xABC'), at(20))).toBe(20);
    expect(offsetAfter(items('ABC'), items('xyz'), at(130))).toBe(130);
    expect(offsetAfter([undefined, undefined], items('AB'), at(130))).toBe(130);
  });
});
