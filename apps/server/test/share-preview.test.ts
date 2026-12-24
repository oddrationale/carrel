/**
 * Before books are shared: what everyone will see is listed, what can't be shared is said, and what was looked at is
 * checked again when saving.
 */
import type { SetBookSharingEffects } from '@carrel/shared';
import { AGREED_HEADER } from '@carrel/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vite-plus/test';
import { shareBook } from '../src/services/sharing.js';
import {
  agentSays,
  app,
  asOther,
  asOwner,
  ctx,
  library,
  ORIGIN,
  owner,
  reset,
  startWorld,
  stopWorld,
} from './access-world.js';

beforeAll(() => startWorld('share_preview'));
afterAll(stopWorld);
beforeEach(reset);

const look = async (bookIds: string[]) => {
  const { effects, mark } = await asOwner('POST', '/preview', {
    operation: 'setBookSharing',
    input: { bookIds, shared: true },
  });
  return { books: (effects as SetBookSharingEffects).books, mark: mark as string };
};
const of = async (id: string) => (await look([id])).books[0]!;
const share = (bookIds: string[], mark?: string) =>
  app.request(`${ORIGIN}/api/v1/books/sharing`, {
    method: 'PUT',
    headers: {
      authorization: `Bearer ${owner.session}`,
      'content-type': 'application/json',
      ...(mark ? { [AGREED_HEADER]: mark } : {}),
    },
    body: JSON.stringify({ bookIds, shared: true }),
  });
const hidden = (id: string) =>
  ctx.sql`update editions set hidden_at = now() where id = ${id}::uuid`;

describe('looking at what sharing a book would show', () => {
  it('lists the files others will see, and apart from them what stays one’s own', async () => {
    await hidden(library.extra);
    const b = await of(library.book);
    expect(b.files!.map((f) => [f.id, f.kind, f.opens])).toEqual([
      [library.ebook, 'ebook', true],
      [library.audiobook, 'audiobook', true],
    ]);
    expect(b.files![0]!.label).toBe('EPUB');
    expect(b.hidden.map((e) => e.id)).toEqual([library.extra]);
    expect(b).not.toHaveProperty('cannot');
    // Nobody sees anything by having looked.
    await expect(asOther('GET', `/books/${library.book}`)).rejects.toThrow('404');
  });

  it('marks what can only be downloaded', async () => {
    await ctx.sql`update editions set format = 'other' where id = ${library.ebook}::uuid`;
    const b = await of(library.book);
    expect(b.files!.find((f) => f.id === library.ebook)!.opens).toBe(false);
  });

  it.each([
    [
      'cannot_open',
      () =>
        ctx.sql`update editions set format = 'other', kind = 'ebook' where book_id = ${library.book}::uuid`,
    ],
    [
      'all_hidden',
      () => ctx.sql`update editions set hidden_at = now() where book_id = ${library.book}::uuid`,
    ],
    ['no_files', () => ctx.sql`delete from editions where book_id = ${library.book}::uuid`],
  ])('says why a book can’t be shared: %s', async (why, make) => {
    await make();
    expect((await of(library.book)).cannot).toBe(why);
    expect((await share([library.book])).status).toBe(409);
  });

  it('shares the others when one of several can’t be', async () => {
    await ctx.sql`delete from editions where book_id = ${library.book}::uuid`;
    const { books, mark } = await look([library.book, library.other]);
    expect(books.filter((b) => b.cannot)).toHaveLength(1);
    const res = await share([library.book, library.other], mark);
    expect(await res.json()).toEqual({ failed: [library.book] });
    await asOther('GET', `/books/${library.other}`);
  });

  it('is checked again when saving', async () => {
    const { mark } = await look([library.book]);
    await hidden(library.extra);
    const res = await share([library.book], mark);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: { code: 'changed' } });
    await expect(asOther('GET', `/books/${library.book}`)).rejects.toThrow('404');
    expect((await share([library.book], (await look([library.book])).mark)).status).toBe(200);
    await asOther('GET', `/books/${library.book}`);
  });

  it('isn’t asked of an app from before, which shares as it did', async () => {
    expect((await share([library.book])).status).toBe(200);
  });

  it('says nothing about files for a book that is shared already', async () => {
    await shareBook(owner.ctx, library.book);
    expect(await of(library.book)).not.toHaveProperty('files');
  });
});

describe('an agent sharing a book', () => {
  const ask = () =>
    agentSays(owner, 'set_book_sharing', { book_ids: [library.book], shared: true }).then(
      (said) => `done: ${said}`,
      (e: Error) => e.message,
    );

  it('is told what everyone will see, to tell the person', async () => {
    await hidden(library.extra);
    const said = await ask();
    expect(said).toContain('Nothing was changed');
    expect(said).toContain('Everyone will see in');
    expect(said).toContain('EPUB');
    expect(said).toContain('hidden from others');
  });

  it('is told at once when there is nothing to share', async () => {
    await ctx.sql`delete from editions where book_id = ${library.book}::uuid`;
    const said = await ask();
    expect(said).toContain('There are no files in this book');
    expect(said).not.toContain('code');
  });
});
