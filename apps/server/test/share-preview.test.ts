/**
 * Before books are shared: what everyone will see is listed, what can't be shared is said, and what was looked at is
 * checked again when saving.
 */
import type { BookDetail, SetBookSharingEffects } from '@carrel/shared';
import { AGREED_HEADER, effectWords } from '@carrel/shared';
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
  other,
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

describe('a chapter recorded again', () => {
  /** A new recording under the same name in place of the first chapter. The list of files reads as before. */
  const replace = () =>
    asOwner('POST', `/editions/${library.audiobook}/segments`, {
      segments: [{ replace: 0, upload: library.audio, title: 'Another take' }],
    });
  const audiobook = (book: BookDetail) => book.editions.find((e) => e.id === library.audiobook)!;
  const fetchAs = (who: typeof owner, path: string, headers: Record<string, string> = {}) =>
    app.request(`${ORIGIN}/api/v1${path}`, {
      headers: { authorization: `Bearer ${who.session}`, ...headers },
    });

  it('isn’t shared by a yes to what was there before', async () => {
    const before = await look([library.book]);
    await replace();
    const after = await look([library.book]);
    // Only the book's fingerprint tells them apart.
    const seen = (book: (typeof before.books)[number]) => ({ ...book, fingerprint: undefined });
    expect(seen(after.books[0]!)).toEqual(seen(before.books[0]!));
    expect(after.books[0]!.fingerprint).not.toBe(before.books[0]!.fingerprint);
    expect((await share([library.book], before.mark)).status).toBe(409);
  });

  it('doesn’t go to others with the recording it took the place of', async () => {
    await replace();
    await shareBook(owner.ctx, library.book);
    const mine = audiobook((await asOwner('GET', `/books/${library.book}`)) as BookDetail);
    const old = mine.replacedFiles![0]!.id;
    const theirs = audiobook((await asOther('GET', `/books/${library.book}`)) as BookDetail);
    expect(theirs.replacedFiles ?? []).toEqual([]);
    for (const [who, status] of [
      [owner, 200],
      [other, 404],
    ] as const) {
      expect((await fetchAs(who, `/files/${old}`)).status).toBe(status);
      const link = await app.request(`${ORIGIN}/api/v1/files/${old}/link`, {
        method: 'POST',
        headers: { authorization: `Bearer ${who.session}` },
      });
      expect(link.status).toBe(status);
    }
    expect((await fetchAs(other, `/files/${old}`, { range: 'bytes=0-3' })).status).toBe(404);
    const links = await agentSays(other, 'get_download_links', {
      edition_id: library.audiobook,
    });
    expect(links).toContain(theirs.files[0]!.id);
    expect(links).not.toContain(old);
    expect(
      await agentSays(owner, 'get_download_links', {
        edition_id: library.audiobook,
      }),
    ).toContain(old);
  });
});

describe('what goes along with a file', () => {
  it('is said on the line of that file', async () => {
    const { effects } = await asOwner('POST', '/preview', {
      operation: 'setBookSharing',
      input: { bookIds: [library.book], shared: true },
    });
    const files = (effects as SetBookSharingEffects).books[0]!.files!;
    expect(files.filter((f) => f.transcript && f.readAlong)).toHaveLength(1);
    expect(effectWords(effects).paragraphs.join('\n')).toContain('with transcript and read-along');
  });
});

describe('books of which none can be shared', () => {
  const block = async () => {
    await ctx.sql`delete from editions where book_id = ${library.other}::uuid`;
    await hidden(library.extra);
    await hidden(library.audiobook);
    // What is left to show can only be downloaded.
    await ctx.sql`update editions set format = 'other' where id = ${library.ebook}::uuid`;
  };

  it('are each named with their own reason', async () => {
    await block();
    const res = await share([library.book, library.other]);
    expect(res.status).toBe(409);
    const { error } = (await res.json()) as { error: { message: string } };
    expect(error.message).toContain('There are no files in this book');
    expect(error.message).toContain('No file of this book that Carrel can open is shown');
  });

  it('are so to an agent too', async () => {
    await block();
    const said = await agentSays(owner, 'set_book_sharing', {
      book_ids: [library.book, library.other],
      shared: true,
    }).catch((e: Error) => e.message);
    expect(said).toContain('There are no files in this book');
    expect(said).toContain('No file of this book that Carrel can open is shown');
  });
});
