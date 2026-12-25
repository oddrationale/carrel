import { ApiError, forShelf, newlyShared, shelve, type SharingBook } from '@carrel/client';
import { SHELF_ADD_MAX } from '@carrel/shared';
import { expect, it, vi } from 'vite-plus/test';

/** Putting books on a shelf, in the web app and the Android app. */
const shelf = { id: 'mine', name: 'At sea' };
const message = (e: unknown) => (e instanceof ApiError ? e.message : 'No connection.');

function server(here: string[] = []) {
  const sent: string[][] = [];
  return {
    sent,
    addManyToShelf: vi.fn(async (_to: string, ids: string[]) => (sent.push(ids), { ok: true })),
    books: vi.fn(async () => ({ items: here.map((id) => ({ id })), total: here.length })),
  } as any;
}

it('takes many in as few requests as it can, and says how many went on when one fails', async () => {
  const many = Array.from({ length: SHELF_ADD_MAX + 1 }, (_, i) => `b${i}`);
  const t = server();
  expect(await shelve(t, shelf, many, 0, message)).toEqual({
    done: true,
    text: 'Added to At sea.',
    gone: [],
  });
  expect(t.sent.map((ids: string[]) => ids.length)).toEqual([SHELF_ADD_MAX, 1]);
  t.addManyToShelf.mockResolvedValueOnce({ ok: true }).mockRejectedValueOnce(new TypeError('…'));
  expect(await shelve(t, shelf, many, 0, message)).toMatchObject({
    done: false,
    text: '200 of 201 books were added. No connection.',
  });
});

it('says which have gone, and what was shared before it failed', async () => {
  const t = server(['anchors']);
  t.addManyToShelf.mockRejectedValueOnce(new ApiError(404, 'not_found', 'Gone.', null));
  expect(await shelve(t, shelf, ['anchors', 'breakers'], 1, message)).toEqual({
    done: false,
    text: 'Shared 1 book, but can’t add to the shelf. 1 book is no longer in your library. Try again to add the others.',
    gone: ['breakers'],
  });
});

it('shares nothing for a shelf before the server has said what others will see', () => {
  const says = (id: string, over: object = {}) => [id, { id, already: false, ...over }] as const;
  const shown = new Map([
    says('own'),
    says('shared', { already: true }),
    says('empty', { cannot: 'no_files' }),
  ]) as unknown as Map<string, SharingBook>;
  const ids = ['own', 'shared', 'empty', 'gone'];
  expect(forShelf(ids, shown)).toEqual({ toShare: ['own'], already: ['shared'] });
  expect(forShelf(ids, undefined)).toEqual({ toShare: [], already: [] });
});

it('doesn’t count those as shared that were shared before', () => {
  expect(newlyShared({ done: ['anchors', 'breakers'], already: ['breakers'] })).toBe(1);
});
