import { describe, expect, test } from 'vite-plus/test';
import {
  editionProvenance,
  editionSharedLine,
  editionSharing,
  sharedLine,
  shareMany,
  sharingWords,
} from '@carrel/shared';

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
    // What came with the book goes with it.
    for (const book of [theirs, own, {}]) expect(say(book, {})).toEqual([undefined, undefined]);
    expect(say(theirs, { yours: true })).toEqual(['You added this · Only you see it', 'share']);
    expect(say(theirs, { yours: true, shared: true })).toEqual([
      'You added this · Everyone here sees it',
      'keep',
    ]);
    expect(say(theirs, { yours: true, shared: true, hiddenByOwner: true })).toEqual([
      'You added this · Hidden from others by Ishmael',
      'keep',
    ]);
    // Someone else's: only the book's owner can hide it.
    expect(say(own, { addedBy: Pip, shared: true })).toEqual(['Added by Pip', 'hide']);
    expect(say(theirs, { addedBy: Pip, shared: true })).toEqual(['Added by Pip', undefined]);
    expect(say(own, { addedBy: Pip, shared: true, hidden: true })).toEqual([
      'Added by Pip · You hid this from others',
      'show',
    ]);
    // Left by someone who is gone.
    expect(say(own, { hidden: true })).toEqual(['You hid this from others', 'show']);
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
    expect(one.text.join(' ')).toContain('in a book of their own');
    expect(sharingWords([{ title: 'Emma' }, { title: 'Walden' }], false).text.join(' ')).toContain(
      'in books of their own',
    );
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
    expect(String(r.error)).toContain('Your server didn’t answer');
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
