/**
 * Shelves of the shared library, for three people who each have a library of their own. Everyone sees them, and
 * can put shared books on them. A private book never shows or counts on one, and nobody hears of another's own shelf.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vite-plus/test';
import { mergeBooks } from '../src/services/move-editions.js';
import { shareBook, stopSharingBook } from '../src/services/sharing.js';
import { hears, waiting } from './added-world.js';
import {
  asOther,
  asOwner,
  asThird,
  connectAs,
  ctx,
  everyRow,
  library,
  NAMES,
  other,
  otherLibrary,
  owner,
  requestsOf,
  resetWithThree,
  routes,
  startWorld,
  stopWorld,
  third,
  thirdLibrary,
  use,
  useAgreed,
  world,
  type Name,
  short,
} from './access-world.js';

beforeAll(() => startWorld('shelves'));
afterAll(stopWorld);

const AS = { owner: asOwner, other: asOther, third: asThird };
/** Pip's, in the shared library, with the owner's shared book on it. */
let shelf: string;

beforeEach(async () => {
  await resetWithThree();
  await shareBook(owner.ctx, library.book);
  shelf = (await asOther('POST', '/shelves', { name: 'For everyone', shared: true })).id;
  await put(asOther, shelf, library.book);
});

const put = (as: typeof asOther, id: string, book: string) =>
  as('POST', `/shelves/${id}/books`, { bookId: book });
const status = (work: Promise<unknown>): Promise<number> =>
  work.then(
    () => 200,
    (e: Error) => Number(e.message.slice(0, 3)),
  );
/** The books on the shared shelf, by its rows. */
const onIt = async (id = shelf) =>
  (await ctx.sql`select book_id from shelf_books where shelf_id = ${id}::uuid`)
    .map((r) => r.book_id as string)
    .sort();
/** What someone finds of the shared shelf, everywhere it shows. */
async function shows(name: Name) {
  const as = AS[name];
  const { items, shared } = await as('GET', '/shelves');
  const list = await as('GET', `/books?shelf=${shelf}`);
  const letters = await as('GET', `/library/letters?shelf=${shelf}`);
  expect(items.map((s: any) => s.id)).not.toContain(shelf);
  expect([list.total, letters.total]).toEqual([shared[0].bookCount, shared[0].bookCount]);
  expect(list.items).toHaveLength(list.total);
  return list.items.map((b: any) => b.id).sort() as string[];
}

// ---------------------------------------------------------------------------- who may do what

it('is seen by everyone, with who made it and whether they can change it', async () => {
  const seen = { id: shelf, name: 'For everyone', bookCount: 1, shared: true };
  const pip = { id: other.id, name: 'Pip' };
  expect((await asOther('GET', '/shelves')).shared).toEqual([{ ...seen, canChange: true }]);
  expect((await asOwner('GET', '/shelves')).shared).toEqual([
    { ...seen, canChange: true, madeBy: pip },
  ]);
  expect((await asThird('GET', '/shelves')).shared).toEqual([
    { ...seen, canChange: false, madeBy: pip },
  ]);
  for (const name of NAMES) {
    const { items } = await AS[name]('GET', '/shelves');
    expect(items).toEqual([
      {
        id: world(name).l.shelf,
        name: `${world(name).l.mark} shelf`,
        bookCount: 1,
        canChange: true,
      },
    ]);
    const b = await AS[name]('GET', `/books/${library.book}`);
    expect(b.sharedShelves).toEqual([{ id: shelf, name: 'For everyone' }]);
    expect(b.shelves).toEqual(
      name === 'owner' ? [{ id: library.shelf, name: `${library.mark} shelf` }] : [],
    );
  }
});

/** What each gets for a request about the shared shelf: the one who runs the server, its maker, and someone else. */
const ROUTES: Record<string, { body?: () => unknown; path?: () => string; answers: number[] }> = {
  'PATCH /shelves/:id': { body: () => ({ name: 'Another name' }), answers: [200, 200, 403] },
  'DELETE /shelves/:id': { answers: [200, 200, 403] },
  'POST /shelves/:id/books': { body: () => ({ bookId: library.other }), answers: [200, 200, 200] },
  'DELETE /shelves/:id/books': {
    body: () => ({ bookId: library.book }),
    answers: [200, 200, 200],
  },
  'DELETE /shelves/:id/books/:bookId': { path: () => `/${library.book}`, answers: [200, 200, 200] },
};
const TOOLS: [tool: string, args: () => object, may: boolean[]][] = [
  ['change_shelf', () => ({ name: 'Another name' }), [true, true, false]],
  ['change_shelf', () => ({ remove_book_ids: [library.book] }), [true, true, true]],
  // (The name first, so nothing is taken off either.)
  [
    'change_shelf',
    () => ({ name: 'Another name', remove_book_ids: [library.book] }),
    [true, true, false],
  ],
  ['delete_for_good', () => ({ what: 'shelf' }), [true, true, false]],
  ['add_to_shelf', () => ({ book_ids: [library.other] }), [true, true, true]],
];

describe('changing a shared shelf', () => {
  beforeEach(() => shareBook(owner.ctx, library.other));

  it('is for everyone who sees it, but renaming and deleting for whoever made it or runs the server', async () => {
    // (A new route about a shelf needs a line here.)
    expect(
      routes
        .map((r) => r.key)
        .filter((k) => k.includes('/shelves/'))
        .sort(),
    ).toEqual(Object.keys(ROUTES).sort());
    for (const [key, r] of Object.entries(ROUTES))
      for (const [i, name] of NAMES.entries()) {
        const [method, route] = key.split(' ') as [string, string];
        const url = route.replace(':id', shelf).replace('/:bookId', r.path?.() ?? '');
        const ask = () => AS[name](method, url, r.body?.());
        const rows = await everyRow();
        expect(await status(ask()), `${name}: ${key}`).toBe(r.answers[i]);
        if (r.answers[i] === 403) {
          await expect(ask()).rejects.toThrow('who runs this server, can rename or delete it');
          expect(await everyRow()).toEqual(rows);
        } else expect(await everyRow(), `${name}: ${key}`).not.toEqual(rows);
        await restore();
      }
  });

  it('is the same for their agents', async () => {
    for (const [i, name] of NAMES.entries()) {
      const client = await connectAs(world(name).p.writeToken);
      for (const [tool, args, may] of TOOLS) {
        const rows = await everyRow();
        const a = await useAgreed(client, tool, { shelf_id: shelf, ...args() });
        expect(a.isError, `${name}, ${tool}: ${a.text}`).toBe(!may[i]);
        if (a.isError) expect(await everyRow()).toEqual(rows);
        if (a.isError) expect(a.text).toContain('Only the person who made this shelf');
        else expect(a.text).toContain('the shared shelf “For everyone”');
        await restore();
      }
    }
  });

  /** The shelf as it was, also when it was deleted. */
  async function restore() {
    await ctx.sql`delete from shelves where user_id is null`;
    await ctx.sql`insert into shelves (id, made_by, name) values (${shelf}::uuid, ${other.id}::uuid, 'For everyone')`;
    await ctx.sql`insert into shelf_books (shelf_id, book_id) values (${shelf}::uuid, ${library.book}::uuid)`;
    await ctx.sql`delete from token_activity`;
  }
});

it('isn’t renamed or deleted by an app that would call it the person’s own', async () => {
  // (Apps below level 12 aren't told of it, but open one from a link.)
  for (const [name, p] of [
    ['owner', owner],
    ['other', other],
  ] as const)
    for (const level of [10, 11]) {
      const old = requestsOf(() => p, level);
      const rows = await everyRow();
      const refused =
        /^403 .*Everyone here sees this shelf\. Update Carrel to rename or delete it\./;
      await expect(old('PATCH', `/shelves/${shelf}`, { name: 'x' })).rejects.toThrow(refused);
      await expect(old('DELETE', `/shelves/${shelf}`)).rejects.toThrow(refused);
      expect(await everyRow()).toEqual(rows);
      // Their own as before.
      const own = world(name).l.shelf;
      expect((await old('PATCH', `/shelves/${own}`, { name: 'Mine' })).name).toBe('Mine');
      if (level === 11) await old('DELETE', `/shelves/${own}`);
    }
  await expect(requestsOf(() => third, 11)('DELETE', `/shelves/${shelf}`)).rejects.toThrow(
    'Only the person who made this shelf',
  );
});

it('says and records what an agent really put on a shelf or took off', async () => {
  await shareBook(owner.ctx, library.other);
  await ctx.sql`delete from token_activity`;
  const client = await connectAs(other.writeToken);
  const said = async (tool: string, ...book_ids: string[]) =>
    (
      await use(client, tool, {
        shelf_id: shelf,
        [tool === 'change_shelf' ? 'remove_book_ids' : 'book_ids']: book_ids,
      })
    ).text;
  const recorded = async () =>
    (await ctx.sql`select summary, book_id from token_activity order by id`).map((r) => [
      r.summary,
      r.book_id,
    ]);
  const [on, off] = [library.book, library.other];
  // Nothing changes: the same words for a book that isn't on it, one they can't see, and one that doesn't exist.
  await stopSharingBook(owner.ctx, library.other);
  const none = 'Nothing changed on the shared shelf “For everyone”: 1 book wasn’t on it.';
  for (const id of [otherLibrary.book, library.other, randomUUID()])
    expect(await said('change_shelf', id, id.toUpperCase())).toBe(none);
  expect(await said('add_to_shelf', on, on)).toBe(
    'Nothing changed on the shared shelf “For everyone”: 1 book was on it already.',
  );
  expect(await recorded()).toEqual([]);
  // One of two does.
  await shareBook(owner.ctx, library.other);
  expect(await said('add_to_shelf', off, on, off)).toBe(
    'Put 1 book on the shared shelf “For everyone”. Everyone on this server sees that. 1 book was on it already.',
  );
  expect(await said('change_shelf', off, off, randomUUID())).toBe(
    'Took 1 book off the shared shelf “For everyone”. 1 book wasn’t on it.',
  );
  expect(await recorded()).toEqual([
    ['Put 1 book on the shared shelf “For everyone”', off],
    ['Took 1 book off the shared shelf “For everyone”', off],
  ]);
});

it('doesn’t say that a book they can’t see any more is on someone’s own shelf', async () => {
  await put(asOther, otherLibrary.shelf, library.book);
  await stopSharingBook(owner.ctx, library.book);
  const rows = await everyRow();
  const client = await connectAs(other.writeToken);
  const take = async (id: string) =>
    (await use(client, 'change_shelf', { shelf_id: otherLibrary.shelf, remove_book_ids: [id] }))
      .text;
  expect(await take(library.book)).toBe(await take(randomUUID()));
  expect(await everyRow()).toEqual(rows);
});

it('says what an agent makes, and for whom', async () => {
  const client = await connectAs(other.writeToken);
  const own = await use(client, 'add_to_shelf', { new_shelf: 'Mine' });
  expect(own.text).toMatch(/^Made the shelf “Mine”\. shelf_id: \S+\nOnly the user sees it\.$/);
  const shared = await use(client, 'add_to_shelf', { new_shelf: 'Ours', shared: true });
  expect(shared.text).toContain('Made the shared shelf “Ours”. shelf_id: ');
  expect(shared.text).toContain('Everyone on this server sees it');
  const list = (
    await use(await connectAs(third.readToken), 'library_overview', { show: 'shelves' })
  ).text;
  expect(list).toContain(
    'Shelves of the shared library, which everyone on this server sees:\n- “For everyone” (1 book) · made by Pip · the user can’t rename or delete it',
  );
  expect(list).toContain('- “Ours” (0 books)');
  expect(list).not.toContain('Mine');
  const book = await use(await connectAs(third.readToken), 'get_book', { book_id: library.book });
  expect(book.text).toContain('On shelves of the shared library: “For everyone”');
});

// ---------------------------------------------------------------------------- private books

it('takes no book that isn’t shared, and says so only to whoever has it', async () => {
  const rows = await everyRow();
  await expect(put(asOther, shelf, otherLibrary.book)).rejects.toThrow(
    /^409 .*“Nantucket Nights” isn’t shared, so it can’t go on a shelf that everyone sees/,
  );
  await expect(put(asOther, shelf, library.other)).rejects.toThrow(/^404 .*Book not found/);
  await expect(put(asOwner, shelf, otherLibrary.book)).rejects.toThrow(/^404 .*Book not found/);
  // One of several: then none goes on it.
  const client = await connectAs(other.writeToken);
  const said = await use(client, 'add_to_shelf', {
    shelf_id: shelf,
    book_ids: [library.book, otherLibrary.book],
  });
  expect(said).toMatchObject({ isError: true });
  expect(said.text).toContain('“Nantucket Nights” isn’t shared');
  expect(await everyRow()).toEqual(rows);
});

it('never shows or counts a private book, whatever is in the table', async () => {
  // (As when an older version stopped sharing them.)
  const hidden = [library, otherLibrary, thirdLibrary].flatMap((l) => [l.other, l.trashed]);
  await ctx.sql`insert into shelf_books (shelf_id, book_id) select ${shelf}::uuid, unnest(${hidden}::uuid[])`;
  await ctx.sql`insert into shelf_books (shelf_id, book_id) values (${shelf}::uuid, ${otherLibrary.book}::uuid)`;
  // Someone's shared book in their trash doesn't either.
  await ctx.sql`update books set shared_at = now() where id = ${thirdLibrary.trashed}::uuid`;
  for (const name of NAMES) {
    expect(await shows(name), name).toEqual([library.book]);
    const { l, p } = world(name);
    expect((await AS[name]('GET', `/books/${l.other}`)).sharedShelves).toEqual([]);
    const client = await connectAs(p.writeToken);
    const says = async (tool: string, args: object = {}) =>
      (await use(client, tool, args as Record<string, unknown>)).text;
    expect(await says('library_overview', { show: 'shelves' })).toContain(
      '“For everyone” (1 book)',
    );
    expect(await says('library_overview')).toContain('“For everyone” (1 book)');
    expect(await says('search_library', { shelf_id: shelf })).toMatch(/^1 book:/);
    expect(await says('get_book', { book_id: l.other })).not.toContain('For everyone');
  }
  // Nor when it is deleted: whoever does that hears only of what they saw on it, and of their own in the trash.
  const client = await connectAs(owner.writeToken);
  const asked = await use(client, 'delete_for_good', { what: 'shelf', shelf_id: shelf });
  expect(asked.text).toMatch(
    /^Nothing was changed.*“For everyone” with 1 book is deleted. Everyone loses this shelf/s,
  );
  expect(await shows('other')).toEqual([library.book]);
  const said = await useAgreed(client, 'delete_for_good', { what: 'shelf', shelf_id: shelf });
  expect(said.text).toContain('add_to_shelf with new_shelf: “For everyone”, shared: true');
  for (const id of hidden) expect(said.text).not.toContain(short(id));
  expect((await asOwner('GET', '/access-tokens/activity')).items[0].summary).toBe(
    `Deleted the shared shelf “For everyone” with 1 book\n“${library.mark} Nights” by ${library.mark} Author`,
  );
});

it('doesn’t say that someone’s book in the trash was on it', async () => {
  await asOwner('DELETE', `/books/${library.book}`);
  const rows = await everyRow();
  await asOther('DELETE', `/shelves/${shelf}/books/${library.book}`);
  expect(await everyRow()).toEqual(rows);
});

// ---------------------------------------------------------------------------- one's own shelves

it('leaves everyone’s own shelves to them, with a shared book on each', async () => {
  for (const name of NAMES) await put(AS[name], world(name).l.shelf, library.book);
  for (const name of NAMES) {
    const { marks, others, p } = world(name);
    const urls = [
      '/shelves',
      `/books/${library.book}`,
      '/library/home',
      ...others.map((o) => `/books?shelf=${o.l.shelf}`),
      ...others.map((o) => `/library/letters?shelf=${o.l.shelf}`),
    ];
    const client = await connectAs(p.readToken);
    const said = [
      ...(await Promise.all(urls.map(async (u) => JSON.stringify(await AS[name]('GET', u))))),
      (await use(client, 'library_overview', { show: 'shelves' })).text,
      (await use(client, 'library_overview', {})).text,
      (await use(client, 'get_book', { book_id: library.book })).text,
    ].join('\n');
    for (const mark of marks) expect(said, name).not.toContain(`${mark} shelf`);
    expect(said).toContain(`${world(name).l.mark} shelf`);
    for (const { l } of others) {
      expect((await AS[name]('GET', `/books?shelf=${l.shelf}`)).total).toBe(0);
      expect(await status(put(AS[name], l.shelf, library.book))).toBe(404);
      expect(await status(AS[name]('PATCH', `/shelves/${l.shelf}`, { name: 'x' }))).toBe(404);
      expect(await status(AS[name]('DELETE', `/shelves/${l.shelf}`))).toBe(404);
    }
  }
});

it('tells everyone about a shared shelf, and nobody about someone’s own', async () => {
  await shareBook(owner.ctx, library.other);
  const about = async (shared: boolean) => {
    const heard = await hears(async () => {
      const s = await asOther('POST', '/shelves', { name: 'Whispered', shared });
      await put(asOther, s.id, library.other);
      // (Again changes nothing.)
      await put(asOther, s.id, library.other);
      await asOther('PATCH', `/shelves/${s.id}`, { name: 'Whispered again' });
      await asOther('DELETE', `/shelves/${s.id}/books/${library.other}`);
      await asOther('DELETE', `/shelves/${s.id}/books/${library.other}`);
      await asOther('DELETE', `/shelves/${s.id}`);
    });
    expect(JSON.stringify(heard)).not.toContain('Whispered');
    return heard;
  };
  expect(await about(false)).toEqual([]);
  const five = Array.from({ length: 5 }, () => ({ reason: 'shelves_changed' }));
  const heard = await about(true);
  for (const name of ['owner', 'adder', 'reader'])
    expect(heard.filter(([n]) => n === name).map(([, e]) => e)).toEqual(five);
});

// ---------------------------------------------------------------------------- what becomes of the books

it('loses a book that stops being shared, for good, and leaves one’s own shelves as they are', async () => {
  await put(asThird, thirdLibrary.shelf, library.book);
  await stopSharingBook(owner.ctx, library.book);
  expect(await onIt()).toEqual([]);
  for (const name of NAMES) expect(await shows(name), name).toEqual([]);
  expect((await asOwner('GET', `/books/${library.book}`)).shelves).toHaveLength(1);
  await shareBook(owner.ctx, library.book);
  for (const name of NAMES) expect(await shows(name), name).toEqual([]);
  // The other way to stop, for several at once.
  await put(asThird, shelf, library.book);
  await asOwner('PUT', '/books/sharing', { bookIds: [library.book], shared: false });
  expect(await onIt()).toEqual([]);
});

it('is without a book in the trash, and has it back when that is restored', async () => {
  await asOwner('DELETE', `/books/${library.book}`);
  for (const name of NAMES) expect(await shows(name), name).toEqual([]);
  expect(await status(put(asOwner, shelf, library.book))).toBe(404);
  await asOwner('POST', `/trash/${library.book}/restore`);
  for (const name of NAMES) expect(await shows(name), name).toEqual([library.book]);
  await asOwner('DELETE', `/books/${library.book}`);
  await asOwner('DELETE', `/trash/${library.book}`);
  expect(await onIt()).toEqual([]);
});

it('takes on the book that another becomes part of, when everyone sees that', async () => {
  // Into a private one it goes to one's own shelf only.
  await mergeBooks(owner.ctx, library.book, library.other);
  expect(await onIt()).toEqual([]);
  expect(await onIt(library.shelf)).toEqual([library.other]);
  // Into a shared one to both.
  await resetWithThree();
  await shareBook(owner.ctx, library.book);
  await shareBook(owner.ctx, library.other);
  const s = (await asOther('POST', '/shelves', { name: 'For everyone', shared: true })).id;
  await put(asThird, s, library.book);
  await mergeBooks(owner.ctx, library.book, library.other);
  expect(await onIt(s)).toEqual([library.other]);
  expect(await onIt(library.shelf)).toEqual([library.other]);
});

it('is without what an older version left on it', async () => {
  // (0.8.0 stops sharing a book without taking it off the shared shelves, which it doesn't know.)
  const left = () => ctx.sql`update books set shared_at = null where id = ${library.book}::uuid`;
  await left();
  await shareBook(owner.ctx, library.book);
  expect(await onIt()).toEqual([]);
  // Joined into a shared book, which was never on it.
  await put(asOther, shelf, library.book);
  await left();
  await shareBook(owner.ctx, library.other);
  await mergeBooks(owner.ctx, library.book, library.other);
  expect(await onIt()).toEqual([]);
  expect(await onIt(library.shelf)).toEqual([library.other]);
});

it('stays when whoever made it is gone, for whoever runs the server to change', async () => {
  // (As the database leaves it. Someone who really goes, with all they have: leaving.test.ts.)
  await ctx.sql`update shelves set made_by = null where id = ${shelf}::uuid`;
  const seen = { id: shelf, name: 'For everyone', bookCount: 1, shared: true };
  expect((await asOwner('GET', '/shelves')).shared).toEqual([{ ...seen, canChange: true }]);
  expect((await asThird('GET', '/shelves')).shared).toEqual([{ ...seen, canChange: false }]);
  expect(await status(asThird('DELETE', `/shelves/${shelf}`))).toBe(403);
  await asOwner('PATCH', `/shelves/${shelf}`, { name: 'Still here' });
  await asOwner('DELETE', `/shelves/${shelf}`);
});

// ---------------------------------------------------------------------------- at once

describe('two people at once', () => {
  /** Hold a row until both wait for it, in this order. */
  async function heldUp(row: 'shelves' | 'books', id: string, ...work: (() => Promise<unknown>)[]) {
    const running: Promise<number>[] = [];
    await ctx.sql.begin(async (tx) => {
      await tx`select 1 from ${tx(row)} where id = ${id}::uuid for update`;
      for (const [i, w] of work.entries()) {
        running.push(status(w()));
        await waiting(i + 1);
      }
    });
    return Promise.all(running);
  }
  const add = (as: typeof asOther) => () => put(as, shelf, library.other);
  beforeEach(() => shareBook(owner.ctx, library.other));

  it('puts a book on it twice: it is there once', async () => {
    expect(await heldUp('shelves', shelf, add(asOther), add(asThird))).toEqual([200, 200]);
    expect(await onIt()).toEqual([library.book, library.other].sort());
  });

  it('puts a book on it while it’s deleted: it’s gone, and the book stays', async () => {
    const drop = () => asOwner('DELETE', `/shelves/${shelf}`);
    expect(await heldUp('shelves', shelf, drop, add(asThird))).toEqual([200, 404]);
    expect((await asThird('GET', '/shelves')).shared).toEqual([]);
    expect((await asThird('GET', `/books/${library.other}`)).sharedShelves).toEqual([]);
  });

  it('renames and deletes it: the second finds nothing', async () => {
    const drop = () => asOwner('DELETE', `/shelves/${shelf}`);
    const rename = () => asOther('PATCH', `/shelves/${shelf}`, { name: 'Too late' });
    expect(await heldUp('shelves', shelf, drop, rename)).toEqual([200, 404]);
  });

  it('puts a book on it while its owner stops sharing: it isn’t on it, whichever is first', async () => {
    const stop = () => stopSharingBook(owner.ctx, library.other);
    expect(await heldUp('books', library.other, stop, add(asThird))).toEqual([200, 404]);
    expect(await onIt()).toEqual([library.book]);
    await shareBook(owner.ctx, library.other);
    expect(await heldUp('books', library.other, add(asOwner), stop)).toEqual([200, 200]);
    expect(await onIt()).toEqual([library.book]);
  });

  it('deletes it while a book on it becomes part of another: that goes through', async () => {
    const drop = () => asOther('DELETE', `/shelves/${shelf}`);
    const merge = () => mergeBooks(owner.ctx, library.book, library.other);
    expect(await heldUp('shelves', shelf, drop, merge)).toEqual([200, 200]);
    expect((await asOwner('GET', `/books/${library.other}`)).shelves).toHaveLength(1);
  });
});
