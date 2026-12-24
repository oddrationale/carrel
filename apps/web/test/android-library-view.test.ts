import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { viewSearch } from '@carrel/shared';
import { renewLibrary } from '../../mobile/src/api/renew';
import { atOf, offsetAbove, offsetInLayout, offsetOf } from '../../mobile/src/offline/library';
import { hasPlaces, isTop, TOP, type LibraryView } from '../../mobile/src/offline/library-view';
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
    first.view.go({ shelf, has: 'ebook', by: undefined });
    first.view.set({ layout: 'list' });
    first.view.set({ sort: 'added', others: true, folded: ['mine'] });
    first.view.scrolled({ y: 1234, inBooks: true });
    first.close();

    expect(phoneOf(ada).view.now).toEqual({
      search: { shelf, has: 'ebook' },
      at: { y: 1234, inBooks: true },
      layout: 'list',
      sort: 'added',
      others: true,
      unanswered: null,
      views: [],
      folded: ['mine'],
      opened: [],
      text: '',
      visit: 0,
    });
  });

  it('is each person’s own, and goes when they sign out', () => {
    const first = phoneOf(ada);
    first.view.go({ q: 'something of Ada’s' });
    first.close();
    const second = phoneOf(sam);
    expect(second.view.now).toMatchObject({ search: {}, text: '' });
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
    view.go({ shelf }, { y: 90, inBooks: true });
    expect(view.now).toMatchObject({ visit: 1, at: { y: 90 } });
    view.narrow({ shelf, has: 'pdf' });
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

  it('stays where it was left while books are chosen beside it, also when the app is ended meanwhile', async () => {
    const first = phoneOf(ada);
    first.view.go({ shelf, has: 'ebook' });
    first.view.scrolled({ y: 700, inBooks: true });
    const left = first.view.now;
    const beside = first.viewBeside({ whose: 'shared' });
    expect(beside.now).toMatchObject({ search: { whose: 'shared' }, at: TOP, text: '' });
    beside.go({ whose: 'mine' });
    beside.narrow({ whose: 'mine', has: 'pdf' });
    beside.scrolled({ y: 50, inBooks: true });
    beside.type('whale');
    await vi.advanceTimersByTimeAsync(5000);
    expect(beside.now.search).toEqual({ whose: 'mine', has: 'pdf', q: 'whale' });
    expect(first.view.now).toBe(left);
    first.close();
    expect(phoneOf(ada).view.now).toMatchObject({
      search: { shelf, has: 'ebook' },
      at: { y: 700, inBooks: true },
      text: '',
    });
  });

  it('looks the same beside it, and keeps how it was changed to look there', () => {
    const first = phoneOf(ada);
    first.view.set({ layout: 'list', others: true });
    const beside = first.viewBeside({});
    expect(beside.now).toMatchObject({ layout: 'list', others: true });
    let told = 0;
    const off = beside.subscribe(() => told++);
    beside.set({ sort: 'author' });
    // (From a list of an author's books, on top of it.)
    first.view.set({ layout: 'gallery' });
    beside.go({ shelf });
    expect(told).toBe(3);
    expect(beside.now).toMatchObject({ layout: 'gallery', sort: 'author', search: { shelf } });
    off();
    first.view.set({ layout: 'list' });
    beside.go({});
    expect(told).toBe(3);
    first.close();
    expect(phoneOf(ada).view.now).toMatchObject({ layout: 'list', sort: 'author', search: {} });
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

  it('stays at the first book, which isn’t the top of the page', () => {
    const first = phoneOf(ada);
    first.view.scrolled({ y: 0, inBooks: true });
    first.close();
    const { at } = phoneOf(ada).view.now;
    expect(at).toEqual({ y: 0, inBooks: true });
    expect(isTop(at)).toBe(false);
    expect(isTop(TOP)).toBe(true);
    expect(isTop({ y: 1, inBooks: false })).toBe(false);
  });

  it('keeps the words of a search that couldn’t be asked', () => {
    const first = phoneOf(ada);
    first.view.go({ shelf, q: 'whale', in: 'all' });
    first.view.postpone();
    expect(first.view.now.text).toBe('');
    first.close();
    const { view } = phoneOf(ada);
    const unanswered = { q: 'whale', in: 'all' as const };
    expect(view.now).toMatchObject({ search: { shelf }, text: '', unanswered });
    view.go({ ...view.now.search, ...unanswered });
    expect(view.now).toMatchObject({ search: { shelf, ...unanswered }, text: 'whale' });
    expect(view.now.unanswered).toBeNull();
    // Nor are they offered any more once one has gone elsewhere.
    view.postpone();
    view.go({ whose: 'mine' });
    expect(view.now.unanswered).toBeNull();
  });

  it('takes only what it knows from a file, whichever version wrote it', () => {
    const write = (value: unknown) => new SmallFile(disk, `view/${ada}/library`).write(value);
    write({
      search: { shelf: 7, has: 'ebook,scroll', whose: 'theirs', add: shelf, view: 'authors' },
      at: { y: 'far', inBooks: true },
      layout: 'shelf',
      sort: 'size',
      others: 'yes',
      unanswered: { in: 'all' },
      folded: [1, 'mine'],
      opened: 'all',
    });
    expect(phoneOf(ada).view.now).toEqual({
      search: { has: 'ebook' },
      at: TOP,
      layout: 'gallery',
      sort: 'title',
      others: false,
      unanswered: null,
      views: [],
      folded: ['mine'],
      opened: [],
      text: '',
      visit: 0,
    });
    write({ search: null, at: null });
    expect(phoneOf(ada).view.now).toMatchObject({ search: {}, at: TOP });
  });
});

describe('the search field', () => {
  const down = { y: 700, inBooks: true };
  /** What is typed and what is searched for say the same. */
  const agree = ({ text, search }: LibraryView) => text.trim() === (search.q ?? '');

  it('asks a moment after the last letter, and goes back to where one was', async () => {
    const { view } = phoneOf(ada);
    view.go({ shelf, has: 'pdf' }, down);
    view.type('wh');
    // (The books are gone from the screen at once, and with them how far down.)
    view.scrolled(TOP);
    await vi.advanceTimersByTimeAsync(200);
    view.type('whale ');
    await vi.advanceTimersByTimeAsync(200);
    expect(view.now.search.q).toBeUndefined();
    await vi.advanceTimersByTimeAsync(50);
    expect(view.now).toMatchObject({ search: { shelf, has: 'pdf', q: 'whale' }, text: 'whale ' });
    view.narrow({ ...view.now.search, in: 'all', has: undefined });
    expect(view.now.search).toEqual({ shelf, q: 'whale', in: 'all' });
    view.type('');
    expect(view.now).toMatchObject({ search: { shelf }, text: '', at: down });
    expect(view.now.search).toEqual({ shelf });
  });

  // (Android's Back does what clearing the field does.)
  it('goes back to where one was, also before anything was asked', async () => {
    for (const wait of [0, 249, 250, 1000])
      for (const left of ['', ' ']) {
        const { view } = phoneOf(ada);
        view.go({ shelf }, down);
        const { visit } = view.now;
        view.type('w');
        view.scrolled(TOP);
        await vi.advanceTimersByTimeAsync(wait);
        expect(view.now.search.q).toBe(wait < 250 ? undefined : 'w');
        view.type(left);
        const after = `after ${wait} ms`;
        expect(view.now, after).toMatchObject({ search: { shelf }, text: left, at: down });
        // (Another visit: only that puts them there.)
        expect(view.now.visit, after).toBeGreaterThan(visit);
        await vi.advanceTimersByTimeAsync(1000);
        expect(view.now.search, after).toEqual({ shelf });
        view.go({});
      }
  });

  it('never says anything else than the search, whichever way one leaves it', async () => {
    for (const asked of [true, false])
      for (const [way, leave] of Object.entries({
        cleared: (view) => view.type(''),
        'another place, or a shelf that is gone': (view) => view.go({}),
        'back to another search': (view) => view.go({ q: 'sea' }, down),
        'no connection': (view) => view.postpone(),
      } satisfies Record<string, (view: ReturnType<typeof phoneOf>['view']) => void>)) {
        const { view } = phoneOf(ada);
        view.go({ shelf });
        view.type('whale');
        if (asked) await vi.advanceTimersByTimeAsync(250);
        leave(view);
        // (Nothing that was still to be asked comes after it.)
        await vi.advanceTimersByTimeAsync(1000);
        expect(agree(view.now), `${way}, ${asked ? 'asked' : 'not asked yet'}`).toBe(true);
        view.go({});
      }
  });

  it('has the words of a search that was left open, and those of nobody else', () => {
    const first = phoneOf(ada);
    first.view.go({ q: 'whale' });
    first.close();
    const again = phoneOf(ada);
    expect(again.view.now.text).toBe('whale');
    again.signOut();
    expect(phoneOf(sam).view.now.text).toBe('');
    expect(phoneOf(ada).view.now).toMatchObject({ search: {}, text: '' });
  });
});

describe('saved views', () => {
  const far = { id: 'v1', name: 'Far Harbour to hear', sort: 'added' as const };
  const heard = [
    { ...far, filters: { series: 'Far Harbour', author: sam, has: 'audiobook' } },
    {
      id: 'v2',
      name: 'Mine alone',
      filters: { whose: 'mine' as const, audience: 'private' as const },
    },
  ];

  it('are kept with the one they are in, and open again without a connection', () => {
    const first = phoneOf(ada);
    first.view.hearViews(heard);
    first.view.go(viewSearch(heard[0]!), { y: 300, inBooks: true });
    first.view.narrow({ ...first.view.now.search, sort: 'author' });
    first.close();
    const { now } = phoneOf(ada).view;
    expect(now.views).toEqual(heard);
    expect(now.search).toEqual({
      saved: 'v1',
      series: 'Far Harbour',
      author: sam,
      has: 'audiobook',
      sort: 'author',
    });
    expect(now.at).toEqual({ y: 300, inBooks: true });
    // They are a person's own.
    expect(phoneOf(sam).view.now.views).toEqual([]);
  });

  it('are what the server last said: from one deleted elsewhere only its filters stay', () => {
    const { view } = phoneOf(ada);
    view.hearViews(heard);
    view.go({ ...viewSearch(heard[1]!), sort: 'author' });
    let told = 0;
    view.subscribe(() => told++);
    // (Nothing new is nothing to draw again.)
    view.hearViews(structuredClone(heard));
    expect(told).toBe(0);
    view.hearViews([heard[0]!]);
    expect(told).toBe(1);
    expect(view.now.views).toEqual([heard[0]]);
    expect(view.now.search).toEqual({ whose: 'mine', audience: 'private' });
  });

  it('leave one where one is when it is saved, in the view’s own order', () => {
    const { view } = phoneOf(ada);
    view.hearViews(heard);
    view.go({ whose: 'mine', has: 'pdf' }, { y: 90, inBooks: true });
    const { visit } = view.now;
    const saved = { id: 'v3', name: 'PDFs', filters: { whose: 'mine' as const, has: 'pdf' } };
    view.isSaved(saved);
    expect(view.now).toMatchObject({
      search: { whose: 'mine', has: 'pdf', saved: 'v3' },
      at: { y: 90, inBooks: true },
      visit,
    });
    expect(view.now.views).toHaveLength(3);
    // Saved again, under the same name, it takes the place of the one before.
    view.narrow({ ...view.now.search, has: 'pdf,audiobook', sort: 'author' });
    view.isSaved({ ...saved, filters: { whose: 'mine', has: 'pdf,audiobook' } });
    expect(view.now.views).toHaveLength(3);
    expect(view.now.search).toEqual({ whose: 'mine', has: 'pdf,audiobook', saved: 'v3' });
    // Whoever went elsewhere while it was being saved stays there.
    view.go({ whose: 'shared' });
    view.isSaved({ ...saved, id: 'v5', name: 'Later' });
    expect(view.now.views).toHaveLength(4);
    expect(view.now.search).toEqual({ whose: 'shared' });
  });

  it('can be reached by someone alone, without a shelf, also without a connection', () => {
    const alone = { two: false, own: [], shared: [] };
    const { view, close } = phoneOf(ada);
    expect(hasPlaces(alone, view.now)).toBe(false);
    expect(hasPlaces({ ...alone, own: [{}] }, view.now)).toBe(true);
    expect(hasPlaces({ ...alone, two: true }, view.now)).toBe(true);
    // From the moment the first one is saved,
    view.go({ has: 'pdf' });
    expect(hasPlaces(alone, view.now)).toBe(false);
    view.isSaved({ id: 'v3', name: 'PDFs', filters: { has: 'pdf' } });
    expect(hasPlaces(alone, view.now)).toBe(true);
    // when it was left and Carrel is opened with only what the phone kept,
    view.go({});
    close();
    const later = phoneOf(ada).view;
    expect(hasPlaces(alone, later.now)).toBe(true);
    // and until the last one is deleted.
    later.hearViews([]);
    expect(hasPlaces(alone, later.now)).toBe(false);
  });

  it('of an author or a series still lead back to all books when the last one is deleted elsewhere', () => {
    const alone = { two: false, own: [], shared: [] };
    for (const filters of [{ author: sam }, { series: 'Far Harbour' }]) {
      const { view } = phoneOf(ada);
      const only = { id: 'v1', name: 'Far Harbour', filters };
      view.hearViews([only]);
      view.go(viewSearch(only));
      view.hearViews([]);
      expect(view.now.search).toEqual(filters);
      expect(hasPlaces(alone, view.now)).toBe(true);
      view.go({});
      expect(hasPlaces(alone, view.now)).toBe(false);
    }
  });

  it('that can’t be read are left out', () => {
    const { view } = phoneOf(ada);
    view.hearViews(heard);
    view.flush();
    const file = new SmallFile<object>(disk, `view/${ada}/library`);
    file.write({ ...file.look()[0], views: [heard[1], { id: 'v4' }, null, 'x'] });
    expect(phoneOf(ada).view.now.views).toEqual([heard[1]]);
  });
});

describe('pulling to refresh', () => {
  it('asks again for the books that came from the server, also those that couldn’t be loaded', async () => {
    vi.useRealTimers();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const asked: string[] = [];
    let fails = true;
    const watch = (what: string[]) =>
      new QueryObserver(qc, {
        queryKey: ['me', ...what],
        queryFn: async () => {
          asked.push(what.join(' '));
          if (fails) throw new Error('no');
          return what;
        },
      }).subscribe(() => {});
    const all = [
      ['library-home'],
      ['places'],
      ['books', 'page'],
      ['books', 'letters'],
      ['shelves'],
      ['views'],
      ['search'],
    ];
    const stops = [...all, ['settings']].map(watch);
    await vi.waitFor(() => expect(qc.isFetching()).toBe(0));
    fails = false;
    asked.length = 0;
    await renewLibrary(qc, 'me');
    expect(asked.sort()).toEqual(all.map((what) => what.join(' ')).sort());
    expect(qc.getQueryData(['me', 'books', 'page'])).toEqual(['books', 'page']);
    for (const stop of stops) stop();
    qc.clear();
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
    // Nothing above yet: whoever is at the top stays there when it comes.
    expect(atOf(0, 0)).toEqual(TOP);
    // (Pulled down past the top.)
    expect(atOf(-30, 300)).toEqual(TOP);
  });

  it('follows the books when what is above them gets shorter, as when a first filter is chosen', () => {
    // The line with the filters stays where it is on screen, and doesn't end up far above it.
    expect(offsetAbove(950, 1100, 200)).toBe(50);
    expect(offsetAbove(300, 1100, 200)).toBe(0);
    // At the top nothing moves, and more above them pushes them down.
    expect(offsetAbove(0, 1100, 200)).toBe(0);
    expect(offsetAbove(120, 200, 1100)).toBe(120);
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
