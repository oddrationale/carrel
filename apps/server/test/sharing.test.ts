/**
 * Sharing by the API, as the apps do it: books with everyone on the server, and files that people add to someone
 * else's. What everyone is told about whose things are, who hears of a change, and what an agent asks first.
 * (What becomes of everyone's things when a book is no longer shared: access-added.test.ts.)
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vite-plus/test';
import { canChangeBook, canChangeEdition, OTHERS_KEEP, sharingWords } from '@carrel/shared';
import { joinBooks } from '../src/services/move-editions.js';
import { hideEdition, shareBook, shareEdition, stopSharingBook } from '../src/services/sharing.js';
import {
  filesAreRight,
  gather,
  hears,
  inTurn,
  ownBookOf,
  PEOPLE,
  rowsAreRight,
  type Added,
} from './added-world.js';
import {
  agentAgrees,
  agentSays,
  app,
  asOther,
  asOwner,
  asThird,
  ctx,
  everyRow,
  ids,
  library,
  other,
  owner,
  reset,
  sendEpub,
  settle,
  startWorld,
  stopWorld,
  third,
} from './access-world.js';
import { MARK } from './full-library.js';
import { idIn } from './id-in.js';
import { STAYS_WITH_THEM } from '../src/mcp/agree.js';

let added: Added;
beforeAll(() => startWorld('sharing'));
afterAll(stopWorld);

const NIGHTS = `${MARK} Nights`;
const DAYS = `${MARK} Days`;
type As = typeof asOwner;
const share = (as: As, shared: boolean, ...bookIds: string[]) =>
  as('PUT', '/books/sharing', { bookIds, shared });
const refused = (request: Promise<unknown>, what: RegExp) => expect(request).rejects.toThrow(what);
const titles = async (as: As, query = '') =>
  (await as('GET', `/books${query}`)).items.map((b: any) => b.title).sort();
const inOnePiece = async () => {
  await settle();
  await filesAreRight();
  await rowsAreRight();
};
const newBook = async (as: As, title: string) =>
  (await as('POST', '/books', { files: [await sendEpub(as, title)] })).book.id as string;

describe('sharing books', () => {
  beforeEach(reset);

  it('lets everyone see them, says whose they are, and takes them back', async () => {
    const heard = await hears(() => share(asOwner, true, library.book, library.other));
    // About several books it is said once.
    expect(heard).toEqual(PEOPLE.map(([name]) => [name, { reason: 'book_shared' }]));
    const sharedBy = { id: ids.owner, name: 'Ishmael' };
    for (const as of [asOther, asThird]) {
      expect(await titles(as)).toEqual([DAYS, NIGHTS]);
      const seen = await as('GET', `/books/${library.book}`);
      expect(seen).toMatchObject({ shared: true, sharedBy });
      expect(canChangeBook(seen)).toBe(false);
      for (const e of seen.editions) expect(canChangeEdition(seen, e)).toBe(false);
    }
    const own = await asOwner('GET', `/books/${library.book}`);
    expect(own.shared).toBe(true);
    expect(own).not.toHaveProperty('sharedBy');
    expect(own.editions.every((e: any) => canChangeEdition(own, e))).toBe(true);

    expect(await hears(() => share(asOwner, false, library.book))).toEqual(
      PEOPLE.map(([name]) => [name, { reason: 'book_unshared', bookId: library.book }]),
    );
    expect(await titles(asThird)).toEqual([DAYS]);
    expect(await asOwner('GET', `/books/${library.book}`)).not.toHaveProperty('shared');
  });

  it('does nothing, and says nothing, when it is so already', async () => {
    await share(asOwner, true, library.book);
    for (const [on, book] of [
      [true, library.book],
      [false, library.other],
    ] as const) {
      const rows = await everyRow();
      expect(
        await hears(async () => expect(await share(asOwner, on, book)).toEqual({ failed: [] })),
      ).toEqual([]);
      expect(await everyRow()).toEqual(rows);
    }
  });

  it('is for one’s own books only: one that isn’t stops all of it', async () => {
    const theirs = await newBook(asOther, 'The Gift');
    const secret = await newBook(asOther, 'The Secret');
    await share(asOther, true, theirs);
    const rows = await everyRow();
    const answers: string[] = [];
    for (const on of [true, false]) {
      await refused(share(asOwner, on, library.book, theirs), /^403 .*Only the person/);
      for (const id of [secret, randomUUID(), library.trashed])
        await share(asOwner, on, library.book, id).catch((e) => answers.push(String(e)));
    }
    // Someone's private book is like one that isn't there.
    expect(answers).toHaveLength(6);
    expect(new Set(answers).size).toBe(1);
    expect(answers[0]).toMatch(/404 .*Book not found/);
    expect(await everyRow()).toEqual(rows);
  });

  it('takes one to 500 of them, each once', async () => {
    for (const bookIds of [[], Array.from({ length: 501 }, () => library.book), ['x']])
      await refused(share(asOwner, true, ...bookIds), /^400 /);
    expect(await share(asOwner, true, library.book, library.book)).toEqual({ failed: [] });
  });

  it('takes ids in capitals too', async () => {
    const { book } = library;
    const heard = await hears(async () =>
      expect(await share(asOwner, true, book.toUpperCase(), book)).toEqual({ failed: [] }),
    );
    expect(heard[0]).toEqual(['owner', { reason: 'book_shared', bookId: book }]);
    expect(await share(asOwner, false, book.toUpperCase())).toEqual({ failed: [] });
    expect(await titles(asOther)).toEqual([]);
    const moved = await asOwner('POST', `/books/${book.toUpperCase()}/merge`, {
      bookIds: [library.other.toUpperCase()],
    });
    expect(moved.id).toBe(book);
    await inOnePiece();
  });

  it('goes on with the others when one can’t be taken back, and says which', async () => {
    added = await gather();
    await share(asOwner, true, library.other);
    // The adder's own copy of the book can't be made.
    await ctx.sql.unsafe(`
      create function no_room() returns trigger language plpgsql as
        $$ begin if new.title = '${NIGHTS}' then raise exception 'no room'; end if; return new; end $$;
      create trigger no_room before insert on books for each row execute function no_room()`);
    try {
      expect(await share(asOwner, false, library.book, library.other)).toEqual({
        failed: [library.book],
      });
      expect(await titles(asThird)).toEqual([NIGHTS]);
      // Alone, it is an error.
      await refused(share(asOwner, false, library.book), /^500 /);
    } finally {
      await ctx.sql.unsafe('drop function no_room cascade');
    }
    await inOnePiece();
  });
});

describe('what the owner is told when they stop', () => {
  it('is the same whether or not someone had added something', async () => {
    await reset();
    await share(asOwner, true, library.book);
    const alone = await share(asOwner, false, library.book);
    added = await gather();
    const kept = await share(asOwner, false, library.book);
    expect(kept).toEqual(alone);
    expect(kept).toEqual({ failed: [] });
    expect(await titles(asOther)).toEqual([NIGHTS]);
    // Nor do they find that the other person has one now.
    expect(JSON.stringify(await asOwner('GET', '/library/home'))).not.toContain('Pip');
    expect(await asOwner('GET', `/books?sharedBy=${ids.other}`)).toEqual({ items: [], total: 0 });
  });
});

describe('finding what is shared', () => {
  beforeEach(reset);

  it('by whose they are', async () => {
    const theirs = await newBook(asOther, 'The Gift');
    await newBook(asOther, 'The Secret');
    await share(asOther, true, theirs);
    await share(asOwner, true, library.book);
    const found = async (as: As) => ({
      all: await titles(as),
      mine: await titles(as, '?whose=mine'),
      shared: await titles(as, '?whose=shared'),
      byOwner: await titles(as, `?sharedBy=${ids.owner}`),
      byOther: await titles(as, `?whose=shared&sharedBy=${ids.other}`),
    });
    const common = { shared: ['The Gift', NIGHTS], byOwner: [NIGHTS], byOther: ['The Gift'] };
    expect(await found(asOwner)).toEqual({
      all: ['The Gift', DAYS, NIGHTS],
      mine: [DAYS, NIGHTS],
      ...common,
    });
    expect(await found(asOther)).toEqual({
      all: ['The Gift', 'The Secret', NIGHTS],
      mine: ['The Gift', 'The Secret'],
      ...common,
    });
    expect(await found(asThird)).toEqual({ all: ['The Gift', NIGHTS], mine: [], ...common });
    const { total } = await asThird('GET', '/books?whose=shared&limit=1');
    expect(total).toBe(2);
    await refused(asThird('GET', '/books?sharedBy=pip'), /^400 /);
    await refused(asThird('GET', '/books?whose=theirs'), /^400 /);
  });

  it('someone who shares nothing is like nobody at all', async () => {
    await newBook(asOther, 'The Secret');
    const ask = (id: string) => asThird('GET', `/books?sharedBy=${id}`);
    expect(await ask(ids.other)).toEqual(await ask(randomUUID()));
    expect(await asThird('GET', '/library/home')).toMatchObject({
      total: 0,
      ownCount: 0,
      sharing: [],
    });
  });

  it('home says who shares, and how many are one’s own', async () => {
    const theirs = await newBook(asOther, 'The Gift');
    await share(asOther, true, theirs);
    await share(asOwner, true, library.book, library.other);
    const sharing = [
      { id: ids.owner, name: 'Ishmael', bookCount: 2 },
      { id: ids.other, name: 'Pip', bookCount: 1 },
    ];
    // Someone new, with nothing of their own, finds the shared ones at once.
    const home = await asThird('GET', '/library/home');
    expect(home).toMatchObject({ total: 3, ownCount: 0, sharing });
    expect(home.recentlyAdded).toHaveLength(3);
    expect(await asOther('GET', '/library/home')).toMatchObject({ total: 3, ownCount: 1, sharing });
    // What is in the trash doesn't count.
    await asOwner('DELETE', `/books/${library.other}`);
    expect((await asThird('GET', '/library/home')).sharing[0]).toMatchObject({ bookCount: 1 });
    expect(await asOwner('GET', '/library/home')).toMatchObject({ total: 2, ownCount: 1 });
  });

  it('what was just shared is new to everyone else, also when its owner had it for years', async () => {
    await ctx.sql`update books set created_at = '2020-01-01' where id = ${library.book}::uuid`;
    await newBook(asOther, 'The Gift');
    await share(asOwner, true, library.book);
    const newest = async (as: As) => (await as('GET', '/books?sort=added')).items[0];
    const seen = await newest(asOther);
    expect(seen.title).toBe(NIGHTS);
    expect(Date.parse(seen.addedAt)).toBeGreaterThan(Date.now() - 60_000);
    expect((await asOther('GET', '/library/home')).recentlyAdded[0].title).toBe(NIGHTS);
    expect((await asOther('GET', '/books?sort=opened')).items[0].title).toBe(NIGHTS);
    expect((await newest(asOwner)).title).toBe(DAYS);
    expect((await asOwner('GET', `/books/${library.book}`)).addedAt).toMatch(/^2020/);
  });
});

describe('a file on someone else’s book', () => {
  beforeEach(async () => {
    added = await gather();
  });
  const fileFor = async (as: As, id: string) => {
    const b = await as('GET', `/books/${library.book}`);
    const e = b.editions.find((x: any) => x.id === id);
    if (!e) return null;
    const { addedBy, yours, shared, hidden, hiddenByOwner } = e;
    return JSON.parse(
      JSON.stringify({
        addedBy,
        yours,
        shared,
        hidden,
        hiddenByOwner,
        can: canChangeEdition(b, e),
      }),
    );
  };
  const everyones = async (id: string) => ({
    owner: await fileFor(asOwner, id),
    adder: await fileFor(asOther, id),
    reader: await fileFor(asThird, id),
  });
  const addedBy = () => ({ id: ids.other, name: 'Pip' });
  const everyone = PEOPLE.map(([name]) => name);

  it('says who added it, and is theirs to share or keep', async () => {
    const mine = await everyones(added.draft);
    expect(mine).toEqual({ owner: null, adder: { yours: true, can: true }, reader: null });
    const set = (shared: boolean) =>
      asOther('PUT', `/editions/${added.draft}/sharing`, { shared }).then((e) =>
        expect(e).toMatchObject({ id: added.draft, yours: true, ...(shared ? { shared } : {}) }),
      );
    const heard = PEOPLE.map(([name]) => [
      name,
      { reason: 'edition_changed', bookId: library.book },
    ]);
    expect(await hears(() => set(true))).toEqual(heard);
    const seen = { addedBy: addedBy(), shared: true, can: false };
    expect(await everyones(added.draft)).toEqual({
      owner: seen,
      adder: { yours: true, shared: true, can: true },
      reader: seen,
    });
    // Those who lose it hear of it too.
    expect(await hears(() => set(false))).toEqual(heard);
    expect(await everyones(added.draft)).toEqual(mine);
  });

  it('can be hidden by the book’s owner, and shown again', async () => {
    const set = (hidden: boolean) => () =>
      asOwner('PUT', `/editions/${added.audio}/hiding`, { hidden });
    const before = await everyones(added.audio);
    expect((await hears(set(true))).map(([name]) => name)).toEqual(everyone);
    expect(await everyones(added.audio)).toEqual({
      owner: { addedBy: addedBy(), shared: true, hidden: true, can: false },
      adder: { yours: true, shared: true, hiddenByOwner: true, can: true },
      reader: null,
    });
    expect((await hears(set(false))).map(([name]) => name)).toEqual(everyone);
    expect(await everyones(added.audio)).toEqual(before);
  });

  it('that is hidden and then kept back leaves its owner too, who hears of it', async () => {
    await hideEdition(owner.ctx, added.audio, true);
    const set = (shared: boolean) => () =>
      asOther('PUT', `/editions/${added.audio}/sharing`, { shared });
    for (const on of [false, true]) {
      expect((await hears(set(on))).map(([name]) => name)).toEqual(['owner', 'adder']);
      expect(!!(await fileFor(asOwner, added.audio))).toBe(on);
    }
  });

  it('can’t be shared or hidden by anyone else, and a private one doesn’t exist for them', async () => {
    const rows = await everyRow();
    const sharing = (as: As, id: string) => as('PUT', `/editions/${id}/sharing`, { shared: true });
    const hiding = (as: As, id: string) => as('PUT', `/editions/${id}/hiding`, { hidden: true });
    for (const as of [asOwner, asThird]) {
      await refused(sharing(as, added.audio), /^403 /);
      const gone = await sharing(as, randomUUID()).catch(String);
      expect(gone).toMatch(/404 /);
      for (const ask of [sharing, hiding])
        expect(await ask(as, added.draft).catch(String)).toBe(gone);
    }
    for (const as of [asOther, asThird]) await refused(hiding(as, added.audio), /^403 /);
    // What shared when you share the book goes with it: its owner can only hide it.
    await refused(sharing(asOwner, library.ebook), /^400 .*shared when you share the book/);
    await refused(hiding(asThird, library.ebook), /^403 /);
    expect(await everyRow()).toEqual(rows);
  });

  it('hidden just as the book stops being shared isn’t hidden in the adder’s own', async () => {
    const hide = () => hideEdition(owner.ctx, added.audio, true);
    const stop = () => stopSharingBook(owner.ctx, library.book);
    const [, late] = await inTurn(stop, hide);
    expect(String(late)).toMatch(/not found/);
    const book = await ownBookOf(asOther);
    expect(await ctx.sql`select 1 from editions where hidden_at is not null`).toHaveLength(0);
    const { editions } = await asOther('GET', `/books/${book}`);
    expect(editions.every((e: any) => !e.hidden && !e.yours && !e.shared && !e.addedBy)).toBe(true);
    await inOnePiece();
  });

  it('shared just as the book stops being shared is only theirs, in a book of their own', async () => {
    const file = () => asOther('PUT', `/editions/${added.draft}/sharing`, { shared: true });
    const stop = () => stopSharingBook(owner.ctx, library.book);
    for (const [first, work] of [
      [false, [stop, file]],
      [true, [file, stop]],
    ] as const) {
      const done = await inTurn(...work);
      if (!first) expect(String(done[1])).toMatch(/400 .*shared when you share the book/);
      expect(await titles(asThird)).toEqual([]);
      expect(await ctx.sql`select 1 from editions where shared_at is not null`).toHaveLength(0);
      await inOnePiece();
      added = await gather();
    }
  });
});

describe('moving what others saw', () => {
  beforeEach(async () => {
    added = await gather();
  });
  /** What each of them hears of this, and whether that names the book. */
  const told = async (reason: string, work: () => Promise<{ id: string }>) => {
    let id = '';
    const heard = await hears(async () => {
      id = (await work()).id;
    });
    expect(JSON.stringify(heard)).toContain(reason);
    return heard
      .filter(([, e]) => e.reason === reason)
      .map(([name, e]) => [name, e.bookId === undefined ? null : e.bookId === id]);
  };
  const separate = (as: As, id: string) => () => as('POST', `/editions/${id}/separate`);
  const move = (into: string, from: string) => () =>
    asOwner('POST', `/books/${into}/merge`, { bookIds: [from] });
  const nameless = PEOPLE.map(([name]) => [name, null]);

  it('doesn’t name the private book it went to, unless only its owner hears of it', async () => {
    expect(await told('edition_separated', separate(asOwner, library.extra))).toEqual(nameless);
    await hideEdition(owner.ctx, added.audio, true);
    expect(await told('edition_separated', separate(asOther, added.audio))).toEqual(
      nameless.filter(([name]) => name !== 'reader'),
    );
    expect(await told('edition_separated', separate(asOther, added.draft))).toEqual([
      ['adder', true],
    ]);
    expect(await told('books_merged', move(library.other, library.book))).toEqual(nameless);
    await inOnePiece();
  });

  it('names a shared one', async () => {
    expect(await told('books_merged', move(library.book, library.other))).toEqual(
      PEOPLE.map(([name]) => [name, true]),
    );
  });
});

describe('two at once', () => {
  it('a book that goes to the trash just before isn’t shared from there', async () => {
    await reset();
    const [, late] = await inTurn(
      () => asOwner('DELETE', `/books/${library.book}`),
      () => share(asOwner, true, library.book),
    );
    expect(String(late)).toMatch(/404 .*Book not found/);
    expect(await ctx.sql`select 1 from books where shared_at is not null`).toHaveLength(0);
  });

  it('a book that stops being shared twice does so once', async () => {
    await reset();
    await share(asOwner, true, library.book);
    const stop = () => stopSharingBook(owner.ctx, library.book);
    const heard = await hears(async () => {
      expect(await inTurn(stop, stop)).toEqual([[], []]);
    });
    expect(heard.map(([name]) => name)).toEqual(PEOPLE.map(([name]) => name));
  });
});

describe('agents', () => {
  beforeEach(async () => {
    added = await gather();
  });

  it('can’t share or hide anything without a yes, whatever their token', async () => {
    const rows = await everyRow();
    const sharing = ['/books/sharing', { bookIds: [library.book], shared: false }] as const;
    const draft = [`/editions/${added.draft}/sharing`, { shared: true }] as const;
    const hiding = [`/editions/${added.audio}/hiding`, { hidden: true }] as const;
    const put = async (bearer: string, [url, body]: readonly [string, object]) =>
      (
        await app.request(`/api/v1${url}`, {
          method: 'PUT',
          headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
      ).status;
    for (const [what, owners, others] of [
      [sharing, 409, 403],
      [draft, 404, 409],
      [hiding, 409, 403],
    ] as const) {
      for (const p of [owner, other]) expect(await put(p.readToken, what), what[0]).toBe(403);
      expect(await put(owner.writeToken, what), what[0]).toBe(owners);
      expect(await put(other.writeToken, what), what[0]).toBe(others);
    }
    const { access_tokens: _a, ...now } = await everyRow();
    const { access_tokens: _b, ...was } = rows;
    expect(now).toEqual(was);
  });

  it('share a book and stop sharing it when the user agreed, in the words of the app', async () => {
    const book_ids = [library.other];
    const rows = await everyRow();
    const ask = async (shared: boolean) =>
      agentSays(owner, 'set_sharing', { book_ids, shared }).catch(String);
    expect(await ask(true)).toContain(
      `Nothing was changed. Stop here: show the user this, and wait for their answer.\n\nShare “${DAYS} by ${MARK} Author”?\n` +
        [
          ...sharingWords([{ title: `${DAYS} by ${MARK} Author` }], true).text,
          `Files others will see in “${DAYS} by ${MARK} Author”: EPUB.`,
          STAYS_WITH_THEM,
        ].join('\n'),
    );
    const { access_tokens: _a, ...now } = await everyRow();
    const { access_tokens: _b, ...was } = rows;
    expect(now).toEqual(was);
    expect(await titles(asThird)).not.toContain(DAYS);

    const yes = { book_ids };
    expect(await agentAgrees(owner, 'set_sharing', { ...yes, shared: true })).toBe(
      `Shared “${DAYS} by ${MARK} Author” with everyone.`,
    );
    expect(await titles(asThird)).toContain(DAYS);
    expect(await agentAgrees(owner, 'set_sharing', { ...yes, shared: true })).toContain('already');
    expect(await ask(false)).toContain(OTHERS_KEEP);
    await agentAgrees(owner, 'set_sharing', { ...yes, shared: false });
    expect(await titles(asThird)).not.toContain(DAYS);
    const { items } = await asOwner('GET', '/access-tokens/activity');
    expect(items.slice(0, 2).map((i: any) => i.summary)).toEqual([
      `Stopped sharing “${DAYS} by ${MARK} Author”`,
      `Shared “${DAYS} by ${MARK} Author” with everyone`,
    ]);
    await inOnePiece();
  });

  it('can’t share someone else’s book, also when the user agreed', async () => {
    const rows = await everyRow();
    for (const p of [other, third])
      for (const shared of [true, false])
        await refused(
          agentAgrees(p, 'set_sharing', { book_ids: [library.book], shared }),
          /Only the person who added this book can change it/,
        );
    const { access_tokens: _a, ...now } = await everyRow();
    const { access_tokens: _b, ...was } = rows;
    expect(now).toEqual(was);
  });

  it('change who sees a file that someone added, as far as each of them can', async () => {
    const set = (p: typeof owner, edition_id: string, shared: boolean, yes = true) =>
      (yes ? agentAgrees : agentSays)(p, 'set_sharing', { edition_id, shared });
    const sees = async (as: As, id: string) =>
      (await as('GET', `/books/${library.book}`)).editions.some((e: any) => e.id === id);

    // Their own file on someone else's book.
    await refused(
      set(other, added.draft, true, false),
      /Nothing was changed.*will be able to read.*“Pip’s/s,
    );
    expect(await sees(asThird, added.draft)).toBe(false);
    expect(await set(other, added.draft, true)).toContain('shared: false');
    expect(await sees(asThird, added.draft)).toBe(true);
    expect(await set(other, added.draft, true)).toBe('It’s like that already.');
    await set(other, added.draft, false);
    expect(await sees(asThird, added.draft)).toBe(false);

    // Someone else's on their own book.
    await refused(
      set(owner, added.audio, false, false),
      /Only you and the person who added it will see “Pip aloud”/,
    );
    expect(await sees(asThird, added.audio)).toBe(true);
    await set(owner, added.audio, false);
    expect(await sees(asThird, added.audio)).toBe(false);
    expect(await sees(asOwner, added.audio)).toBe(true);
    await set(owner, added.audio, true);
    expect(await sees(asThird, added.audio)).toBe(true);

    // What shared when you share the book, a file that isn't shown to them, and a reader who added nothing.
    expect(await set(owner, library.extra, true)).toBe('It’s like that already.');
    await refused(set(owner, added.draft, true), /Edition not found/);
    await refused(set(third, added.audio, false), /can’t change who sees this file/);

    // Hidden by the book's owner, it says that sharing doesn't show it.
    await hideEdition(owner.ctx, added.audio, true);
    await set(other, added.audio, false);
    // Its owner does see it then, and the user hears that first.
    expect(await sees(asOwner, added.audio)).toBe(false);
    const { name } = owner;
    await refused(
      set(other, added.audio, true, false),
      new RegExp(
        `Only “${name}”, who owns the book, will be able to .* download “Pip aloud”.*They hide it`,
      ),
    );
    expect(await set(other, added.audio, true)).toContain(
      `“${name}” sees it now. Nobody else does until they show it.`,
    );
    expect(await sees(asOwner, added.audio)).toBe(true);
    expect(await sees(asThird, added.audio)).toBe(false);
    await inOnePiece();
  });

  it('hide and show a file of the user’s own, also one that was left to them', async () => {
    // As it is after whoever added it left: the book's owner has it, still hidden (leaving.ts).
    await hideEdition(owner.ctx, added.audio, true);
    await ctx.sql`update editions set added_by = null, shared_at = null where id = ${added.audio}::uuid`;
    const show = { edition_id: added.audio, shared: true };
    const hide = { edition_id: added.audio, shared: false };
    await refused(agentSays(owner, 'set_sharing', show), /download “Pip aloud”/);
    expect(await agentAgrees(owner, 'set_sharing', show)).toMatch(/^Everyone can see it now/);
    await refused(agentSays(owner, 'set_sharing', hide), /Only you will see “Pip aloud”/);
    await agentAgrees(owner, 'set_sharing', hide);
    const sees = (await asThird('GET', `/books/${library.book}`)).editions.map((e: any) => e.id);
    expect(sees).not.toContain(added.audio);
  });

  it('are told whose a book is, and whose the files on it', async () => {
    const book = { book_id: library.book };
    const theirs = await agentSays(other, 'get_book', book);
    expect(theirs).toContain('Sharing: shared by Ishmael, only they can change it');
    expect(theirs).toMatch(/“Pip aloud”.*the user added it and shares it with everyone/);
    expect(theirs).toMatch(/“Pip’s draft”.*the user added it, and only they see it/);
    // (What came from Ishmael isn’t the user’s.)
    expect(theirs.split('Read-along pairs')[0]).not.toContain('Added by you');
    const owners = await agentSays(owner, 'get_book', book);
    expect(owners).toContain('Sharing: the user shares it with everyone on this server');
    expect(owners).toMatch(/“Pip aloud”.*Pip added it, only they can change it/);
    expect(owners).not.toContain('draft');
    await hideEdition(owner.ctx, added.audio, true);
    expect(await agentSays(owner, 'get_book', book)).toMatch(
      /“Pip aloud”.*Pip added it and the user hid it/,
    );
    expect(await agentSays(other, 'search_library', {})).toContain('shared by Ishmael');
    expect(await agentSays(owner, 'search_library', { whose: 'shared' })).not.toContain(DAYS);
    expect(await agentSays(third, 'search_library', { whose: 'mine' })).toBe('No books match.');
    expect(await agentSays(third, 'library_overview', {})).toContain(
      '1 book in the library, 1 of them shared by other people.',
    );
  });

  it('are told who will see what they add', async () => {
    let n = 0;
    const add = async (p: typeof owner, as: As, share_with_everyone?: boolean) =>
      agentAgrees(p, 'add_book', {
        origin: 'made',
        book_id: library.book,
        files: [{ upload_id: await sendEpub(as, `By an agent ${++n}`) }],
        title: 'By an agent',
        share_with_everyone,
      });
    expect(await add(other, asOther)).toContain('Only the user sees it.');
    expect(await add(owner, asOwner)).toContain('As with every new file there, only they see it.');
    expect(await add(owner, asOwner, true)).toContain(
      'everyone on this server sees what was added',
    );
    await share(asOwner, false, library.book);
    expect(await add(owner, asOwner)).not.toMatch(/sees/);
  });

  it('don’t change who sees something by moving it, unless the user agreed', async () => {
    const own = await newBook(asOwner, 'The Workbook');
    const rows = async () => {
      const { access_tokens: _a, sessions: _s, ...all } = await everyRow();
      return all;
    };
    const before = await rows();
    const all = { share_with_everyone: true };
    const move = (into: string, ...from: string[]) =>
      agentSays(owner, 'move_files', {
        book_id: into,
        from_book_ids: from,
        as: 'companion',
        ...all,
      });
    await refused(move(library.book, own), /so everyone will see “The Workbook” too/);
    await refused(move(own, library.book), /will no longer be shared/);
    await refused(move(library.other, own, library.book), /will no longer be shared/);
    const split = (p: typeof owner, edition_id: string) =>
      agentSays(p, 'move_files', { edition_id });
    await refused(
      split(owner, library.extra),
      /Everyone else on this server sees it now, and loses it/,
    );
    await refused(
      split(other, added.audio),
      /Everyone else on this server sees it now, and loses it/,
    );
    expect(await rows()).toEqual(before);
    // Hidden, only the book's owner sees it besides whoever added it. It isn't taken from them either.
    await hideEdition(owner.ctx, added.audio, true);
    const hidden = await rows();
    await refused(split(other, added.audio), /“Ishmael” sees it now, and loses it/);
    expect(await rows()).toEqual(hidden);

    // What only the user sees, they can.
    await refused(move(library.other, own), /doesn’t share this book.*without share_with_everyone/);
    const quiet = { book_id: library.other, from_book_ids: [own], as: 'companion' };
    expect(await agentSays(owner, 'move_files', quiet)).toContain('Moved.');
    expect(await split(other, added.draft)).toContain('Done.');
    await shareBook(owner.ctx, library.other);
    expect(await move(library.book, library.other)).toContain('Moved.');
    // They ask first, in the app's words. When the user agreed, it is done.
    const workbook = await newBook(asOwner, 'Another Workbook');
    await refused(move(library.book, workbook), /so everyone will see “Another Workbook” too/);
    expect(
      await agentAgrees(owner, 'move_files', {
        as: 'companion',
        book_id: library.book,
        from_book_ids: [workbook],
        ...all,
      }),
    ).toContain('Moved.');
    const own2 = { edition_id: library.extra };
    expect(await agentAgrees(owner, 'move_files', own2)).toContain('Done.');
    await inOnePiece();
  });

  it('can give ids in capitals', async () => {
    const own = await newBook(asOwner, 'The Workbook');
    const big = (s: string) => s.toUpperCase();
    await stopSharingBook(owner.ctx, library.book);
    const moved = await agentSays(owner, 'move_files', {
      as: 'companion',
      book_id: big(library.book),
      from_book_ids: [big(own)],
    });
    expect(moved).toContain('Moved.');
    const { editions } = await asOwner('GET', `/books/${library.book}`);
    const workbook = editions.find((e: any) => e.title === 'The Workbook').id;
    const which = { book_id: big(library.book), edition_id: big(workbook) };
    expect(await agentSays(owner, 'read_text', which)).toContain(workbook.slice(0, 8));
    expect(await agentSays(owner, 'read_text', { ...which, chapter: 1 })).toContain(
      workbook.slice(0, 8),
    );
    expect(await agentSays(owner, 'move_files', { edition_id: big(workbook) })).toContain('Done.');
    await inOnePiece();
  });

  it('can’t take away a file that is shared just then', async () => {
    const [, taken] = await inTurn(
      () => shareEdition(other.ctx, added.draft, true),
      () => agentSays(other, 'move_files', { edition_id: added.draft }),
    );
    expect(String(taken)).toMatch(/Everyone else on this server sees it now, and loses it/);
    expect((await asThird('GET', `/books/${library.book}`)).editions).toContainEqual(
      expect.objectContaining({ id: added.draft }),
    );
  });

  it('don’t say they did what the user did just then', async () => {
    const lastLine = async (as: As) =>
      (await as('GET', '/access-tokens/activity')).items[0]?.summary ?? '';
    const share = { edition_id: added.draft, shared: true };
    const code = async (p: typeof owner, tool: string, args: object) =>
      /code: (\w+)/.exec(await agentSays(p, tool, { ...args }).catch(String))![1];
    const yes = await code(other, 'set_sharing', share);
    const [, said] = await inTurn(
      () => shareEdition(other.ctx, added.draft, true),
      () => agentSays(other, 'set_sharing', { ...share, code: yes }),
    );
    expect(said).toBe('It’s like that already.');
    expect(await lastLine(asOther)).not.toContain('Shared');

    const own = await newBook(asOwner, 'The Workbook');
    const both = { book_ids: [library.other, own], shared: true };
    const agreed = await code(owner, 'set_sharing', both);
    // They share the second one themselves, right after the first is done.
    await ctx.sql.unsafe(`
      create function meanwhile() returns trigger language plpgsql as $$ begin
        update books set shared_at = now() where id = '${library.other}'; return new; end $$;
      create trigger meanwhile after insert on token_activity for each row execute function meanwhile()`);
    try {
      const done = await agentSays(owner, 'set_sharing', { ...both, code: agreed });
      expect(done).toMatch(
        /^Shared “The Workbook by .*” with everyone\.\nLike that already, so not done here:\n“/,
      );
      expect(done.split('here:')[1]).toContain(DAYS);
    } finally {
      await ctx.sql.unsafe('drop function meanwhile cascade');
    }
    expect(await lastLine(asOwner)).toMatch(/^Shared “The Workbook by .*” with everyone$/);
  });

  it('name a book that couldn’t be done, also when it went to the trash just then', async () => {
    const own = await newBook(asOwner, 'The Workbook');
    await stopSharingBook(owner.ctx, library.book);
    const all = { book_ids: [library.other, library.book, own], shared: true };
    const asked = await agentSays(owner, 'set_sharing', all).catch(String);
    const code = /code: (\w+)/.exec(asked)![1];
    // The last one goes while the first is being shared.
    await ctx.sql.unsafe(`
      create function meanwhile() returns trigger language plpgsql as $$ begin
        update books set deleted_at = now() where id = '${library.book}'; return new; end $$;
      create trigger meanwhile after insert on token_activity for each row execute function meanwhile()`);
    try {
      const said = await agentSays(owner, 'set_sharing', { ...all, code });
      expect(said).toMatch(/^Shared 2 books with everyone\./);
      expect(said.split('Ask again about:\n')[1]).toMatch(
        new RegExp(`^“${NIGHTS} by .*”, book_id: ${library.book.slice(0, 8)}$`),
      );
    } finally {
      await ctx.sql.unsafe('drop function meanwhile cascade');
    }
  });

  const withCode = async <T extends Record<string, unknown>>(tool: string, args: T) => {
    const said = await agentSays(owner, tool, { ...args }).catch(String);
    return { ...args, code: /code: (\w+)/.exec(said)![1] };
  };

  it('need another yes for the trash once the user put the books back', async () => {
    const trash = await withCode('move_to_trash', { book_ids: [library.other, library.book] });
    await agentSays(owner, 'move_to_trash', trash);
    for (const id of trash.book_ids) await asOwner('POST', `/trash/${id}/restore`);
    await refused(agentSays(owner, 'move_to_trash', trash), /Nothing was changed: this code/);
    expect(await titles(asOwner)).toEqual(expect.arrayContaining([DAYS, NIGHTS]));
    const again = { book_ids: trash.book_ids };
    expect(await agentAgrees(owner, 'move_to_trash', again)).toContain('Moved 2 books');
  });

  it('need another yes to take an edition out once the user put it back', async () => {
    const separate = await withCode('move_files', { edition_id: library.extra });
    const out = await idIn(ctx.sql, 'book', await agentSays(owner, 'move_files', separate));
    await joinBooks(owner.ctx, library.book, [out], { as: 'full', share: true });
    await refused(agentSays(owner, 'move_files', separate), /Nothing was changed: this code/);
    expect(await agentAgrees(owner, 'move_files', { edition_id: library.extra })).toContain(
      'Done.',
    );
    await inOnePiece();
  });

  it('can’t join a book that is shared just then', async () => {
    const own = await newBook(asOwner, 'The Workbook');
    await stopSharingBook(owner.ctx, library.book);
    const [, moved] = await inTurn(
      () => shareBook(owner.ctx, library.book),
      () =>
        agentSays(owner, 'move_files', {
          book_id: library.book,
          from_book_ids: [own],
          as: 'companion',
          share_with_everyone: true,
        }),
    );
    expect(String(moved)).toMatch(/so everyone will see “The Workbook” too/);
    expect(await titles(asThird)).toEqual([NIGHTS]);
    expect(await titles(asOwner)).toContain('The Workbook');
  });
});
