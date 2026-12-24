/**
 * On a book that is shared, what others see changes only when the person says so: a file added to it starts hidden
 * from them, its owner can hide and show their own, and one that they can open stays.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { partOfBook } from '../src/services/access.js';
import {
  bookDetail,
  countsAsBook,
  editionsThatCount,
  inViewersBook,
} from '../src/services/books.js';
import { shareBook, shareEdition, stopSharingBook } from '../src/services/sharing.js';
import { readableEdition } from '../src/services/text.js';
import {
  agentAgrees,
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
  third,
} from './access-world.js';
import { addTo, place } from './added-world.js';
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
      'No file of this book that Carrel can open is shown',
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

describe('what others have of a shared book', () => {
  /** Only the audiobook is left for them. */
  const oneLeft = async () => {
    await hide(library.extra);
    await hide(library.ebook);
  };

  it.each(['hidden', 'removed', 'made a book of its own'])(
    'is not nothing after its last file is made a companion and then %s',
    async (what) => {
      await oneLeft();
      await refused(
        (async () => {
          await asOwner('PATCH', `/editions/${library.audiobook}`, { extent: 'companion' });
          if (what === 'hidden') await hide(library.audiobook);
          if (what === 'removed') await asOwner('DELETE', `/editions/${library.audiobook}`);
          if (what === 'made a book of its own')
            await asOwner('POST', `/editions/${library.audiobook}/separate`);
        })(),
        /^409 .*last_shared/,
      );
      expect(await files(asOther)).toEqual([library.audiobook]);
    },
  );

  it('keeps the companion they have while the full files are hidden', async () => {
    await ctx.sql`update editions set extent = 'companion' where id = ${library.extra}::uuid`;
    await ctx.sql`update editions set hidden_at = now() where id <> ${library.extra}::uuid and book_id = ${library.book}::uuid`;
    expect(await files(asOther)).toEqual([library.extra]);
    await refused(hide(library.extra), /^409 .*only file/);
    await refused(asOwner('DELETE', `/editions/${library.extra}`), /^409 .*only file/);
    await refused(asOwner('POST', `/editions/${library.extra}/separate`), /^409 .*only file/);
    // It is the book for them: their place in it counts.
    await asOther('PUT', `/progress/${library.extra}`, place(library.extra, 0.4));
    expect((await asOther('GET', `/books/${library.book}`)).furthest).toBe(0.4);
  });

  it('is one of two changes made at once, never neither', async () => {
    await hide(library.ebook);
    const done = await Promise.allSettled([
      hide(library.extra),
      asOwner('POST', `/editions/${library.audiobook}/separate`),
    ]);
    expect(done.filter((x) => x.status === 'rejected')).toHaveLength(1);
    expect(await files(asOther)).toHaveLength(1);
  });

  it('is not removed as a second copy', async () => {
    await oneLeft();
    await ctx.sql`update needs_look set edition_id = ${library.audiobook}, book_id = ${library.book}
      where id = ${library.look}`;
    await refused(
      asOwner('POST', `/needs-a-look/${library.look}`, { action: 'merge' }),
      /^409 .*last_shared/,
    );
  });

  it('is something Carrel can open', async () => {
    await shareBook(owner.ctx, library.other);
    const [original] = await files(asOwner, library.other);
    const upload = (await asOwner('POST', '/uploads?name=stored.mobi', Buffer.from('stored'))).id;
    await asOwner('POST', `/books/${library.other}/editions`, {
      files: [{ upload }],
      share: true,
    });
    await refused(hide(original!), /^409 .*only file/);
    // Nor can a book with nothing to open become shared.
    await stopSharingBook(owner.ctx, library.other);
    await ctx.sql`update editions set format = 'other' where id = ${original!}::uuid`;
    await expect(shareBook(owner.ctx, library.other)).rejects.toThrow('can’t open any file');
    await ctx.sql`delete from editions where book_id = ${library.other}::uuid`;
    await expect(shareBook(owner.ctx, library.other)).rejects.toThrow('no files');
  });

  it('stays as it is when it already had nothing to open', async () => {
    await ctx.sql`update editions set format = 'other', kind = 'ebook' where book_id = ${library.book}::uuid`;
    await hide(library.extra);
    await asOwner('PATCH', `/editions/${library.ebook}`, { extent: 'companion' });
  });
});

describe('a file the owner keeps to themselves', () => {
  it('is theirs to open like any other', async () => {
    await hide(library.audiobook);
    await asOwner('PUT', `/progress/${library.audiobook}`, place(library.audiobook, 0.89));
    const mine = await asOwner('GET', `/books/${library.book}`);
    expect(mine.preferred.audiobook).toBe(library.audiobook);
    expect(mine.listening.editionId).toBe(library.audiobook);
    expect(mine.furthest).toBe(0.89);
    expect(mine.readAlongs.length).toBeGreaterThan(0);
    const theirs = await asOther('GET', `/books/${library.book}`);
    expect(theirs.preferred.audiobook).toBeUndefined();
    expect(theirs.readAlongs).toEqual([]);
  });

  it('is the text an agent reads for them', async () => {
    const id = await addTo(asOwner, library.other, 'test.epub', 'Private', { preferred: true });
    await shareBook(owner.ctx, library.other);
    await hide(id);
    expect((await readableEdition(owner.ctx, library.other)).id).toBe(id);
    expect((await readableEdition(other.ctx, library.other)).id).not.toBe(id);
  });

  it('is in their book by the same rule in the database and out of it', async () => {
    const theirs = await addTo(asOther, library.book, 'c.epub', 'Pip’s copy');
    await shareEdition(other.ctx, theirs, true);
    await hide(theirs);
    await hide(library.extra);
    for (const p of [owner, other, third]) {
      const rows = await ctx.sql<{ id: string }[]>`
        select e.id from editions e where e.book_id = ${library.book}::uuid and ${partOfBook(p.ctx, 'e')}`;
      const counted = await ctx.sql<{ id: string }[]>`
        select e.id from editions e where e.book_id = ${library.book}::uuid and ${partOfBook(p.ctx, 'e')}
          and ${countsAsBook(p.ctx)}`;
      const { editions } = await bookDetail(p.ctx, library.book);
      expect(
        editions
          .filter(inViewersBook)
          .map((e) => e.id)
          .sort(),
      ).toEqual(rows.map((r) => r.id).sort());
      expect(
        editionsThatCount(editions)
          .map((e) => e.id)
          .sort(),
      ).toEqual(counted.map((r) => r.id).sort());
    }
  });
});

describe('showing a file of a book that isn’t shared any more', () => {
  it('promises no undo that would be refused', async () => {
    await hide(library.extra);
    await stopSharingBook(owner.ctx, library.book);
    const args = { edition_id: library.extra, to: 'show' };
    expect(await agentAgrees(owner, 'set_edition_sharing', args)).not.toContain('to: hide');
  });
});

describe('showing a full file next to a companion', () => {
  it('promises no undo that would be refused', async () => {
    await shareBook(owner.ctx, library.other);
    const [old] = await files(asOwner, library.other);
    await asOwner('PATCH', `/editions/${old}`, { extent: 'companion' });
    const full = await addTo(asOwner, library.other, 'new.epub', 'New full');
    const look = await asOwner('POST', '/preview', {
      operation: 'setEditionHidden',
      input: { id: full, hidden: false },
    });
    expect(look.effects.undo).toEqual({ how: 'none' });
    const said = await agentAgrees(owner, 'set_edition_sharing', { edition_id: full, to: 'show' });
    expect(said).not.toContain('to: hide');
    await refused(hide(full), /last_shared/);
  });
});

describe('a video without any sound under an audiobook’s name', () => {
  it('is refused as an upload', async () => {
    const file = path.join(ctx.config.workDir, 'silent.m4b');
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=red:s=20x20',
      '-frames:v',
      '1',
      '-c:v',
      'mjpeg',
      '-f',
      'mp4',
      file,
    ]);
    const upload = (await asOwner('POST', '/uploads?name=silent.m4b', readFileSync(file))).id;
    await refused(
      asOwner('POST', `/books/${library.book}/editions`, { files: [{ upload }] }),
      /unreadable/,
    );
  });
});

describe('the cover of a file added to a shared book', () => {
  const cover = async () => (await asOther('GET', `/books/${library.book}`)).coverUrl;

  it('comes to the book only when the file is shown', async () => {
    await ctx.sql`update books set cover_path = null, cover_sm_path = null where id = ${library.book}::uuid`;
    const file = path.join(ctx.config.workDir, 'picture.jpg');
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=red:s=300x450',
      '-frames:v',
      '1',
      file,
    ]);
    const book = epub('C', 'Pip', ['One.'], readFileSync(file));
    const upload = (await asOwner('POST', '/uploads?name=c.epub', book)).id;
    const id = (await asOwner('POST', `/books/${library.book}/editions`, { files: [{ upload }] }))
      .id;
    expect(await cover()).toBeUndefined();
    await hide(id, false);
    expect(await cover()).toBeDefined();
  });

  it('stays with that file when it leaves the book while its text is read', async () => {
    await ctx.sql`update books set cover_path = null, cover_sm_path = null where id = ${library.book}::uuid`;
    const file = path.join(ctx.config.workDir, 'split.jpg');
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=blue:s=300x450',
      '-frames:v',
      '1',
      file,
    ]);
    const book = epub('D', 'Pip', ['Two.'], readFileSync(file));
    const upload = (await asOwner('POST', '/uploads?name=d.epub', book)).id;
    let adding: Promise<unknown> | undefined;
    await ctx.sql.begin(async (tx) => {
      // Holds the add at the step between the new edition and its cover.
      await tx`lock table text_segments in share mode`;
      adding = asOwner('POST', `/books/${library.book}/editions`, {
        files: [{ upload }],
        title: 'On its way out',
      });
      const added = await vi.waitFor(
        async () => {
          const [e] = await ctx.sql`select id from editions where title = 'On its way out'`;
          expect(e).toBeDefined();
          return e!.id as string;
        },
        { timeout: 4000, interval: 20 },
      );
      await asOwner('POST', `/editions/${added}/separate`);
    });
    await adding;
    expect(await cover()).toBeUndefined();
  });
});
