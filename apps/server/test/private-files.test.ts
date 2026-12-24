/**
 * On a book that is shared, what others see changes only when the person says so: a file added to it starts hidden
 * from them, its owner can hide and show their own, and one that they can open stays.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vite-plus/test';
import { shareBook, shareEdition, stopSharingBook } from '../src/services/sharing.js';
import {
  agentSays,
  app,
  asOther,
  asOwner,
  ctx,
  library,
  ORIGIN,
  owner,
  other,
  reset,
  startWorld,
  stopWorld,
} from './access-world.js';
import { addTo } from './added-world.js';
import { epub } from './make-epub.js';

beforeAll(() => startWorld('private_files'));
afterAll(stopWorld);
beforeEach(async () => {
  await reset();
  await shareBook(owner.ctx, library.book);
});

type As = typeof asOwner;
const files = async (as: As, book = library.book): Promise<string[]> =>
  (await as('GET', `/books/${book}`)).editions.map((e: any) => e.id);
const inList = async (as: As) =>
  (await as('GET', '/books')).items.find((b: any) => b.id === library.book);
const hide = (id: string, hidden = true) => asOwner('PUT', `/editions/${id}/hiding`, { hidden });
const refused = (request: Promise<unknown>, code: RegExp) => expect(request).rejects.toThrow(code);
const merge = (share?: boolean) =>
  asOwner('POST', `/books/${library.book}/merge`, {
    bookIds: [library.other],
    as: 'full',
    share,
  });

describe('a file added to a shared book', () => {
  it('starts hidden from others, unless the request shares it', async () => {
    const kept = await addTo(asOwner, library.book, 'a.epub', 'Kept');
    const shown = await addTo(asOwner, library.book, 'b.epub', 'Shown', { share: true });
    expect(await files(asOther)).toContain(shown);
    expect(await files(asOther)).not.toContain(kept);
    expect(await files(asOwner)).toEqual(expect.arrayContaining([kept, shown]));
    // The owner's list says how many only they see; nobody else hears of them.
    expect(await inList(asOwner)).toMatchObject({ onlyYou: 1 });
    expect(await inList(asOther)).not.toHaveProperty('onlyYou');
    await hide(kept, false);
    expect(await files(asOther)).toContain(kept);
    expect(await inList(asOwner)).not.toHaveProperty('onlyYou');
  });

  it('that was sent to the library and joins it says that only its owner sees it', async () => {
    const own = async (text: string) => {
      const file = epub('Workbook', 'Pip', [text]);
      const upload = (await asOwner('POST', '/uploads?name=w.epub', file)).id;
      return (await asOwner('POST', '/books', { files: [upload] })).book;
    };
    const first = await own('One.');
    expect(first).not.toHaveProperty('onlyYou');
    await shareBook(owner.ctx, first.id);
    expect(await own('Two.')).toMatchObject({ id: first.id, joined: true, onlyYou: true });
  });

  it('counts for nothing in a book that isn’t shared', async () => {
    await stopSharingBook(owner.ctx, library.book);
    await addTo(asOwner, library.book, 'a.epub', 'Kept');
    expect(await inList(asOwner)).not.toHaveProperty('onlyYou');
  });
});

describe('the owner’s files on a shared book', () => {
  it('can be hidden and shown', async () => {
    await hide(library.extra);
    expect(await files(asOther)).not.toContain(library.extra);
    expect(await files(asOwner)).toContain(library.extra);
    await hide(library.extra, false);
    expect(await files(asOther)).toContain(library.extra);
  });

  it('can only be hidden while it is shared', async () => {
    await stopSharingBook(owner.ctx, library.book);
    await refused(hide(library.extra), /^400 .*Only you see this book/);
  });

  it('keep one that others can open', async () => {
    await hide(library.extra);
    await hide(library.ebook);
    // Neither a file that only they see, nor one that someone else added, stands in for it.
    const theirs = await addTo(asOther, library.book, 'c.epub', 'Pip’s copy');
    await shareEdition(other.ctx, theirs, true);
    await refused(hide(library.audiobook), /^409 .*only file others can open/);
    await refused(asOwner('DELETE', `/editions/${library.audiobook}`), /^409 .*only file/);
    await refused(asOwner('POST', `/editions/${library.audiobook}/separate`), /^409 .*only file/);
    expect(await files(asOther)).toContain(library.audiobook);
    // Those that others don't see anyway can go.
    await asOwner('DELETE', `/editions/${library.extra}`);
    await hide(library.ebook, false);
    await hide(library.audiobook);
  });

  it('don’t take something under Study for the book', async () => {
    await ctx.sql`update editions set extent = 'companion' where id = ${library.extra}::uuid`;
    await hide(library.ebook);
    await refused(hide(library.audiobook), /^409 .*only file others can open/);
  });

  it('can’t be shared while all of them are hidden', async () => {
    await stopSharingBook(owner.ctx, library.book);
    await ctx.sql`update editions set hidden_at = now() where book_id = ${library.book}::uuid`;
    await expect(shareBook(owner.ctx, library.book)).rejects.toThrow(
      'Every file of this book is hidden',
    );
    await ctx.sql`update editions set hidden_at = null where id = ${library.ebook}::uuid`;
    await shareBook(owner.ctx, library.book);
  });
});

describe('joining a book into a shared one', () => {
  it('keeps from others what they couldn’t see before', async () => {
    const before = await files(asOther);
    const joined = await files(asOwner, library.other);
    await ctx.sql`update books set cover_path = null, cover_sm_path = null where id = ${library.book}::uuid`;
    await merge();
    expect(await files(asOther)).toEqual(before);
    expect(await files(asOwner)).toEqual(expect.arrayContaining(joined));
    expect(await asOther('GET', `/books/${library.book}`)).not.toHaveProperty('coverUrl');
  });

  it('shows it when the request shares it', async () => {
    const joined = await files(asOwner, library.other);
    await merge(true);
    expect(await files(asOther)).toEqual(expect.arrayContaining(joined));
  });

  it('asks an agent nothing when nobody else sees more, and says who sees what moved', async () => {
    const before = await files(asOther);
    const said = await agentSays(owner, 'move_into_book', {
      book_id: library.book,
      from_book_ids: [library.other],
      as: 'same_book',
    });
    expect(said).toMatch(/^Moved\./);
    expect(said).toContain('The files marked hidden are seen only by them');
    expect(await files(asOther)).toEqual(before);
  });
});

describe('a request with an access token that says `share`', () => {
  const send = (url: string, body: unknown) =>
    app.request(`${ORIGIN}/api/v1${url}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${owner.writeToken}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  it('shows nothing to others, on any route that takes it', async () => {
    const before = await files(asOther);
    const upload = (await asOwner('POST', '/uploads?name=a.epub', epub('A', 'Pip', ['One.']))).id;
    const added = await send(`/books/${library.book}/editions`, {
      files: [{ upload }],
      share: true,
    });
    expect(added.status).toBe(201);
    const merged = await send(`/books/${library.book}/merge`, {
      bookIds: [library.other],
      share: true,
    });
    expect(merged.status).toBe(403);
    const [look] = await ctx.sql<{ id: string }[]>`
      insert into needs_look (user_id, book_id, candidate_book_id, kind, title, reason, source_label, action)
      values (${owner.id}::uuid, ${library.other}::uuid, ${library.book}::uuid, 'uncertain_match', 'Doubt', 'Why',
        'Books', 'merge') returning id`;
    const settled = await send(`/needs-a-look/${look!.id}`, { action: 'merge', share: true });
    expect(settled.status).toBe(403);
    expect(await files(asOther)).toEqual(before);
  });
});
