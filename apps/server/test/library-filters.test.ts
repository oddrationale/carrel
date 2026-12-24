/**
 * What a list says of each book's formats, narrowing by them and by who sees a book, and saved views: for three
 * people, one of whom has files of their own on another's book. A column and a filter must say the same.
 */
import { randomUUID } from 'node:crypto';
import {
  VIEWS_MAX,
  type BookDetail,
  type BookFormat,
  type BooksResponse,
  type LibraryHome,
  type SearchResult,
  type ViewsResponse,
} from '@carrel/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vite-plus/test';
import { putAlignment } from '../src/services/derived.js';
import { shareBook } from '../src/services/sharing.js';
import {
  asOther,
  asOwner,
  asThird,
  ctx,
  ids,
  library,
  other,
  owner,
  resetWithThree,
  startWorld,
  stopWorld,
  thirdLibrary,
} from './access-world.js';

beforeAll(() => startWorld('filters'));
afterAll(stopWorld);
beforeEach(async () => {
  await resetWithThree();
  await shareBook(owner.ctx, library.book);
});

type As = typeof asOwner;

async function addFile(
  book: string,
  format: 'epub' | 'pdf' | 'mp3',
  more: { by?: string; shared?: boolean; hidden?: boolean; extent?: 'companion' } = {},
): Promise<string> {
  const kind = format === 'mp3' ? 'audiobook' : 'ebook';
  const [e] = await ctx.sql<{ id: string }[]>`
    insert into editions (book_id, kind, format, title, content_hash, duration_ms, added_by, shared_at, hidden_at, extent)
    values (${book}::uuid, ${kind}, ${format}, 'Another file', ${randomUUID()}, ${kind === 'audiobook' ? 1000 : null},
      ${more.by ?? null}, ${more.shared ? new Date() : null}, ${more.hidden ? new Date() : null},
      ${more.extent ?? 'full'}) returning id`;
  return e!.id;
}

/** The formats a person is told of a book, or undefined when it isn't in their list. */
async function formats(as: As, book: string, narrow = ''): Promise<BookFormat[] | undefined> {
  const list: BooksResponse = await as('GET', `/books?limit=500${narrow}`);
  expect(list.total).toBe(list.items.length);
  return list.items.find((b) => b.id === book)?.formats;
}

/** For each format, what the filter says agrees with what the column says, for everything in one's list. */
async function agrees(as: As) {
  const all: BooksResponse = await as('GET', '/books?limit=500');
  for (const format of ['ebook', 'pdf', 'audiobook', 'readalong'] as const) {
    const has: BooksResponse = await as('GET', `/books?limit=500&has=${format}`);
    const lacks: BooksResponse = await as('GET', `/books?limit=500&lacks=${format}`);
    const said = all.items.filter((b) => b.formats!.includes(format)).map((b) => b.id);
    expect(has.items.map((b) => b.id)).toEqual(said);
    expect(has.total).toBe(said.length);
    expect(lacks.total).toBe(all.total - said.length);
    expect(lacks.items.some((b) => said.includes(b.id))).toBe(false);
  }
  const home: LibraryHome = await as('GET', '/library/home');
  expect([...home.formats!].sort()).toEqual(
    [...new Set(all.items.flatMap((b) => b.formats!))].sort(),
  );
}

describe('formats go by the files a person can see', () => {
  const ownEbooksGone = () =>
    ctx.sql`delete from editions where book_id = ${library.book}::uuid and kind = 'ebook'`;

  it('says an ebook only of the person who alone sees it, on a shared audiobook', async () => {
    await ownEbooksGone();
    await addFile(library.book, 'epub', { by: ids.other });
    expect(await formats(asOther, library.book)).toEqual(['ebook', 'audiobook']);
    for (const as of [asOwner, asThird]) {
      expect(await formats(as, library.book)).toEqual(['audiobook']);
      expect(await formats(as, library.book, '&has=ebook')).toBeUndefined();
      expect(await formats(as, library.book, '&has=ebook,audiobook')).toBeUndefined();
      expect(await formats(as, library.book, '&has=audiobook&lacks=ebook')).toEqual(['audiobook']);
      const [book] = ((await as('GET', '/books?limit=500')) as BooksResponse).items.filter(
        (b) => b.id === library.book,
      );
      expect(book!.hasEbook).toBe(false);
    }
    expect(await formats(asOther, library.book, '&has=ebook,audiobook')).toBeDefined();
    expect(await formats(asOther, library.book, '&lacks=ebook')).toBeUndefined();
    for (const as of [asOwner, asOther, asThird]) await agrees(as);
  });

  it('tells a PDF apart, and leaves out one that the book’s owner hid', async () => {
    await addFile(library.book, 'pdf', { by: ids.other, shared: true });
    for (const as of [asOwner, asOther, asThird])
      expect(await formats(as, library.book)).toContain('pdf');
    await ctx.sql`update editions set hidden_at = now() where book_id = ${library.book}::uuid and format = 'pdf'`;
    for (const as of [asOwner, asThird]) {
      expect(await formats(as, library.book)).not.toContain('pdf');
      expect(await formats(as, library.book, '&has=pdf')).toBeUndefined();
    }
    // Whoever added it keeps it.
    expect(await formats(asOther, library.book, '&has=pdf')).toContain('pdf');
    for (const as of [asOwner, asOther, asThird]) await agrees(as);
  });

  it('says read-along only to those who see both of its files', async () => {
    for (const as of [asOwner, asThird])
      expect(await formats(as, library.book)).toContain('readalong');
    await ctx.sql`delete from derived_items where kind = 'read_along' and book_id = ${library.book}::uuid`;
    const theirs = await addFile(library.book, 'mp3', { by: ids.other });
    await putAlignment(other.ctx, theirs, {
      ebookEditionId: library.ebook,
      granularity: 'paragraph',
      coverage: 1,
      spans: [{ href: 'c1.xhtml', para: 0, startMs: 0, endMs: 500 }],
      provenance: { madeBy: 'owner' },
    });
    expect(await formats(asOther, library.book, '&has=readalong')).toContain('readalong');
    for (const as of [asOwner, asThird]) {
      expect(await formats(as, library.book)).not.toContain('readalong');
      expect(await formats(as, library.book, '&has=readalong')).toBeUndefined();
    }
    for (const as of [asOwner, asOther, asThird]) await agrees(as);
  });

  it('doesn’t count what goes with a book, unless it has nothing else', async () => {
    await addFile(library.book, 'pdf', { extent: 'companion' });
    expect(await formats(asOwner, library.book)).not.toContain('pdf');
    await ctx.sql`delete from editions where book_id = ${library.other}::uuid`;
    await addFile(library.other, 'pdf', { extent: 'companion' });
    expect(await formats(asOwner, library.other)).toEqual(['pdf']);
  });
});

describe('narrowing by who sees a book', () => {
  const listed = async (as: As, query: string) =>
    ((await as('GET', `/books?limit=500&${query}`)) as BooksResponse).items.map((b) => b.id);

  it('tells one’s own private books from those everyone sees', async () => {
    expect(await listed(asOwner, 'audience=private')).toEqual([library.other]);
    expect(await listed(asOwner, 'audience=everyone')).toEqual([library.book]);
    expect((await listed(asThird, 'audience=private')).sort()).toEqual(
      [thirdLibrary.book, thirdLibrary.other].sort(),
    );
    expect(await listed(asThird, 'audience=everyone')).toEqual([library.book]);
    // Audiobooks not shared
    expect(await listed(asOwner, 'has=audiobook&audience=private')).toEqual([]);
    expect(await listed(asThird, 'has=audiobook&audience=private')).toEqual([thirdLibrary.book]);
  });

  it('narrows a search the same way, and never to another person’s own', async () => {
    const found = async (as: As, narrow: string) => {
      const r: SearchResult = await as('GET', `/search?q=road&limit=100&${narrow}`);
      return [...new Set(r.passageTotalsByBook.map((t) => t.bookId))].sort();
    };
    expect(await found(asOwner, 'audience=private')).toEqual([library.other]);
    expect(await found(asThird, 'audience=everyone&has=audiobook')).toEqual([library.book]);
    expect(await found(asThird, `audience=private&sharedBy=${ids.owner}`)).toEqual([]);
    expect(await found(asThird, 'lacks=audiobook')).toEqual([thirdLibrary.other]);
  });

  it('refuses a format it doesn’t know', async () => {
    for (const query of ['has=vinyl', 'lacks=', 'has=ebook,', 'audience=nobody'])
      await expect(asOwner('GET', `/books?${query}`)).rejects.toThrow(/^400 /);
  });
});

/**
 * A file that someone added to the owner's book, which the owner hid, after whoever added it has left: it is the
 * book's now (leaving.ts), still hidden. Nobody's name is on it, and it must stay left out all the same.
 */
describe('a hidden file that came from someone who left', () => {
  async function inherited() {
    const id = await addFile(library.book, 'mp3', { hidden: true });
    await putAlignment(owner.ctx, id, {
      ebookEditionId: library.ebook,
      granularity: 'paragraph',
      coverage: 1,
      spans: [{ href: 'c1.xhtml', para: 0, startMs: 0, endMs: 500 }],
      provenance: { madeBy: 'owner' },
    });
    // Nothing else to listen to, so that the read-along is this file's alone.
    await ctx.sql`delete from editions where book_id = ${library.book}::uuid and kind = 'audiobook' and id <> ${id}::uuid`;
    await ctx.sql`update editions set source_edition_id = ${id}::uuid where id = ${library.ebook}::uuid`;
    return id;
  }

  it('gives the book no format and no read-along for others, and both to its owner', async () => {
    await inherited();
    expect(await formats(asOther, library.book)).toEqual(['ebook']);
    expect(await formats(asOther, library.book, '&has=readalong')).toBeUndefined();
    expect(await formats(asOther, library.book, '&has=audiobook')).toBeUndefined();
    expect(await formats(asOther, library.book, '&lacks=readalong')).toEqual(['ebook']);
    // It is one of the owner's files now, and they can open it like any they have hidden.
    expect(await formats(asOwner, library.book, '&has=readalong')).toContain('audiobook');
    expect(await formats(asOwner, library.book, '&has=audiobook')).toContain('ebook');
    expect(await formats(asOwner, library.book, '&lacks=audiobook')).toBeUndefined();
    for (const as of [asOwner, asOther]) await agrees(as);
  });

  it('is named as what a file was made from only to the owner, who still sees it', async () => {
    const hidden = await inherited();
    const source = async (as: As) =>
      ((await as('GET', `/books/${library.book}`)) as BookDetail).editions.find(
        (e) => e.id === library.ebook,
      )!.sourceEditionId;
    expect(await source(asOwner)).toBe(hidden);
    expect(await source(asOther)).toBeUndefined();
    expect(await source(asThird)).toBeUndefined();
  });
});

describe('saved views', () => {
  const views = async (as: As) => ((await as('GET', '/views')) as ViewsResponse).items;
  const save = (as: As, name: string, more: object = {}) =>
    as('POST', '/views', { name, filters: { has: 'audiobook', audience: 'private' }, ...more });
  const refused = (work: Promise<unknown>): Promise<string> =>
    work.then(
      () => 'done',
      (e: Error) => e.message,
    );

  it('keeps them to their person', async () => {
    const view = await save(asOwner, 'To share', { sort: 'added' });
    expect(await views(asOwner)).toContainEqual({
      id: view.id,
      name: 'To share',
      filters: { has: 'audiobook', audience: 'private' },
      sort: 'added',
    });
    for (const as of [asOther, asThird]) {
      expect((await views(as)).map((v) => v.name)).not.toContain('To share');
      expect(await refused(as('PATCH', `/views/${view.id}`, { name: 'Mine' }))).toMatch(/^404 /);
      expect(await refused(as('DELETE', `/views/${view.id}`))).toMatch(/^404 /);
    }
    // The same name is each person's to use.
    await save(asOther, 'To share');
    await asOwner('DELETE', `/views/${view.id}`);
    expect((await views(asOwner)).map((v) => v.name)).not.toContain('To share');
    expect((await views(asOther)).map((v) => v.name)).toContain('To share');
  });

  it('asks before a name is taken over, and renames to no name that is in use', async () => {
    const first = await save(asOwner, 'Listening');
    expect(await refused(save(asOwner, 'listening '))).toMatch(/^409 .*name_taken/);
    const again = await save(asOwner, 'listening', { filters: { has: 'pdf' }, replace: true });
    expect(again.id).toBe(first.id);
    expect((await views(asOwner)).find((v) => v.id === first.id)!.filters).toEqual({ has: 'pdf' });
    const second = await save(asOwner, 'Reading');
    expect(await refused(asOwner('PATCH', `/views/${second.id}`, { name: 'LISTENING' }))).toMatch(
      /^409 .*name_taken/,
    );
    const renamed = await asOwner('PATCH', `/views/${second.id}`, { name: 'Read next' });
    expect(renamed).toMatchObject({ id: second.id, name: 'Read next' });
    expect((await views(asOwner)).find((v) => v.id === second.id)).toMatchObject({
      name: 'Read next',
      filters: { has: 'audiobook' },
    });
  });

  it('loses none when two devices save at once, and stops at the most there can be', async () => {
    const before = (await views(asOwner)).length;
    await Promise.all(Array.from({ length: 8 }, (_, i) => save(asOwner, `At once ${i}`)));
    expect(await views(asOwner)).toHaveLength(before + 8);
    const twice = await Promise.all([1, 2].map(() => refused(save(asOwner, 'Only one'))));
    expect(twice.filter((r) => r === 'done')).toHaveLength(1);
    for (let i = (await views(asOwner)).length; i < VIEWS_MAX - 1; i++)
      await save(asOwner, `More ${i}`);
    const last = await Promise.all(['a', 'b'].map((n) => refused(save(asOwner, `Last ${n}`))));
    expect(last.filter((r) => r === 'done')).toHaveLength(1);
    expect(last.find((r) => r !== 'done')).toMatch(/^409 .*too_many_views/);
    expect(await views(asOwner)).toHaveLength(VIEWS_MAX);
    // One that is there can still be saved over.
    await save(asOwner, 'Only one', { replace: true });
  });

  it('takes a name of a sensible length only', async () => {
    for (const name of ['', '   ', 'x'.repeat(61)])
      expect(await refused(save(asOwner, name))).toMatch(/^400 /);
  });
});
