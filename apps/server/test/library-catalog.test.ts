/**
 * The catalog that a phone keeps: everything one person's lists show, and nothing else. Three people share a book and
 * change who sees what. After each change every one of them must get exactly what the other lists say, with another tag
 * when something is different for them and the same one when nothing is.
 */
import { LibraryCatalog } from '@carrel/shared';
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vite-plus/test';
import {
  app,
  asOther,
  asOwner,
  asThird,
  ctx,
  everything,
  expectNothingOf,
  ids,
  library,
  other,
  otherLibrary,
  owner,
  resetWithThree,
  settle,
  startWorld,
  stopWorld,
  third,
  thirdLibrary,
} from './access-world.js';
import { sound } from './full-library.js';
import { addTo, gather, place, type Added } from './added-world.js';

beforeAll(() => startWorld('catalog'));
afterAll(stopWorld);

const PEOPLE = {
  owner: { as: asOwner, p: () => owner },
  other: { as: asOther, p: () => other },
  third: { as: asThird, p: () => third },
};
type Name = keyof typeof PEOPLE;
const NAMES = Object.keys(PEOPLE) as Name[];

const without = (o: object, ...keys: string[]) =>
  Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));

async function ask(name: Name, tag?: string) {
  const res = await app.request('/api/v1/library/catalog', {
    headers: {
      authorization: `Bearer ${PEOPLE[name].p().session}`,
      ...(tag ? { 'if-none-match': tag } : {}),
    },
  });
  const text = await res.text();
  return { status: res.status, tag: res.headers.get('etag')!, text };
}

/** A catalog that has been held against every other list the person has. */
async function catalogOf(name: Name) {
  const { as } = PEOPLE[name];
  const a = await ask(name);
  expect(a.status).toBe(200);
  const catalog = LibraryCatalog.strict().parse(JSON.parse(a.text));
  expect(JSON.parse(a.text)).toEqual(catalog);

  const list = await as('GET', '/books?limit=200');
  expect(catalog.books.map((b) => without(b, 'authorSort', 'filesTag'))).toEqual(
    list.items.map((b: object) => without(b, 'progress')),
  );
  const byAuthor = (await as('GET', '/books?limit=200&sort=author')).items.map((b: any) => b.id);
  expect([...catalog.books].filter((b) => !b.authorSort).map((b) => b.id)).toEqual(
    byAuthor.slice(catalog.books.filter((b) => b.authorSort).length),
  );
  const shelves = await as('GET', '/shelves');
  expect(catalog.shelves.map((s) => without(s, 'bookIds'))).toEqual([
    ...shelves.items,
    ...shelves.shared,
  ]);
  for (const s of catalog.shelves) {
    const on = (await as('GET', `/books?limit=200&shelf=${s.id}`)).items.map((b: any) => b.id);
    expect(s.bookIds).toEqual(on);
    expect(s.bookCount).toBe(on.length);
  }
  for (const b of catalog.books) {
    const { editions } = await as('GET', `/books/${b.id}`);
    // What the book's page says of each: which one, its version, and its files with their sizes.
    const files = editions
      .map((e: any) =>
        [e.id, e.version ?? 1, ...e.files.map((f: any) => `${f.id}:${f.sizeBytes}`).sort()].join(
          ' ',
        ),
      )
      .sort();
    const tag = createHash('md5').update(files.join(' ')).digest('hex').slice(0, 8);
    expect(b.filesTag).toBe(files.length ? tag : '');
  }
  return { ...a, catalog };
}

const everyone = async () =>
  Object.fromEntries(
    await Promise.all(NAMES.map(async (n) => [n, await catalogOf(n)] as const)),
  ) as Record<Name, Awaited<ReturnType<typeof catalogOf>>>;

/** Do something, and check for whom the catalog is another one: those named, and nobody else. */
async function changes(what: string, work: () => Promise<unknown>, whom: Name[]) {
  const before = await everyone();
  await work();
  await settle();
  const after = await everyone();
  for (const n of NAMES) {
    expect(after[n].text !== before[n].text, `${what}: what ${n} gets`).toBe(whom.includes(n));
    expect(after[n].tag !== before[n].tag, `${what}: the tag of ${n}`).toBe(whom.includes(n));
    const again = await ask(n, before[n].tag);
    expect(again.status, `${what}: ${n}, asking again`).toBe(whom.includes(n) ? 200 : 304);
    if (again.status === 304) expect(again.text).toBe('');
  }
  return after;
}
const books = (a: { catalog: LibraryCatalog }) => a.catalog.books.map((b) => b.id);
const book = (a: { catalog: LibraryCatalog }, id: string) =>
  a.catalog.books.find((b) => b.id === id);
const setShared = (as: typeof asOwner, id: string, shared: boolean) =>
  as('PUT', '/books/sharing', { bookIds: [id], shared });

describe('with three libraries of which nothing is shared', () => {
  beforeEach(resetWithThree);

  it('gives each of them their own, and nothing of the others', async () => {
    const all = await everyone();
    const libraries = { owner: library, other: otherLibrary, third: thirdLibrary };
    for (const n of NAMES) {
      const mine = libraries[n];
      expect(books(all[n]).sort()).toEqual([mine.book, mine.other].sort());
      expect(all[n].catalog.shelves).toMatchObject([{ id: mine.shelf, bookIds: [mine.book] }]);
      expect(book(all[n], mine.book)).toMatchObject({ authorSort: 'Author' });
      const marks = NAMES.filter((o) => o !== n).map((o) => libraries[o].mark);
      expectNothingOf(await everything(ids[n]), all[n].text, n, { marks, me: ids[n] });
      // (Nor of their own trash, reading places or study material.)
      for (const word of ['Lost', 'in short', 'progress', 'Where is'])
        expect(all[n].text).not.toContain(word);
    }
    expect(new Set(NAMES.map((n) => all[n].tag)).size).toBe(3);
  });

  it('is for whoever is signed in, and for their agents', async () => {
    expect((await app.request('/api/v1/library/catalog')).status).toBe(401);
    const res = await app.request('/api/v1/library/catalog', {
      headers: { authorization: `Bearer ${other.readToken}` },
    });
    expect(await res.text()).toBe((await ask('other')).text);
    expect(res.headers.get('cache-control')).toBe('private, no-cache');
  });

  it('stays the same while someone reads, listens and studies', async () => {
    await changes(
      'reading',
      async () => {
        await asOther('PUT', `/progress/${otherLibrary.ebook}`, place(otherLibrary.ebook, 0.9));
        await asOther('POST', `/review/${otherLibrary.card}`, { rating: 'good', durationMs: 5 });
        await asOther('PATCH', `/editions/${otherLibrary.extra}`, { preferred: true });
      },
      [],
    );
  });
});

describe('with a book that three people have things on', () => {
  let had: Added;
  let shared: string;
  beforeEach(async () => {
    had = await gather();
    shared = library.book;
  });

  it('says nothing of a file that isn’t everyone’s', async () => {
    const all = await everyone();
    expect(books(all.third)).toEqual([shared]);
    expect(all.third.text).not.toContain('draft');
    expect(all.third.text).not.toContain(had.draft);
    for (const n of NAMES)
      for (const e of [had.audio, had.copy]) expect(all[n].text).not.toContain(e);

    // One that its adder keeps: another catalog for them, the same for the rest.
    await changes('a private file', () => addTo(asOther, shared, 'e.epub', 'Pip’s second'), [
      'other',
    ]);
    // The owner's new files on a shared book begin hidden, and the owner is told how many there are.
    const hidden = await changes(
      'a file the owner keeps',
      () => addTo(asOwner, shared, 'f.epub', 'A quokka'),
      ['owner'],
    );
    expect(book(hidden.owner, shared)!.onlyYou).toBe(1);
    expect(book(hidden.third, shared)!.onlyYou).toBeUndefined();
    expect(hidden.third.text).not.toContain('quokka');
  });

  it('has another tag when only who sees a file changes', async () => {
    // (A second ebook: nothing in a list looks different without it.)
    await changes(
      'hidden',
      () => asOwner('PUT', `/editions/${library.extra}/hiding`, { hidden: true }),
      NAMES,
    );
    const now = await everyone();
    expect(book(now.third, shared)!.formats).toContain('ebook');
    await changes(
      'shown',
      () => asOwner('PUT', `/editions/${library.extra}/hiding`, { hidden: false }),
      NAMES,
    );
    await changes(
      'the copy isn’t shared',
      () => asOther('PUT', `/editions/${had.copy}/sharing`, { shared: false }),
      ['owner', 'third'],
    );
    await changes(
      'shared again',
      () => asOther('PUT', `/editions/${had.copy}/sharing`, { shared: true }),
      ['owner', 'third'],
    );
  });

  it('has another tag when a file has a new part, or a newer one', async () => {
    const upload = (word: string) =>
      asOther('POST', `/uploads?name=${word}.mp3`, sound(ctx.config.workDir, word));
    const part = async (word: string, more = {}) =>
      asOther('POST', `/editions/${had.audio}/segments`, {
        segments: [{ upload: (await upload(word)).id, ...more }],
      });
    await changes('a new part', () => part('Two'), NAMES);
    await changes('instead of it', () => part('Better', { replace: 1 }), NAMES);
  });

  it('is in the same order after what was added in one go is written again', async () => {
    // Rows that only their id tells apart, stored last id first. Without an order of their own they come as stored.
    const ids = Array.from({ length: 6 }, (_, i) => `00000000-0000-4000-8000-00000000000${6 - i}`);
    const sorted = [...ids].reverse();
    await ctx.sql.begin(async (sql) => {
      await sql`delete from book_authors where book_id = ${shared}::uuid`;
      for (const id of ids) {
        await sql`insert into authors (id, name, sort_name, norm_name)
          values (${id}::uuid, ${`Writer ${id}`}, ${`Writer ${id}`}, ${`writer ${id}`})`;
        await sql`insert into book_authors (book_id, author_id) values (${shared}::uuid, ${id}::uuid)`;
        await sql`insert into editions (id, book_id, kind, format, title, content_hash)
          values (${id}::uuid, ${shared}::uuid, 'ebook', 'epub', 'At once', ${id})`;
        await sql`insert into files (id, edition_id, name, rel_path, size_bytes, mime, sha256)
          values (${id}::uuid, ${ids[0]!}::uuid, 'same.epub', 'same.epub', 1, 'application/epub+zip', ${id})`;
      }
    });
    const look = async () => {
      const page = await asOwner('GET', `/books/${shared}`);
      const { catalog, tag } = await catalogOf('owner');
      return {
        tag,
        authors: book({ catalog }, shared)!.authors.map((a) => a.id),
        authorSort: book({ catalog }, shared)!.authorSort,
        editions: page.editions.map((e: any) => e.id).filter((id: string) => ids.includes(id)),
        files: page.editions.find((e: any) => e.id === ids[0]).files.map((f: any) => f.id),
      };
    };
    const before = await look();
    expect(before).toMatchObject({
      authors: sorted,
      authorSort: `Writer ${sorted[0]}`,
      editions: sorted,
      files: sorted,
    });
    // (Written again, a row is stored behind the others.)
    await ctx.sql`update book_authors set position = position where author_id = ${sorted[0]!}::uuid`;
    await ctx.sql`update editions set title = title where id = ${sorted[0]!}::uuid`;
    await ctx.sql`update files set name = name where id = ${sorted[0]!}::uuid`;
    expect(await look()).toEqual(before);
  });

  it('stays the same for others when study material is written, shared or hidden', async () => {
    await changes(
      'notes',
      async () => {
        await asOther('PUT', `/derived/${had.thoughts}/sharing`, { shared: true });
        await asOwner('PUT', `/derived/${had.thoughts}/hiding`, { hidden: true });
      },
      [],
    );
  });

  it('follows a book that is shared, taken back, thrown away, restored and deleted', async () => {
    const days = library.other;
    let now = await changes('shared', () => setShared(asOwner, days, true), NAMES);
    expect(books(now.third)).toContain(days);
    expect(book(now.third, days)).toMatchObject({ shared: true, sharedBy: { id: ids.owner } });
    now = await changes('taken back', () => setShared(asOwner, days, false), NAMES);
    expect(books(now.third)).not.toContain(days);
    expect(now.third.text).not.toContain('Days');
    // (Private by now: only the owner's changes.)
    await changes('renamed', () => asOwner('PATCH', `/books/${days}`, { title: 'Dunnart' }), [
      'owner',
    ]);

    await setShared(asOwner, days, true);
    now = await changes('thrown away', () => asOwner('DELETE', `/books/${days}`), NAMES);
    for (const n of NAMES) expect(books(now[n])).not.toContain(days);
    now = await changes('restored', () => asOwner('POST', `/trash/${days}/restore`), NAMES);
    for (const n of NAMES) expect(books(now[n])).toContain(days);
    await asOwner('DELETE', `/books/${days}`);
    await changes('deleted for good', () => asOwner('DELETE', `/trash/${days}`), []);
  });

  it('leaves everyone their own when the shared book is taken back', async () => {
    const now = await changes('taken back', () => setShared(asOwner, shared, false), NAMES);
    expect(books(now.third)).toEqual([]);
    // (What the other one added is a book of their own now.)
    expect(books(now.other)).toHaveLength(1);
    expect(books(now.other)).not.toContain(shared);
    expect(now.third.catalog.shelves).toMatchObject([{ id: had.readerShelf, bookIds: [] }]);
  });

  it('follows shelves, and never puts a private book on a shared one', async () => {
    const own = await changes(
      'one’s own shelf',
      async () => {
        const { id } = await asThird('POST', '/shelves', { name: 'Bilby' });
        await asThird('POST', `/shelves/${id}/books`, { bookId: shared });
      },
      ['third'],
    );
    expect(own.owner.text).not.toContain('Bilby');
    let shelf = '';
    await changes(
      'a shared shelf',
      async () => (shelf = (await asOther('POST', '/shelves', { name: 'All', shared: true })).id),
      NAMES,
    );
    const on = await changes(
      'a book on it',
      () => asThird('POST', `/shelves/${shelf}/books`, { bookId: shared }),
      NAMES,
    );
    for (const n of NAMES)
      expect(on[n].catalog.shelves.at(-1)).toMatchObject({ id: shelf, bookIds: [shared] });
    // Whatever the table says.
    await changes(
      'a private book on it',
      () =>
        ctx.sql`insert into shelf_books (shelf_id, book_id) values (${shelf}::uuid, ${library.other}::uuid)`,
      [],
    );
    await changes('off it', () => asOwner('DELETE', `/shelves/${shelf}/books/${shared}`), NAMES);
    await changes('deleted', () => asOther('DELETE', `/shelves/${shelf}`), NAMES);
  });

  it('is of one moment, also when a book goes while it’s read', async () => {
    // A book that comes and goes, always together with its place on a shelf.
    const { id: shelf } = await asOwner('POST', '/shelves', { name: 'Now and then' });
    await asOwner('POST', `/shelves/${shelf}/books`, { bookId: library.other });
    let going = true;
    const flicker = (async () => {
      while (going) {
        await ctx.sql.begin(async (tx) => {
          await tx`update books set deleted_at = now() where id = ${library.other}::uuid`;
          await tx`delete from shelf_books where shelf_id = ${shelf}::uuid`;
        });
        await ctx.sql.begin(async (tx) => {
          await tx`update books set deleted_at = null where id = ${library.other}::uuid`;
          await tx`insert into shelf_books (shelf_id, book_id) values (${shelf}::uuid, ${library.other}::uuid)`;
        });
      }
    })();
    try {
      const seen = new Set<boolean>();
      for (let i = 0; i < 60; i++) {
        const { books, shelves } = JSON.parse((await ask('owner')).text) as LibraryCatalog;
        const there = books.some((b) => b.id === library.other);
        seen.add(there);
        const s = shelves.find((x) => x.id === shelf)!;
        expect(s.bookIds).toEqual(there ? [library.other] : []);
        expect(s.bookCount).toBe(s.bookIds.length);
      }
      expect(seen.size).toBe(2);
    } finally {
      going = false;
      await flicker;
    }
  });
});
