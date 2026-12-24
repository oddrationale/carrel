import {
  filterChips,
  filterQuery,
  hasTwoLibraries,
  isFiltered,
  isFrontPage,
  placeName,
  placeOf,
  unfiltered,
  withWish,
  type Shelf,
} from '@carrel/client';
import { describe, expect, it } from 'vite-plus/test';

/** What the web app and the Android app say about where one is in the library, and what narrows it. */
const shelfOf = (id: string, shared: boolean): Shelf => ({ id, name: id, bookCount: 1, shared });
const shelves = { own: [shelfOf('a1', false)], shared: [shelfOf('b2', true)] };

describe('places', () => {
  it('knows the library a shelf is in', () => {
    expect(placeOf({}, shelves)).toEqual({ kind: 'all' });
    expect(placeOf({ whose: 'mine' }, shelves)).toEqual({ kind: 'mine' });
    expect(placeOf({ shelf: 'A1' }, shelves)).toEqual({
      kind: 'shelf',
      id: 'a1',
      library: 'mine',
    });
    expect(placeName(placeOf({ shelf: 'b2' }, shelves), true)).toBe('Shared library');
    // (Gone, or not known yet.)
    expect(placeOf({ shelf: 'c3' }, shelves)).toMatchObject({ kind: 'shelf', library: undefined });
  });

  it('has one library while there is nobody to share with', () => {
    expect(hasTwoLibraries({ hasOtherPeople: false, sharing: [] }, { shared: [] })).toBe(false);
    expect(hasTwoLibraries(undefined, undefined)).toBe(false);
    expect(hasTwoLibraries({ hasOtherPeople: true, sharing: undefined }, undefined)).toBe(true);
    expect(hasTwoLibraries(undefined, { shared: shelves.shared })).toBe(true);
    expect(placeName({ kind: 'mine' }, false)).toBe('Library');
  });
});

describe('filters', () => {
  it('has a format or lacks it, never both', () => {
    const has = withWish({ shelf: 'a1' }, 'ebook', 'has');
    expect(has).toMatchObject({ shelf: 'a1', has: 'ebook' });
    const lacks = withWish(has, 'ebook', 'lacks');
    expect(lacks).toMatchObject({ has: undefined, lacks: 'ebook' });
    expect(isFiltered(lacks)).toBe(true);
    expect(isFiltered(withWish(lacks, 'ebook', 'any'))).toBe(false);
  });

  it('leaves the place when all are cleared', () => {
    const cleared = unfiltered({ shelf: 'a1', has: 'pdf', by: 'me', audience: 'private' });
    expect(isFiltered(cleared)).toBe(false);
    expect(cleared.shelf).toBe('a1');
    expect(isFrontPage(cleared)).toBe(false);
  });

  it('asks for one’s own as “mine”, and among the shared ones for what one shares', () => {
    expect(filterQuery({ by: 'me' }, 'me')).toEqual({ whose: 'mine' });
    expect(filterQuery({ by: 'me' }, 'me', 'shared')).toEqual({ sharedBy: 'me' });
    expect(filterQuery({ by: 'sam', lacks: 'pdf' }, 'me')).toEqual({
      sharedBy: 'sam',
      lacks: 'pdf',
    });
  });

  it('shows each one, with the view without it', () => {
    const search = { has: 'ebook', lacks: 'pdf', by: 'sam' };
    const chips = filterChips(search, 'me', [{ id: 'sam', name: 'Sam', bookCount: 2 }]);
    expect(chips.map((c) => c.label)).toEqual(['Ebook', 'No PDF', 'Added by Sam']);
    expect(chips[2]!.without).toEqual({ ...search, by: undefined });
    // (The shared library shows its people by itself.)
    expect(filterChips({ whose: 'shared', by: 'sam' }, 'me', undefined)).toEqual([]);
  });
});
