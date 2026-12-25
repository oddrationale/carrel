import { ApiError, putOnShelf, type BookSummary, type SharingBook } from '@carrel/client';
import { SHELF_ADD_MAX } from '@carrel/shared';
import { describe, expect, it, vi } from 'vite-plus/test';
import { createPresses } from '../../mobile/src/lib/pressed';
import { createShelving, type ShelvingOptions } from '../../mobile/src/lib/shelving';

/** Putting books on a shelf in the Android app: nothing of one's own is shared without having been looked at. */
const book = (id: string, shared = false) =>
  ({ id, title: `Book ${id}`, authors: [], shared }) as unknown as BookSummary;
const [anchors, breakers, currents, driftwood] = [
  book('anchors'),
  book('breakers'),
  book('currents'),
  book('driftwood', true),
];
const OURS = { id: 'ours', name: 'Family reads', shared: true };
const MINE = { id: 'mine', name: 'At sea' };

function open(shelf: typeof OURS | typeof MINE, books: BookSummary[], level = 28) {
  /** What the server says of a book beyond what it has by itself. */
  const says = new Map<string, Partial<SharingBook> | 'gone'>();
  const sent: { to: string; ids: string[]; mark?: string | undefined }[] = [];
  const gone: string[] = [];
  const said: string[] = [];
  let marks = 0;
  const onDone = vi.fn();
  const onClose = vi.fn();
  const notThere = () => new ApiError(404, 'not_found', 'There is no such book.', undefined);
  const check = (ids: string[]) => {
    if (ids.some((id) => says.get(id) === 'gone')) throw notThere();
  };
  const client = {
    serverLevel: () => level,
    previewChange: vi.fn(async ({ input }: { input: { bookIds: string[] } }) => {
      check(input.bookIds);
      return {
        mark: `mark-${++marks}`,
        effects: {
          operation: 'setBookSharing',
          books: input.bookIds.map((id) => ({
            id,
            title: `Book ${id}`,
            fingerprint: 'one',
            files: [],
            items: [],
            hidden: [],
            ...(says.get(id) as object | undefined),
          })),
        },
      };
    }),
    shareBooks: vi.fn(async (ids: string[], _shared: boolean, mark?: string) => {
      sent.push({ to: 'sharing', ids, mark });
      return { failed: [] as string[] };
    }),
    addManyToShelf: vi.fn(async (to: string, ids: string[]) => {
      check(ids);
      sent.push({ to, ids });
      return { ok: true };
    }),
    addToShelf: vi.fn(async (to: string, id: string) => {
      check([id]);
      sent.push({ to, ids: [id] });
      return { ok: true };
    }),
    books: vi.fn(async () => {
      const items = books.filter((b) => says.get(b.id) !== 'gone');
      return { items, total: items.length };
    }),
  };
  const changing: string[][] = [];
  const shelving = createShelving({ shelf, books }, () => ({
    client: client as unknown as ShelvingOptions['client'],
    change: (ids, act) => (changing.push([...ids]), act()),
    say: (m) => said.push(m),
    onSettled: () => {},
    onGone: (ids) => gone.push(...ids),
    onDone,
    onClose,
  }));
  const ids = (list: BookSummary[]) => list.map((b) => b.id);
  /** Pressed on what is on screen. */
  const tick = (...some: string[]) => shelving.tick(some, shelving.now.shown);
  const tickAll = () => tick(...ids(shelving.now.can));
  return {
    shelving,
    client,
    says,
    sent,
    gone,
    said,
    changing,
    onDone,
    onClose,
    ids,
    tick,
    tickAll,
  };
}

describe('a shared shelf', () => {
  it('gets only the shared ones, and nothing is shared', async () => {
    const { shelving, sent, said, client, onDone, ids } = open(OURS, [anchors, driftwood]);
    expect(ids(shelving.now.own)).toEqual(['anchors']);
    await shelving.addReady();
    expect(sent).toEqual([{ to: 'ours', ids: ['driftwood'] }]);
    expect(client.previewChange).not.toHaveBeenCalled();
    expect(said).toEqual(['Added 1 book to Family reads.']);
    expect(onDone).toHaveBeenCalledOnce();
  });

  it('gets those of one’s own that are ticked, with the mark of what was shown', async () => {
    const t = open(OURS, [anchors, currents, driftwood]);
    // Nothing is ticked before it has been shown, and nothing by itself.
    t.tick('currents');
    await t.shelving.shareAndAdd();
    await t.shelving.review();
    expect(t.shelving.now.chosen).toEqual([]);
    await t.shelving.shareAndAdd();
    expect(t.sent).toEqual([]);

    t.tick('currents');
    await t.shelving.shareAndAdd();
    expect(t.sent).toEqual([
      { to: 'sharing', ids: ['currents'], mark: 'mark-2' },
      { to: 'ours', ids: ['driftwood', 'currents'] },
    ]);
    expect(t.changing).toEqual([['currents']]);
    expect(t.said).toEqual(['Added 2 books to Family reads. Everyone here sees 1 more.']);
  });

  it('doesn’t let one be ticked that can’t be shared', async () => {
    const t = open(OURS, [anchors, currents]);
    t.says.set('currents', { cannot: 'no_files' });
    await t.shelving.review();
    t.tick('currents');
    expect(t.shelving.now.chosen).toEqual([]);
    t.tickAll();
    expect(t.ids(t.shelving.now.chosen)).toEqual(['anchors']);
    t.shelving.untick(['anchors']);
    expect(t.shelving.now.chosen).toEqual([]);
  });

  it('shares nothing when one has changed since, takes its tick off, and leaves it off', async () => {
    const t = open(OURS, [anchors, currents]);
    await t.shelving.review();
    t.tickAll();
    // Another recording under the same name: only the book's fingerprint says so.
    t.says.set('anchors', { fingerprint: 'two' });
    await t.shelving.shareAndAdd();
    await vi.waitFor(() => expect(t.shelving.now.looking).toBe(false));
    expect(t.sent).toEqual([]);
    expect(t.shelving.now).toMatchObject({ unticked: true, running: false });
    expect(t.ids(t.shelving.now.chosen)).toEqual(['currents']);

    // Changed back, and looked at again.
    t.says.delete('anchors');
    t.shelving.back();
    await t.shelving.review();
    expect(t.ids(t.shelving.now.chosen)).toEqual(['currents']);
    t.tick('anchors');
    expect(t.shelving.now).toMatchObject({ unticked: false, problem: undefined });
    await t.shelving.shareAndAdd();
    expect(t.sent.map((s) => s.to)).toEqual(['sharing', 'ours']);
  });

  it('takes a tick only for the list that was on screen when it was pressed', async () => {
    const t = open(OURS, [anchors, currents]);
    await t.shelving.review();
    t.tickAll();
    t.says.set('anchors', { fingerprint: 'two' });
    // The finger comes down on the list as it was.
    const drawn = t.shelving.now.shown;
    let answer = () => {};
    const usual = t.client.previewChange.getMockImplementation()!;
    // (Sharing looks once more by itself. The list is read again after that.)
    t.client.previewChange.mockImplementationOnce(usual).mockImplementationOnce(async (change) => {
      await new Promise<void>((done) => (answer = done));
      return usual(change);
    });
    await t.shelving.shareAndAdd();
    expect(t.shelving.now).toMatchObject({ looking: true, shown: drawn });
    // It is lifted while the list is read again: nothing can be ticked then.
    t.shelving.untick(['anchors', 'currents']);
    t.shelving.tick(['anchors', 'currents'], drawn);
    expect(t.shelving.now.chosen).toEqual([]);
    answer();
    await vi.waitFor(() => expect(t.shelving.now.looking).toBe(false));
    // Or after that: it was about the other list.
    expect(t.shelving.now.shown).not.toBe(drawn);
    t.shelving.tick(['anchors', 'currents'], drawn);
    expect(t.shelving.now.chosen).toEqual([]);
    await t.shelving.shareAndAdd();
    expect(t.sent).toEqual([]);
  });

  it('never ticks one with a press that was meant to untick', async () => {
    const t = open(OURS, [anchors, currents]);
    await t.shelving.review();
    t.tickAll();
    t.says.set('anchors', { fingerprint: 'two' });
    await t.shelving.shareAndAdd();
    await vi.waitFor(() => expect(t.shelving.now.looking).toBe(false));
    expect(t.shelving.now.unticked).toBe(true);
    t.shelving.untick(['anchors', 'currents']);
    expect(t.shelving.now).toMatchObject({ chosen: [], unticked: true });
  });

  it('says what was shared when the shelf fails after it, and tries only the shelf again', async () => {
    const t = open(OURS, [anchors, currents]);
    await t.shelving.review();
    t.tickAll();
    t.client.addManyToShelf.mockRejectedValueOnce(new ApiError(503, 'busy', 'Try later.', null));
    await t.shelving.shareAndAdd();
    expect(t.shelving.now).toMatchObject({ problem: 'Try later.', again: true, own: [] });
    expect([...t.shelving.now.shared]).toEqual(['anchors', 'currents']);
    await t.shelving.addReady();
    expect(t.sent.map((s) => s.to)).toEqual(['sharing', 'ours']);
    expect(t.said).toEqual(['Added 2 books to Family reads.']);
  });

  it('doesn’t say of one that has gone since that it was shared', async () => {
    const t = open(OURS, [anchors, currents]);
    await t.shelving.review();
    t.tickAll();
    // It goes to the trash between the sharing and the shelf.
    const share = t.client.shareBooks.getMockImplementation()!;
    t.client.shareBooks.mockImplementationOnce(async (...asked) => {
      const answer = await share(...asked);
      t.says.set('anchors', 'gone');
      return answer;
    });
    await t.shelving.shareAndAdd();
    expect([...t.shelving.now.shared]).toEqual(['currents']);
    expect(t.gone).toEqual(['anchors']);
    expect(t.shelving.now).toMatchObject({
      problem:
        'One book isn’t in your library any more, so nothing was added. Try again for the rest.',
      again: true,
    });
    await t.shelving.addReady();
    expect(t.sent).toEqual([
      { to: 'sharing', ids: ['anchors', 'currents'], mark: expect.any(String) },
      { to: 'ours', ids: ['currents'] },
    ]);
  });

  it('asks again about those it shared when the shelf says that one isn’t shared', async () => {
    const t = open(OURS, [anchors, currents]);
    await t.shelving.review();
    t.tickAll();
    t.client.addManyToShelf.mockRejectedValueOnce(
      new ApiError(409, 'not_shared', 'Share it first.', null),
    );
    await t.shelving.shareAndAdd();
    await vi.waitFor(() => expect(t.shelving.now.looking).toBe(false));
    expect([...t.shelving.now.shared]).toEqual([]);
    expect(t.ids(t.shelving.now.own)).toEqual(['anchors', 'currents']);
    expect(t.shelving.now).toMatchObject({ problem: 'Share it first.', again: false });
  });

  it('adds nothing when it isn’t known whether they were shared', async () => {
    const t = open(OURS, [anchors, driftwood]);
    await t.shelving.review();
    t.tickAll();
    t.client.shareBooks.mockRejectedValueOnce(new TypeError('fetch failed'));
    await t.shelving.shareAndAdd();
    expect(t.sent).toEqual([]);
    expect(t.shelving.now.problem).toMatch(/^Nothing was added to the shelf\. .*isn’t known/);
    expect(t.onDone).not.toHaveBeenCalled();
  });

  it('leaves out one that is gone by then, and says so', async () => {
    const t = open(OURS, [anchors, breakers]);
    await t.shelving.review();
    t.tickAll();
    t.says.set('breakers', 'gone');
    await t.shelving.shareAndAdd();
    expect(t.gone).toEqual(['breakers']);
    expect(t.sent.map((s) => [s.to, s.ids])).toEqual([
      ['sharing', ['anchors']],
      ['ours', ['anchors']],
    ]);
    expect(t.said).toEqual([
      'Added 1 book to Family reads. Everyone here sees 1 more. One book isn’t in your library any more.',
    ]);
  });

  it('gives nothing to tick on a server that can’t say what everyone will see', async () => {
    const t = open(OURS, [anchors, driftwood], 22);
    await t.shelving.review();
    expect(t.shelving.now.shown).toBeNull();
    t.tick('anchors');
    t.tickAll();
    await t.shelving.shareAndAdd();
    expect(t.sent).toEqual([]);
  });

  it('can’t be asked twice at once, nor by an answer to a question that was closed', async () => {
    const t = open(OURS, [anchors, driftwood]);
    const looking = t.shelving.review();
    t.shelving.back();
    await looking;
    expect(t.shelving.now).toMatchObject({ review: false, shown: undefined });
    await Promise.all([t.shelving.addReady(), t.shelving.addReady()]);
    expect(t.sent).toHaveLength(1);
  });
});

describe('one that was shared somewhere else, before the lists here know', () => {
  it('isn’t one’s own any more, and goes on the shelf with the others', async () => {
    const t = open(OURS, [anchors, currents]);
    t.says.set('anchors', { already: true });
    await t.shelving.review();
    expect(t.ids(t.shelving.now.own)).toEqual(['currents']);
    expect(t.ids(t.shelving.now.ready)).toEqual(['anchors']);
    expect([...t.shelving.now.elsewhere]).toEqual(['anchors']);
    t.shelving.back();
    expect(t.ids(t.shelving.now.own)).toEqual(['currents']);
    // Private again by the next time it's asked.
    t.says.delete('anchors');
    await t.shelving.review();
    expect(t.ids(t.shelving.now.own)).toEqual(['anchors', 'currents']);
  });

  it('isn’t counted as shared by you', async () => {
    const t = open(OURS, [anchors, currents]);
    await t.shelving.review();
    t.tickAll();
    t.says.set('anchors', { already: true });
    t.client.addManyToShelf.mockRejectedValueOnce(new ApiError(503, 'busy', 'Try later.', null));
    await t.shelving.shareAndAdd();
    expect([...t.shelving.now.shared]).toEqual(['currents']);
    expect([...t.shelving.now.elsewhere]).toEqual(['anchors']);
    expect(t.shelving.now.again).toBe(true);
    await t.shelving.addReady();
    expect(t.sent.at(-1)).toEqual({ to: 'ours', ids: ['anchors', 'currents'] });
  });
});

describe('any shelf', () => {
  it('takes one’s own as they are, and goes on without one that is gone', async () => {
    const t = open(MINE, [anchors, breakers]);
    expect(t.shelving.now.own).toEqual([]);
    t.says.set('breakers', 'gone');
    await t.shelving.addReady();
    expect(t.gone).toEqual(['breakers']);
    expect(t.shelving.now.problem).toBe(
      'One book isn’t in your library any more, so nothing was added. Try again for the rest.',
    );
    await t.shelving.addReady();
    expect(t.sent).toEqual([{ to: 'mine', ids: ['anchors'] }]);
  });

  it('takes many in as few requests as it can, and says how many went on when one fails', async () => {
    const many = Array.from({ length: SHELF_ADD_MAX + 1 }, (_, i) => book(`b${i}`));
    const t = open(MINE, many);
    t.client.addManyToShelf.mockImplementationOnce(async (to, ids) => {
      t.sent.push({ to, ids });
      t.client.addManyToShelf.mockRejectedValueOnce(new TypeError('fetch failed'));
      return { ok: true };
    });
    await t.shelving.addReady();
    expect(t.sent.map((s) => s.ids.length)).toEqual([SHELF_ADD_MAX]);
    expect(t.shelving.now.problem).toBe(
      '200 of 201 books were added. Your server didn’t answer. Check the connection, then try again.',
    );
  });

  it('takes them one by one on an older server, also when only its answer says that it is one', async () => {
    const t = open(MINE, [anchors, breakers], 18);
    await t.shelving.addReady();
    expect(t.sent).toEqual([
      { to: 'mine', ids: ['anchors'] },
      { to: 'mine', ids: ['breakers'] },
    ]);

    let level: number | undefined;
    const added: string[] = [];
    await putOnShelf(
      {
        serverLevel: () => level,
        addManyToShelf: async () => {
          level = 18;
          throw new ApiError(400, 'invalid', 'bookId is missing.', null);
        },
        addToShelf: async (_to, id) => (added.push(id), { ok: true }),
      },
      'mine',
      ['anchors', 'breakers'],
    );
    expect(added).toEqual(['anchors', 'breakers']);
  });
});

describe('a press', () => {
  it('does what the button said when the finger came down', () => {
    const pressed = createPresses();
    const did: string[] = [];
    const drawn = pressed('all', () => did.push('untick'));
    drawn.onPressIn();
    // It became another button under the finger.
    const redrawn = pressed('all', () => did.push('tick'));
    redrawn.onPress();
    expect(did).toEqual(['untick']);
    // The next one is about what is there now, also without a finger.
    redrawn.onPress();
    expect(did).toEqual(['untick', 'tick']);
  });

  it('is forgotten when it ends in nothing, as by scrolling', async () => {
    const pressed = createPresses();
    const did: string[] = [];
    const drawn = pressed('all', () => did.push('untick'));
    drawn.onPressIn();
    // (React Native says that it ended just before it says that it was a press.)
    drawn.onPressOut();
    drawn.onPress();
    expect(did).toEqual(['untick']);
    drawn.onPressIn();
    drawn.onPressOut();
    await new Promise((done) => setTimeout(done, 1));
    // From a screen reader, later.
    pressed('all', () => did.push('tick')).onPress();
    expect(did).toEqual(['untick', 'tick']);
  });
});
