import { describe, expect, test, vi } from 'vite-plus/test';
import {
  deleteShelfText,
  editionProvenance,
  editionSharedLine,
  editionSharing,
  keptPrivate,
  movedSharing,
  onlyYouLine,
  sharedLine,
  shareMany,
  sharingWords,
  shelfGroups,
  shelfSharedLine,
  shelvesFor,
  type Shelf,
} from '@carrel/shared';
import { shareAsShown, type Edition } from '@carrel/client';
import { api } from '../src/lib/api';

const Ishmael = { id: 'i', name: 'Ishmael' };
const Pip = { id: 'p', name: 'Pip' };
const theirs = { shared: true, sharedBy: Ishmael };
const own = { shared: true };

describe('what is said about a book and its files', () => {
  test('whose a shared book is, and nothing about a private one', () => {
    expect(sharedLine(theirs)).toBe('Shared by Ishmael');
    expect(sharedLine(own)).toBe('Shared by you');
    expect(sharedLine({})).toBeUndefined();
  });

  test('who sees a file, and what one can do about that', () => {
    const say = (...a: Parameters<typeof editionSharing>) => [
      editionSharedLine(...a),
      editionSharing(...a),
    ];
    // What came with the book goes with it: its owner can hide it while they share the book.
    for (const book of [theirs, {}]) expect(say(book, {})).toEqual([undefined, undefined]);
    expect(say(own, {})).toEqual([undefined, 'hide']);
    expect(say(theirs, { yours: true })).toEqual(['Added by you · Only you', 'share']);
    expect(say(theirs, { yours: true, shared: true })).toEqual(['Added by you · Everyone', 'keep']);
    expect(say(theirs, { yours: true, shared: true, hiddenByOwner: true })).toEqual([
      'Added by you · Hidden by Ishmael',
      'keep',
    ]);
    // Someone else's: only the book's owner can hide it.
    expect(say(own, { addedBy: Pip, shared: true })).toEqual(['Added by Pip', 'hide']);
    expect(say(theirs, { addedBy: Pip, shared: true })).toEqual(['Added by Pip', undefined]);
    expect(say(own, { addedBy: Pip, shared: true, hidden: true })).toEqual([
      'Added by Pip · Hidden by you',
      'show',
    ]);
    // One of the owner's own that they haven't shared, or have hidden.
    expect(say(own, { hidden: true })).toEqual(['Only you', 'show']);
  });

  test('before moving books into a shared one: that others don’t see them unless it’s said', () => {
    const emma = { title: 'Emma', shared: true };
    const workbook = [{ title: 'Workbook' }];
    expect(movedSharing(workbook, emma)).toBe(
      'Everyone sees “Emma”. Only you will see the files from “Workbook”.',
    );
    expect(movedSharing(workbook, emma, true)).toBe(
      'Everyone sees “Emma”, so everyone will see “Workbook” too.',
    );
    expect(movedSharing([emma], { title: 'Mine' })).toBe(
      'Only you see “Mine”, so “Emma” will no longer be shared or on a shared shelf. Others keep the files, notes and cards they added.',
    );
    expect(movedSharing([emma], emma)).toBeUndefined();
    expect(onlyYouLine(1)).toBe('1 file only you see');
    expect(onlyYouLine(3)).toBe('3 files only you see');
  });

  test('after a merge, the files that others don’t see yet are those that came along unhidden', () => {
    const file = (id: string, hidden = false) => ({ id, hidden }) as Edition;
    const from = { editions: [file('a'), file('b', true), file('c')] };
    const editions = [file('kept', true), file('a', true), file('b', true), file('c')];
    expect(keptPrivate(from, { shared: true, editions })).toEqual([file('a', true)]);
    expect(keptPrivate(from, { editions })).toEqual([]);
  });

  test('“Added by you” is only said of what one added to one’s own book', () => {
    const provenance = { madeBy: 'owner' as const };
    expect(editionProvenance({}, { provenance })).toBe('Added by you');
    expect(editionProvenance(own, { provenance })).toBe('Added by you');
    expect(editionProvenance(theirs, { provenance })).toBe('');
    expect(editionProvenance(own, { provenance, addedBy: Pip })).toBe('');
    // (`editionSharedLine` says it.)
    expect(editionProvenance(theirs, { provenance, yours: true })).toBe('');
    const narrated = { madeBy: 'owner' as const, model: 'a-voice' };
    expect(editionProvenance(theirs, { provenance: narrated })).toBe('Made with a-voice');
    expect(editionProvenance(theirs, { provenance: { madeBy: 'import' } })).toBe('Imported');
  });

  test('before stopping: that others may keep something, whether or not they have it', () => {
    const one = sharingWords([{ title: 'Emma' }], false);
    expect(one.title).toBe('Stop sharing “Emma”?');
    const keep = 'Others keep the files, notes and cards they added.';
    expect(one.text.join(' ')).toContain(keep);
    const two = sharingWords([{ title: 'Emma' }, { title: 'Walden' }], false);
    expect(two.text.join(' ')).toContain(keep);
  });
});

describe('sharing many books', () => {
  const ids = (n: number, from = 0) => Array.from({ length: n }, (_, i) => `b${from + i}`);
  const gone = new Error('gone');
  const isGone = (e: unknown) => e === gone;

  test('all of them, a hundred at a time, saying how far it is', async () => {
    const sizes: number[] = [];
    const seen: number[] = [];
    const r = await shareMany(ids(812), {
      send: async (some) => (sizes.push(some.length), { failed: [] }),
      isGone,
      onProgress: (n) => seen.push(n),
    });
    expect(r).toEqual({ done: ids(812), left: [] });
    expect(sizes).toEqual([100, 100, 100, 100, 100, 100, 100, 100, 12]);
    expect(seen.at(-1)).toBe(812);
  });

  test('those that couldn’t be done are left, and the others go on', async () => {
    const r = await shareMany(ids(250), {
      send: async (some) => ({ failed: some.filter((id) => id === 'b3' || id === 'b240') }),
      isGone,
    });
    expect(r.left).toEqual(['b3', 'b240']);
    expect(r.done).toHaveLength(248);
  });

  test('one that is gone doesn’t hold up the hundred it’s in', async () => {
    const there = new Set(ids(150));
    there.delete('b7');
    const did = new Set<string>();
    const r = await shareMany(ids(150), {
      send: async (some) => {
        if (some.some((id) => !there.has(id))) throw gone;
        for (const id of some) did.add(id);
        return { failed: [] };
      },
      isGone,
    });
    expect(r).toEqual({ done: ids(150).filter((id) => id !== 'b7'), left: [] });
    expect(did).toEqual(there);
  });

  test('without the server it stops, and says what is left', async () => {
    const down = new Error('down');
    let n = 0;
    const r = await shareMany(ids(250), {
      send: async () => {
        if (n++) throw down;
        return { failed: ['b1'] };
      },
      isGone,
    });
    expect(n).toBe(2);
    expect(r.error).toBe(down);
    expect(r.done).toHaveLength(99);
    expect(r.left).toEqual(['b1', ...ids(150, 100)]);
  });

  test('a request that gets no answer doesn’t keep anyone waiting', async () => {
    let n = 0;
    const r = await shareMany(ids(250), {
      send: () => (n++ ? new Promise(() => {}) : Promise.resolve({ failed: [] })),
      isGone,
      giveUpAfter: 20,
    });
    expect(r).toMatchObject({ done: ids(100), left: ids(150, 100) });
    expect(String(r.error)).toContain('Can’t reach the server');
  });

  test('nothing is written for those that were reported as left, however late the answer', async () => {
    let answer!: (value: Awaited<ReturnType<typeof api.previewChange>>) => void;
    const later = new Promise<Awaited<ReturnType<typeof api.previewChange>>>((r) => (answer = r));
    const look = vi.spyOn(api, 'previewChange').mockReturnValue(later);
    const write = vi.spyOn(api, 'shareBooks').mockResolvedValue({ failed: [] });
    let sending: Promise<unknown> | undefined;
    const r = await shareMany(ids(2), {
      send: (some, givenUp) => (sending = shareAsShown(api, some, new Map(), givenUp)),
      isGone,
      giveUpAfter: 10,
    });
    expect(r.left).toEqual(ids(2));
    answer({
      ask: true,
      mark: 'late',
      effects: { operation: 'setBookSharing', shared: true, undo: { how: 'opposite' }, books: [] },
    });
    await expect(sending).rejects.toThrow();
    expect(write).not.toHaveBeenCalled();
    look.mockRestore();
    write.mockRestore();
  });

  test('it can be stopped in between', async () => {
    let stop = false;
    const r = await shareMany(ids(250), {
      send: async () => ((stop = true), { failed: [] }),
      isGone,
      stopped: () => stop,
    });
    expect(r).toEqual({ done: ids(100), left: ids(150, 100) });
  });
});

describe('shelves', () => {
  const shelf = (id: string, more: Partial<Shelf> = {}): Shelf => ({
    id,
    name: id,
    bookCount: 1,
    ...more,
  });
  const [sea, ours] = [shelf('sea'), shelf('ours', { shared: true, madeBy: Pip })];

  test('are told apart only when there are shared ones, or one kind is asked for', () => {
    const titles = (...a: Parameters<typeof shelfGroups>) =>
      shelfGroups(...a).map((g) => [g.title, g.shelves.length]);
    expect(titles({ items: [sea] })).toEqual([['Shelves', 1]]);
    expect(titles({ items: [], shared: [] })).toEqual([['Shelves', 0]]);
    expect(titles({ items: [sea], shared: [ours] })).toEqual([
      ['My shelves', 1],
      ['Shared shelves', 1],
    ]);
    expect(titles({ items: [], shared: [ours] })).toEqual([['Shared shelves', 1]]);
    expect(titles({ items: [sea], shared: [ours] }, 'mine')).toEqual([['My shelves', 1]]);
    expect(titles({ items: [sea], shared: [] }, 'shared')).toEqual([['Shared shelves', 0]]);
  });

  test('take the books that fit: a shared one only shared books', () => {
    const ids = (...books: { shared?: boolean }[]) =>
      shelvesFor({ items: [sea], shared: [ours] }, books).map((s) => s.id);
    expect(ids(own, theirs)).toEqual(['sea', 'ours']);
    expect(ids(own, {})).toEqual(['sea']);
    expect(shelvesFor(undefined, [own])).toEqual([]);
  });

  test('say who sees them, and what deleting one means', () => {
    expect(shelfSharedLine(sea)).toBeUndefined();
    expect(shelfSharedLine(ours)).toBe('Shared · Made by Pip');
    expect(deleteShelfText(sea)).toBe('The books stay in your library.');
    expect(deleteShelfText(ours)).toMatch(/^Everyone loses this shelf\./);
  });
});
