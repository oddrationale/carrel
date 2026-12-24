import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { atOf, offsetInLayout, offsetOf } from '../../mobile/src/offline/library';
import { TOP, type LibraryView } from '../../mobile/src/offline/library-view';
import { openPhone } from '../../mobile/src/offline/phone';
import { SmallFile } from '../../mobile/src/offline/small-file';
import { folderDisk, type FolderDisk } from './folder-disk';

/** The Android app opens where each person left their library, and nothing about that may ever go wrong for them. */
let disk: FolderDisk;
const ada = '00000000-0000-4000-8000-000000000001';
const sam = '00000000-0000-4000-8000-000000000002';
const shelf = '00000000-0000-4000-8000-000000000030';
const phoneOf = (userId: string | null, before: Partial<LibraryView> = {}) =>
  openPhone({ disk, userId, viewBefore: () => before });
const kept = () => disk.all().filter((f) => f.startsWith('view/'));

beforeEach(() => {
  vi.useFakeTimers();
  disk = folderDisk();
});
afterEach(() => {
  vi.useRealTimers();
  disk.end();
});

describe('how someone looks at their library', () => {
  it('begins on the front page, and stays where it was left', () => {
    const first = phoneOf(ada);
    expect(first.view.now).toMatchObject({ search: {}, at: TOP, layout: 'gallery', sort: 'title' });
    first.view.set({ search: { shelf, has: 'ebook', by: undefined }, layout: 'list' });
    first.view.set({ sort: 'added', others: true, folded: ['mine'] });
    first.view.scrolled({ y: 1234, inBooks: true });
    first.close();

    expect(phoneOf(ada).view.now).toEqual({
      search: { shelf, has: 'ebook' },
      at: { y: 1234, inBooks: true },
      layout: 'list',
      sort: 'added',
      others: true,
      folded: ['mine'],
      opened: [],
      visit: 0,
    });
  });

  it('is each person’s own, and goes when they sign out', () => {
    const first = phoneOf(ada);
    first.view.set({ search: { q: 'something of Ada’s' } });
    first.close();
    const second = phoneOf(sam);
    expect(second.view.now.search).toEqual({});
    second.view.set({ layout: 'list' });
    second.view.flush();
    expect(new Set(kept().map((f) => f.split('/')[1]))).toEqual(new Set([ada, sam]));
    expect(second.removeOthers()).toBe(true);
    expect(kept().every((f) => f.startsWith(`view/${sam}/`))).toBe(true);
    second.close();
    expect(phoneOf(ada).view.now.search).toEqual({});
  });

  it('is kept a moment later, not with every move, and tells only of what shows', async () => {
    const { view } = phoneOf(ada);
    let told = 0;
    const off = view.subscribe(() => told++);
    const { search } = view.now;
    for (let y = 1; y <= 50; y++) view.scrolled({ y, inBooks: false });
    expect(told).toBe(0);
    // (The same object: a screen compares it.)
    expect(view.now.search).toBe(search);
    expect(kept()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(kept()).toHaveLength(1);
    view.set({ layout: 'list' });
    expect(told).toBe(1);
    off();
    view.set({ layout: 'gallery' });
    expect(told).toBe(1);
  });

  it('says when one is put somewhere, but not for a filter or a finger', () => {
    const { view } = phoneOf(ada);
    view.set({ search: { shelf }, at: { y: 90, inBooks: true } });
    expect(view.now).toMatchObject({ visit: 1, at: { y: 90 } });
    view.set({ search: { shelf, has: 'pdf' } });
    view.scrolled({ y: 95, inBooks: true });
    expect(view.now).toMatchObject({ visit: 1, at: { y: 95 } });
  });

  it('takes over the layout and order that were kept for everyone together, until there is an own one', () => {
    const before = { layout: 'list', sort: 'opened' } as const;
    const first = phoneOf(ada, before);
    expect(first.view.now).toMatchObject(before);
    first.view.set({ sort: 'author' });
    first.close();
    expect(phoneOf(ada, { layout: 'gallery', sort: 'title' }).view.now).toMatchObject({
      layout: 'list',
      sort: 'author',
    });
  });

  it('works on without storage', () => {
    disk.full = true;
    const { view, close } = phoneOf(ada);
    view.set({ layout: 'list' });
    view.scrolled({ y: 40, inBooks: true });
    view.flush();
    expect(view.now).toMatchObject({ layout: 'list', at: { y: 40, inBooks: true } });
    close();
    disk.heal();
    disk.unreadable = 'view/';
    expect(phoneOf(ada).view.now).toMatchObject({ search: {}, layout: 'gallery' });
  });

  it('keeps nothing once it is closed, nor for nobody', async () => {
    const first = phoneOf(ada);
    first.close();
    first.view.set({ layout: 'list' });
    phoneOf(null).view.set({ layout: 'list' });
    await vi.advanceTimersByTimeAsync(5000);
    expect(kept()).toEqual([]);
  });

  it('takes only what it knows from a file, whichever version wrote it', () => {
    const write = (value: unknown) => new SmallFile(disk, `view/${ada}/library`).write(value);
    write({
      search: { shelf: 7, has: 'ebook,scroll', whose: 'theirs', add: shelf, view: 'authors' },
      at: { y: 'far', inBooks: true },
      layout: 'shelf',
      sort: 'size',
      others: 'yes',
      folded: [1, 'mine'],
      opened: 'all',
    });
    expect(phoneOf(ada).view.now).toEqual({
      search: { has: 'ebook' },
      at: TOP,
      layout: 'gallery',
      sort: 'title',
      others: false,
      folded: ['mine'],
      opened: [],
      visit: 0,
    });
    write({ search: null, at: null });
    expect(phoneOf(ada).view.now).toMatchObject({ search: {}, at: TOP });
  });
});

describe('how far down', () => {
  it('is measured from the first book, so what is above can have another height', () => {
    expect(atOf(500, 300)).toEqual({ y: 200, inBooks: true });
    expect(offsetOf({ y: 200, inBooks: true }, 900)).toBe(1100);
  });

  it('is measured from the top above the books, and never lands among them', () => {
    expect(atOf(120, 300)).toEqual({ y: 120, inBooks: false });
    expect(offsetOf({ y: 120, inBooks: false }, 300)).toBe(120);
    expect(offsetOf({ y: 280, inBooks: false }, 100)).toBe(100);
    // (Pulled down past the top.)
    expect(atOf(-30, 300)).toEqual(TOP);
  });

  it('keeps the same books at the top when the layout changes', () => {
    const covers = { row: 250, columns: 3 };
    const list = { row: 80, columns: 1 };
    // The eleventh row of covers begins with book 30.
    expect(offsetInLayout(2600, covers, list)).toBe(30 * 80);
    // Book 31 is in the eleventh row.
    expect(offsetInLayout(31 * 80, list, covers)).toBe(10 * 250);
    expect(offsetInLayout(0, covers, list)).toBe(0);
  });
});
