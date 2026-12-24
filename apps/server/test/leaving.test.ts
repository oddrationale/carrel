/**
 * What becomes of everything of someone who was removed 30 days ago: what they shared stays, all else of theirs is
 * deleted, nothing of anyone else's is touched, and it can stop anywhere and go on later. (Removing someone and
 * bringing them back: people.test.ts.)
 */
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import type postgres from 'postgres';
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import type { SystemCtx } from '../src/services/context.js';
import { audienceOfEdition } from '../src/services/access.js';
import { FileMoves } from '../src/services/file-moves.js';
import { deleteLeftPeople, sweepFolders } from '../src/services/leaving.js';
import { bringBack, listPeople, removePerson } from '../src/services/people.js';
import { hideEdition, shareBook, shareDerived, shareEdition } from '../src/services/sharing.js';
import { moveToBucket } from '../src/services/storage.js';
import { runScan } from '../src/worker/index.js';
import {
  addTo,
  filesAreRight,
  finds,
  hears,
  place,
  rowsAreRight,
  shelfOf,
  sweep,
} from './added-world.js';
import {
  asOther,
  asOwner,
  asThird,
  ctx,
  everyRow,
  library,
  other,
  owner,
  sendEpub,
  settle,
  third,
} from './access-world.js';
import { added, s3, start, useWorld } from './files-apart.js';
import { MARK } from './full-library.js';
import { epub } from './make-epub.js';
import { system } from './people.js';

useWorld('leaving');

/** A book of Pip's that they shared, one that they didn't, and one in the trash that was shared. */
let gift: string;
let own: string;
let trashed: string;
let ownFolder: string;
/** A file of Pip's own on The Gift that they hid, so nobody else can open it. */
let secret: string;

const newBook = async (as: typeof asOther, title: string) =>
  (await as('POST', '/books', { files: [await sendEpub(as, title)] })).book.id as string;
const folderOf = async (book: string) => {
  const [b] = await ctx.sql<{ folder: string }[]>`select folder from books where id = ${book}`;
  return path.join(ctx.config.libraryDir, b!.folder);
};

/** Everyone's things on the owner's shared book (added-world.ts), and on Pip's. */
async function prepare(where: 'on disk' | 'in the bucket') {
  await start(where);
  gift = await newBook(asOther, 'The Gift');
  own = await newBook(asOther, 'The Secret');
  trashed = await newBook(asOther, 'The Regret');
  await shareBook(other.ctx, gift);
  await shareBook(other.ctx, trashed);
  ownFolder = await folderOf(own);
  const [e] = await ctx.sql<{ id: string }[]>`select id from editions where book_id = ${gift}`;
  // Pip's own on it.
  await asOther('PUT', `/progress/${e!.id}`, place(e!.id, 0.4));
  await asOther('POST', '/cards', { bookId: gift, question: 'Pip asks?', answer: 'Yes' });
  const notes = (title: string) => ({
    kind: 'summary',
    title,
    format: 'markdown',
    body: title,
    provenance: { madeBy: 'owner' },
  });
  await asOther('POST', `/books/${gift}/derived`, notes('Pip on the gift'));
  await asOther('POST', `/books/${own}/derived`, notes('Pip on the secret'));
  secret = await addTo(asOther, gift, 'k.mp3', 'Pip’s hidden reading');
  await asOther('PUT', `/editions/${secret}/alignment`, {
    ebookEditionId: e!.id,
    granularity: 'paragraph',
    coverage: 1,
    spans: [{ href: 'c1.xhtml', para: 0, startMs: 0, endMs: 900 }],
    provenance: { madeBy: 'owner' },
  });
  await hideEdition(other.ctx, secret, true);
  // Someone else's on it: files, one of them shared, a place, a card, notes and a shelf.
  const shown = await addTo(asThird, gift, 'g.mp3', 'Daggoo aloud');
  await shareEdition(third.ctx, shown, true);
  await addTo(asThird, gift, 'h.epub', 'Daggoo’s draft', { extent: 'companion' });
  await asThird('PUT', `/progress/${e!.id}`, place(e!.id, 0.7));
  await asThird('POST', '/cards', { bookId: gift, question: 'Daggoo asks?', answer: 'Yes' });
  await asThird('POST', `/books/${gift}/derived`, notes('Daggoo on the gift'));
  // A shelf of the shared library that Pip made, with both shared books on it.
  const { id: shelf } = await asOther('POST', '/shelves', { name: 'For everyone', shared: true });
  for (const bookId of [gift, library.book])
    await asThird('POST', `/shelves/${shelf}/books`, { bookId });
  // The owner's: a file everyone sees, one they kept to themselves with a card and notes about it, and a place.
  const aloud = await addTo(asOwner, gift, 'i.mp3', 'Ishmael aloud');
  await shareEdition(owner.ctx, aloud, true);
  const draft = await addTo(asOwner, gift, 'j.epub', 'Ishmael’s draft', { extent: 'companion' });
  await asOwner('POST', '/cards', {
    bookId: gift,
    question: 'Ishmael asks?',
    answer: 'Yes',
    source: { label: 'One', locator: { editionId: draft, fraction: 0.1 } },
  });
  await asOwner('POST', `/books/${gift}/derived`, {
    ...notes('Ishmael on the draft'),
    sources: [draft],
    scope: { editionId: draft, chapter: 'One' },
  });
  await asOwner('PUT', `/progress/${e!.id}`, place(e!.id, 0.9));
  // One of Pip's on the owner's book that the owner had hidden from the others.
  await hideEdition(owner.ctx, added.copy, true);
  await asOther('DELETE', `/books/${trashed}`);
  if (where === 'in the bucket') {
    await moveToBucket(system(ctx), { settleMs: -1000 });
    await sweep();
  }
  await settle();
}

const removedFor = async (days: number) => {
  await removePerson(owner.ctx, other.id);
  await ctx.sql`update users set removed_at = now() - make_interval(days => ${days}) where id = ${other.id}`;
};
const run = (sql?: postgres.Sql) =>
  deleteLeftPeople(sql ? ({ ...system(ctx), sql } as SystemCtx) : system(ctx));

/** What the two who stay find: everything of their own as it was, and Pip's shared things. */
async function whatStays() {
  await settle();
  await filesAreRight({ s3 });
  await rowsAreRight();
  const all = await everyRow();
  for (const [table, rows] of Object.entries(all)) expect(rows, table).not.toContain(other.id);
  // What Pip had hidden is gone, with the read-along made for it, and nobody has its name.
  expect(JSON.stringify(all)).not.toContain('Pip’s hidden reading');
  expect(await ctx.sql`select 1 from editions where id = ${secret}`).toHaveLength(0);
  expect(existsSync(ownFolder)).toBe(false);
  expect((await ctx.sql`select 1 from removed_folders`).length).toBe(0);
  expect((await ctx.sql`select 1 from removed_files`).length).toBe(0);

  const [nights, theGift] = [
    await finds(asOwner, library.book),
    await finds(asOwner, gift),
  ] as const;
  // On the owner's book: Pip's shared files, with the transcript and all read-along. Not Pip's draft, notes or cards.
  expect(nights.files).toEqual(
    [
      `${MARK} Nights`,
      `${MARK} Nights again`,
      `${MARK} Nights by ear`,
      'Pip aloud',
      'Pip’s copy (hidden)',
    ].sort(),
  );
  expect(nights.made).toContain('About Pip’s reading');
  expect(nights.made.join()).not.toMatch(/Pip’s (notes|thoughts)/);
  // (With the copy that is the owner's own now, hidden from others, and what is made for it.)
  expect(nights.pairs).toBe(4);
  expect((await finds(asThird, library.book)).pairs).toBe(2);
  expect((await finds(asThird, library.book)).files).not.toContain('Pip’s copy');
  await expect(asThird('GET', `/editions/${added.copy}`)).rejects.toThrow('404');
  expect(await audienceOfEdition(owner.ctx, added.copy)).toEqual({ people: [owner.id] });
  expect(nights.cards).toContain('Who reads?');
  expect(nights.places['Pip aloud']).toBe(0.7);
  expect(nights.chosen).toContain('Pip’s copy');
  // Pip's book is the owner's now, with what they had shared on it. Daggoo's private file isn't shown to them.
  expect(theGift.files).toEqual(['Daggoo aloud', 'Ishmael aloud', 'The Gift']);
  expect(theGift.places['The Gift']).toBe(0.9);
  expect(theGift.made).toEqual(['Ishmael on the draft']);
  expect(theGift.cards).toEqual(['Ishmael asks?']);
  // What the owner had kept to themselves on it is in a book of their own, and nothing points there from the old one.
  const [apart] = await ctx.sql<{ book: string; edition: string }[]>`
    select book_id as book, id as edition from editions where title = 'Ishmael’s draft'`;
  expect(apart!.book).not.toBe(gift);
  expect((await finds(asOwner, apart!.book)).files).toEqual(['Ishmael’s draft']);
  expect(await finds(asThird, apart!.book)).toBe('404');
  const pointing = await ctx.sql`
    select c.id from cards c where c.book_id = ${gift} and c.source::text like ${`%${apart!.edition}%`}
    union all select id from derived_items where book_id = ${gift}
      and (sources::text like ${`%${apart!.edition}%`} or scope::text like ${`%${apart!.edition}%`})`;
  expect(pointing).toHaveLength(0);
  expect(await shelfOf(asOwner)).toMatchObject({
    books: ['The Gift', 'The Gift', `${MARK} Days`, `${MARK} Nights`],
    trash: [`${MARK} Lost`],
  });

  const daggoo = await finds(asThird, gift);
  expect(daggoo.files).toEqual(['Daggoo aloud', 'Daggoo’s draft', 'Ishmael aloud', 'The Gift']);
  expect(daggoo.made).toEqual(['Daggoo on the gift']);
  expect(daggoo.cards).toEqual(['Daggoo asks?']);
  expect(daggoo.places['The Gift']).toBe(0.7);
  expect(await finds(asThird, library.book)).toMatchObject({
    shelves: ['Daggoo’s shelf'],
    chosen: ['Pip aloud'],
  });
  for (const [as, canChange] of [
    [asOwner, true],
    [asThird, false],
  ] as const)
    expect((await as('GET', '/shelves')).shared).toEqual([
      expect.objectContaining({ name: 'For everyone', bookCount: 2, canChange }),
    ]);
  const owners = await ctx.sql<{ title: string; owner_id: string; added_by: string | null }[]>`
    select e.title, b.owner_id, e.added_by from editions e join books b on b.id = e.book_id
    where e.title in ('The Gift', 'Ishmael aloud', 'Pip aloud', 'Pip’s copy', 'Daggoo aloud') order by e.title`;
  expect(owners.every((o) => o.owner_id === owner.id)).toBe(true);
  expect(owners.filter((o) => o.added_by).map((o) => o.title)).toEqual(['Daggoo aloud']);
}
/** Ebooks and audio that stay: five of the owner's, two that were Pip's on them, five on the gift. */
const FILES = 12;

describe.each(['on disk', 'in the bucket'] as const)(
  'thirty days after, with files %s',
  (where) => {
    beforeEach(() => prepare(where));

    it('what they shared stays, all else of theirs goes, and the others keep everything', async () => {
      await removedFor(31);
      const heard = await hears(async () => expect(await run()).toBe(1));
      // Another name is on what they shared now, for everyone.
      for (const book of [gift, library.book])
        expect(
          heard
            .filter(([, e]) => e.reason === 'book_updated' && e.bookId === book)
            .map(([name]) => name),
        ).toEqual(expect.arrayContaining(['owner', 'reader']));
      await whatStays();
      const files = await ctx.sql`select 1 from files`;
      expect(files).toHaveLength(FILES);
      if (where === 'in the bucket') {
        await sweep();
        expect(s3.objects.size).toBe(FILES);
        await filesAreRight({ s3 });
      }
      // Doing it again finds nothing to do.
      const before = await everyRow();
      expect(await run()).toBe(0);
      expect(await everyRow()).toEqual(before);
    });

    it('lets the book’s owner show an inherited hidden file or remove it', async () => {
      await hideEdition(owner.ctx, added.audio, true);
      await removedFor(31);
      expect(await run()).toBe(1);
      await expect(hideEdition(third.ctx, added.copy, false)).rejects.toThrow('not found');
      await hideEdition(owner.ctx, added.copy, false);
      expect((await finds(asThird, library.book)).files).toContain('Pip’s copy');
      await asOwner('DELETE', `/editions/${added.audio}`);
      await expect(asOwner('GET', `/editions/${added.audio}`)).rejects.toThrow('404');
      if (where === 'in the bucket') await sweep();
      await filesAreRight({ s3 });
    });

    it('stopped at any question to the database, loses nothing of the others’, and goes on the next day', async () => {
      await removedFor(31);
      const others = async () =>
        ctx.sql`select 'card' as what, c.question as name from cards c join decks d on d.id = c.deck_id where d.owner_id <> ${other.id}
        union all select 'notes', title from derived_items where owner_id <> ${other.id} and kind = 'summary'
        union all select 'place', user_id::text || edition_id from progress where user_id <> ${other.id}
        union all select 'shelf', shelf_id::text || book_id from shelf_books sb join shelves s on s.id = sb.shelf_id
          where s.user_id is distinct from ${other.id}
        union all select 'file', e.title from editions e join books b on b.id = e.book_id
          where coalesce(e.added_by, b.owner_id) <> ${other.id} and e.title not like 'Pip%' and e.title <> 'The Gift' order by 1, 2`;
      const had = [...(await others())];
      let stops = 0;
      for (let n = 1; n < 400; n++) {
        // Each day it gets one question further than the day before, from where it was.
        const gone = await run(failingAt(n)).catch(() => 0);
        await filesAreRight({ strays: true, s3 });
        await rowsAreRight();
        expect([...(await others())]).toEqual(had);
        // At no moment is what Pip had hidden in a book of someone else's.
        expect(
          await ctx.sql`select 1 from editions e join books b on b.id = e.book_id
            where e.id = ${secret} and b.owner_id <> ${other.id}`,
        ).toHaveLength(0);
        if (gone) break;
        stops++;
        expect((await ctx.sql`select 1 from users where id = ${other.id}`).length).toBe(1);
      }
      expect(stops).toBeGreaterThan(15);
      await sweepFolders(system(ctx));
      await whatStays();
    });
  },
);

describe('what they had hidden', () => {
  beforeEach(() => prepare('on disk'));

  const sizeOf = async (...editions: string[]) =>
    (
      await ctx.sql<{ size: number }[]>`
        select sum(size_bytes)::float8 as size from files where edition_id = any(${editions}::uuid[])`
    )[0]!.size;
  const editionCalled = async (title: string) =>
    (await ctx.sql<{ id: string }[]>`select id from editions where title = ${title}`)[0]!.id;

  it('is said before they are removed, as how many files and how big, never which', async () => {
    const { people } = await asOwner('GET', '/people');
    const pip = people.find((p: { id: string }) => p.id === other.id);
    // The one they hid on their own shared book, and the one they kept to themselves on the owner's. Not the file
    // they shared there that the owner hid: the owner can open that one, and it stays.
    expect(pip.onlyTheirs).toEqual({
      files: 2,
      sizeBytes: await sizeOf(secret, added.draft),
    });
    expect(JSON.stringify(people)).not.toMatch(/hidden reading|draft/i);
    // Nothing to say about someone who keeps nothing in books that stay.
    await ctx.sql`delete from editions where id = ${await editionCalled('Daggoo’s draft')}`;
    const after = await listPeople(owner.ctx);
    expect(after.find((p) => p.id === third.id)).not.toHaveProperty('onlyTheirs');
  });

  it('goes, but not what others added that they hid, and notes they shared about it stay', async () => {
    const theirs = [await editionCalled('Daggoo aloud'), await editionCalled('Ishmael aloud')];
    for (const e of theirs) await hideEdition(other.ctx, e, true);
    const { id: note } = await asOther('POST', `/books/${gift}/derived`, {
      kind: 'summary',
      title: 'Pip on a reading',
      format: 'markdown',
      body: 'As heard.',
      provenance: { madeBy: 'owner' },
      sources: [secret],
      scope: { editionId: secret, chapter: 'One' },
    });
    await shareDerived(other.ctx, note, true);
    await removedFor(31);
    expect(await run()).toBe(1);
    await settle();
    await filesAreRight({ s3 });
    await rowsAreRight();
    // Someone else's file doesn't go because Pip hid it.
    expect(await ctx.sql`select 1 from editions where id = any(${theirs}::uuid[])`).toHaveLength(2);
    const [kept] =
      await ctx.sql`select owner_id, sources, scope from derived_items where id = ${note}`;
    expect(kept!.owner_id).toBe(owner.id);
    expect(JSON.stringify(kept)).not.toContain(secret);
    const { shared } = await asThird('GET', `/books/${gift}/derived`);
    expect(shared.map((i: { title: string }) => i.title)).toContain('Pip on a reading');
  });
});

/** Where an edition's file is on disk. */
const onDisk = async (edition: string) => {
  const [f] = await ctx.sql<{ folder: string; rel: string }[]>`
    select b.folder, f.rel_path as rel from files f join editions e on e.id = f.edition_id
    join books b on b.id = e.book_id where e.id = ${edition}`;
  return path.join(ctx.config.libraryDir, f!.folder, f!.rel);
};
const jsonOf = async (book: string) =>
  readFileSync(path.join(await folderOf(book), 'book.json'), 'utf8');
const leave = async (who: typeof other) => {
  await removePerson(owner.ctx, who.id);
  await ctx.sql`update users set removed_at = now() - interval '31 days' where id = ${who.id}`;
  expect(await run()).toBe(1);
  await settle();
};

describe('deleted files that can’t be cleared at once', () => {
  beforeEach(() => prepare('on disk'));

  it('stay noted until they are gone and book.json no longer names them, and no warning names them', async () => {
    const files = [await onDisk(secret), await onDisk(added.draft)];
    const folders = [...new Set(files.map((f) => path.dirname(f)))];
    const said: string[] = [];
    const spies = (['warn', 'error'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation((...args) => void said.push(args.join(' '))),
    );
    for (const f of folders) chmodSync(f, 0o500);
    try {
      await leave(other);
      // The account is gone, and the files aren't yet.
      expect(await ctx.sql`select 1 from users where id = ${other.id}`).toHaveLength(0);
      for (const f of files) expect(existsSync(f)).toBe(true);
      await sweepFolders(system(ctx));
      expect(await ctx.sql`select 1 from removed_files where path is not null`).not.toHaveLength(0);
    } finally {
      for (const f of folders) chmodSync(f, 0o700);
      for (const spy of spies) spy.mockRestore();
    }
    expect(said.join('\n')).toContain('could not clear a file');
    expect(said.join('\n')).not.toMatch(/hidden reading|draft|The Gift|Nights|\.mp3|\.epub/i);
    await sweepFolders(system(ctx));
    for (const f of files) expect(existsSync(f)).toBe(false);
    expect(await jsonOf(gift)).not.toContain(secret);
    expect(await jsonOf(library.book)).not.toContain(added.draft);
    expect(await ctx.sql`select 1 from removed_files`).toHaveLength(0);
    // (Moving the owner's own draft out left a second name behind, which does no harm.)
    await filesAreRight({ s3, strays: true });
  });

  it('are cleared another day when the server stops as soon as the book is handed on', async () => {
    const file = await onDisk(secret);
    const spies = [
      vi.spyOn(FileMoves.prototype, 'finish').mockResolvedValue(),
      vi.spyOn(FileMoves.prototype, 'erase').mockRejectedValue(new Error('Stopped here.')),
    ];
    try {
      await leave(other);
      expect(existsSync(file)).toBe(true);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    await sweepFolders(system(ctx));
    expect(existsSync(file)).toBe(false);
    expect(await jsonOf(gift)).not.toContain(secret);
    expect(await ctx.sql`select 1 from removed_files`).toHaveLength(0);
  });

  it('are cleared from where they are when the book’s folder is renamed meanwhile', async () => {
    const file = await onDisk(secret);
    const spies = [
      vi.spyOn(FileMoves.prototype, 'finish').mockResolvedValue(),
      vi.spyOn(FileMoves.prototype, 'erase').mockRejectedValue(new Error('Stopped here.')),
    ];
    try {
      await leave(other);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    const from = await folderOf(gift);
    let sweeping: Promise<void> | undefined;
    // As an edit of the title does, while the sweep waits for the book.
    await ctx.sql.begin(async (tx) => {
      await tx`select 1 from books where id = ${gift} for update`;
      sweeping = sweepFolders(system(ctx));
      await expect
        .poll(
          async () =>
            (
              await ctx.sql`select 1 from pg_stat_activity
                where datname = current_database() and wait_event_type = 'Lock'`
            ).length,
        )
        .toBeGreaterThan(0);
      renameSync(from, `${from} again`);
      await tx`update books set folder = folder || ' again' where id = ${gift}`;
    });
    await sweeping;
    expect(existsSync(path.join(`${from} again`, path.relative(from, file)))).toBe(false);
    expect(await jsonOf(gift)).not.toContain(secret);
    expect(await ctx.sql`select 1 from removed_files`).toHaveLength(0);
  });
});

describe('a server that skips updates until files may have been handed on unmarked', () => {
  beforeEach(() => prepare('on disk'));

  it('keeps the hidden files that are old enough to be such', async () => {
    const drizzle = path.join(import.meta.dirname, '../drizzle');
    const name = readdirSync(drizzle).find((f) => f.startsWith('0022_'))!;
    const statement = readFileSync(path.join(drizzle, name), 'utf8')
      .split('--> statement-breakpoint')
      .find((s) => s.includes('UPDATE "editions"'))!;
    const updateOn = (day: string) =>
      ctx.sql.unsafe(statement.replaceAll('now()', `timestamptz '${day}'`));
    const titles = async (which: ReturnType<typeof ctx.sql>) =>
      (await ctx.sql`select title from editions where ${which} order by title`).map((e) => e.title);
    await ctx.sql`update editions set created_at = '2027-01-01'`;

    // In time, and too new to have been anyone else's who has been gone 30 days.
    await updateOn('2027-01-21');
    await updateOn('2027-01-25');
    expect(await titles(ctx.sql`handed_down`)).toEqual([]);

    await updateOn('2027-03-01');
    const hidden = await titles(ctx.sql`added_by is null and hidden_at is not null`);
    expect(hidden).not.toEqual([]);
    expect(await titles(ctx.sql`handed_down`)).toEqual(hidden);
  });
});

describe('a file that someone else added, when two people leave one after the other', () => {
  beforeEach(() => prepare('on disk'));

  const daggoos = async () =>
    (await ctx.sql<{ id: string }[]>`select id from editions where title = 'Daggoo aloud'`)[0]!.id;

  it.each(['the one who added it', 'whose book it is'])(
    'stays, with the book’s owner hiding it, when %s leaves first',
    async (first) => {
      const file = await daggoos();
      const at = await onDisk(file);
      await hideEdition(other.ctx, file, true);
      for (const who of first === 'whose book it is' ? [other, third] : [third, other]) {
        await leave(who);
        // Nothing says it goes with whoever has the book now.
        const still = (await listPeople(owner.ctx)).find((p) => p.id === other.id);
        if (still && !still.removedAt) expect(still.onlyTheirs?.files).toBe(2);
      }
      expect(existsSync(at)).toBe(true);
      // The next one with the book sees it, still hidden, and nothing that either had kept to themselves.
      expect((await finds(asOwner, gift)).files).toEqual([
        'Daggoo aloud (hidden)',
        'Ishmael aloud',
        'The Gift',
      ]);
      await expect(asOwner('GET', `/editions/${secret}`)).rejects.toThrow('404');
      expect(
        await ctx.sql`select title from editions where title in ('Pip’s hidden reading', 'Pip’s draft', 'Daggoo’s draft')`,
      ).toHaveLength(0);
      await filesAreRight({ s3 });
    },
  );
});

describe('what others had with a file that is deleted', () => {
  beforeEach(() => prepare('on disk'));

  it('stays, but for their place in it, which goes as when a file is removed by itself', async () => {
    const places = async (edition: string) =>
      (
        await ctx.sql`select 1 from progress where user_id = ${third.id} and edition_id = ${edition}`
      ).length;
    // While both could be opened.
    await hideEdition(other.ctx, secret, false);
    const [aloud] = await ctx.sql<
      { id: string }[]
    >`select id from editions where title = 'Ishmael aloud'`;
    for (const e of [secret, aloud!.id]) await asThird('PUT', `/progress/${e}`, place(e, 0.3));
    await asThird('POST', '/cards', {
      bookId: gift,
      question: 'Daggoo heard?',
      answer: 'Yes',
      source: { label: 'One', locator: { editionId: secret, fraction: 0.1 } },
    });
    const { id: note } = await asThird('POST', `/books/${gift}/derived`, {
      kind: 'summary',
      title: 'Daggoo on the reading',
      format: 'markdown',
      body: 'As heard.',
      provenance: { madeBy: 'owner' },
      sources: [secret],
      scope: { editionId: secret, chapter: 'One' },
    });
    await hideEdition(other.ctx, secret, true);
    expect(await places(secret)).toBe(1);
    await leave(other);
    expect(await places(secret)).toBe(0);
    expect((await finds(asThird, gift)).cards).toContain('Daggoo heard?');
    expect((await asThird('GET', `/derived/${note}`)).title).toBe('Daggoo on the reading');
    // The same as removing a file does today.
    await asOwner('DELETE', `/editions/${aloud!.id}`);
    expect(await places(aloud!.id)).toBe(0);
  });
});

describe.each(['on disk', 'in the bucket'] as const)(
  'names that differ only in case, with files %s',
  (where) => {
    beforeEach(() => prepare(where));

    it('are two files: the hidden one goes and the other stays', async () => {
      const hidden = await addTo(asOther, gift, 'Hidden file.mp3', 'Hidden file');
      const shown = await addTo(asOther, gift, 'HIDDEN FILE.mp3', 'HIDDEN FILE');
      // (Both start hidden.)
      await hideEdition(other.ctx, shown, false);
      const [a, b] = [await onDisk(hidden), await onDisk(shown)];
      expect(a).not.toBe(b);
      expect(a.toLowerCase()).toBe(b.toLowerCase());
      if (where === 'in the bucket') {
        await moveToBucket(system(ctx), { settleMs: -1000 });
        await sweep();
      }
      await leave(other);
      expect(existsSync(a)).toBe(false);
      expect(existsSync(b)).toBe(where === 'on disk');
      expect(await ctx.sql`select 1 from removed_files`).toHaveLength(0);
      if (where === 'in the bucket') await sweep();
      await filesAreRight({ s3 });
    });
  },
);

describe('a name that the database has in other case', () => {
  beforeEach(() => prepare('on disk'));

  it('is kept when it is the same file, as on a disk that ignores case, and cleared when not', async () => {
    const named = await onDisk(secret);
    const other = path.join(path.dirname(named), path.basename(named).toUpperCase());
    expect(other).not.toBe(named);
    const clear = async () => {
      const moves = new FileMoves(ctx.config.libraryDir);
      moves.drop(other);
      await moves.finish(ctx);
    };
    linkSync(named, other);
    await clear();
    expect(existsSync(other)).toBe(true);
    rmSync(other);
    writeFileSync(other, 'another');
    await clear();
    expect(existsSync(other)).toBe(false);
    expect(existsSync(named)).toBe(true);
  });
});

/** A database that fails at the `n`th thing asked, in a transaction or not. */
function failingAt(n: number): postgres.Sql {
  let asked = 0;
  const counting = <T extends object>(on: T): T =>
    new Proxy(on, {
      apply(t, self, args) {
        // (Only whole questions: names and pieces of one are asked for in passing.)
        const text = Array.isArray(args[0]) && 'raw' in args[0] ? args[0].join('').trim() : '';
        // (And not when old names of files are cleared: then one is left over, which does no harm.)
        const clearing = text.endsWith('for no key update');
        if (/^(select|update|insert|delete)\b/.test(text) && !clearing && ++asked === n)
          return Promise.reject(new Error('Stopped here.'));
        return Reflect.apply(t as never, self, args);
      },
      get: (t, key) =>
        key === 'begin'
          ? (work: (tx: object) => unknown) =>
              (t as unknown as postgres.Sql).begin((tx) => work(counting(tx)))
          : Reflect.get(t, key),
    });
  return counting(ctx.sql);
}

describe('the thirty days', () => {
  beforeEach(() => prepare('on disk'));

  it('checks the deadline after waiting for the person’s lock', async () => {
    await removedFor(29);
    await ctx.sql`update users set removed_at = clock_timestamp() - interval '720 hours' + interval '1 second' where id = ${other.id}`;
    let result!: Promise<unknown>;
    await ctx.sql.begin(async (tx) => {
      await tx`select 1 from users where id = ${other.id} for update`;
      result = bringBack(owner.ctx, other.id).catch((error: unknown) => error);
      await vi.waitFor(
        async () => {
          expect(
            await tx`select 1 from pg_stat_activity a where pg_backend_pid() = any(pg_blocking_pids(a.pid))`,
          ).toHaveLength(1);
        },
        { timeout: 10000 },
      );
      await tx`select pg_sleep(1.05)`;
    });
    expect(await result).toMatchObject({ code: 'too_late' });
  });

  it('leaves a file that another edition still names on disk', async () => {
    await ctx.sql`update files set rel_path=(select rel_path from files where edition_id=${library.ebook} limit 1)
      where edition_id=${added.draft}`;
    await removedFor(31);
    expect(await run()).toBe(1);
    await filesAreRight({ s3, strays: true });
  });

  it('wait for a restore that is still committing when cleanup sees the old row', async () => {
    await removedFor(31);
    let work!: Promise<number>;
    await ctx.sql.begin(async (tx) => {
      // As at the end of bringBack, which got the lock before the deadline.
      await tx`update users set removed_at = null where id = ${other.id}`;
      work = run();
      await vi.waitFor(
        async () => {
          expect(
            await tx`select 1 from pg_stat_activity a where pg_backend_pid() = any(pg_blocking_pids(a.pid))`,
          ).toHaveLength(1);
        },
        { timeout: 10000 },
      );
    });
    expect(await work).toBe(0);
    expect(existsSync(ownFolder)).toBe(true);
    expect(await ctx.sql`select id from books where owner_id = ${other.id}`).toHaveLength(3);
    await filesAreRight({ s3 });
  });

  it('let only one cleanup run, and never restore half a library after a clock correction', async () => {
    await removedFor(31);
    await ctx.sql
      .unsafe(`create function pause_delete() returns trigger language plpgsql as $$ begin
      raise exception 'Not now.'; end $$;
      create trigger pause_delete before delete on books for each row execute function pause_delete()`);
    try {
      expect(await run()).toBe(0);
      await removedFor(29);
      await expect(bringBack(owner.ctx, other.id)).rejects.toMatchObject({ code: 'too_late' });
    } finally {
      await ctx.sql.unsafe('drop trigger pause_delete on books; drop function pause_delete()');
    }
    expect((await Promise.all([run(), run()])).sort((a, b) => a - b)).toEqual([0, 1]);
    await whatStays();
  });

  it('passes on only transcripts and read-along whose sources stay, even midway', async () => {
    // Keep the private draft and its read-along in place long enough to inspect their ownership.
    const { id } = await asOther('PUT', `/editions/${added.audio}/alignment`, {
      ebookEditionId: added.draft,
      granularity: 'paragraph',
      coverage: 1,
      spans: [{ href: 'c1.xhtml', para: 0, startMs: 0, endMs: 900 }],
      provenance: { madeBy: 'owner' },
    });
    await removedFor(31);
    await ctx.sql.unsafe(`create function pause_drop() returns trigger language plpgsql as $$ begin
      raise exception 'Not now.'; end $$;
      create trigger pause_drop before delete on editions for each row when (old.id <> '${secret}') execute function pause_drop()`);
    try {
      expect(await run()).toBe(0);
      const maker = async (item: string) =>
        (await ctx.sql`select owner_id from derived_items where id = ${item}`)[0]?.owner_id;
      expect(await maker(added.transcript)).toBe(owner.id);
      expect(await maker(added.pairs.own)).toBe(owner.id);
      expect(await maker(id)).toBe(other.id);
    } finally {
      await ctx.sql.unsafe('drop trigger pause_drop on editions; drop function pause_drop()');
    }
    expect(await run()).toBe(1);
    expect(await ctx.sql`select 1 from derived_items where id = ${id}`).toHaveLength(0);
    await whatStays();
  });

  it('are thirty whole days, and nothing goes before', async () => {
    await removedFor(29);
    const before = await everyRow();
    expect(await run()).toBe(0);
    expect(await everyRow()).toEqual(before);
    await ctx.sql`update users set removed_at = now() - interval '30 days' + interval '1 minute' where id = ${other.id}`;
    expect(await run()).toBe(0);
    await ctx.sql`update users set removed_at = now() - interval '30 days' - interval '1 second' where id = ${other.id}`;
    expect(await run()).toBe(1);
  });

  it('are nobody’s who is still here, or was brought back', async () => {
    expect(await run()).toBe(0);
    await removedFor(29);
    await bringBack(owner.ctx, other.id);
    expect(await run()).toBe(0);
    expect((await ctx.sql`select 1 from users`).length).toBe(3);
  });

  it('leave their books alone in the trash until then, and out of the way of the server’s', async () => {
    await removedFor(5);
    await ctx.sql`update books set deleted_at = now() - interval '20 days' where id = ${trashed}`;
    expect((await ctx.sql`select 1 from books where id = ${trashed}`).length).toBe(1);
    expect((await shelfOf(asOwner)).trash).toEqual([`${MARK} Lost`]);
  });

  it('end for each person apart: one who can’t be deleted yet doesn’t keep the others', async () => {
    await removedFor(40);
    await removePerson(owner.ctx, third.id);
    await ctx.sql`update users set removed_at = now() - interval '31 days' where id = ${third.id}`;
    const [job] = await ctx.sql`insert into jobs (kind, status, label, user_id)
      values ('import', 'running', 'Adding', ${other.id}) returning id`;
    // Something of Pip's can't be deleted.
    await ctx.sql.unsafe(`create function stay() returns trigger language plpgsql as $$ begin
      if old.id = '${own}' then raise exception 'Not now.'; end if; return old; end $$;
      create trigger stay before delete on books for each row execute function stay()`);
    try {
      expect(await run()).toBe(1);
      expect(
        (await ctx.sql`select id from users where id <> ${owner.id}`).map((u) => u.id),
      ).toEqual([other.id]);
      await filesAreRight({ strays: true, s3 });
      expect(existsSync(ownFolder)).toBe(true);
      // What was still being added for them isn't any more.
      expect((await ctx.sql`select status from jobs where id = ${job!.id}`)[0]!.status).toBe(
        'cancelled',
      );
    } finally {
      await ctx.sql.unsafe('drop trigger stay on books; drop function stay()');
    }
    expect(await run()).toBe(1);
    await settle();
    await filesAreRight({ s3 });
    await rowsAreRight();
  });
});

describe('folders', () => {
  beforeEach(() => prepare('on disk'));

  it('of theirs that can’t be cleared at once are cleared another day', async () => {
    await removedFor(31);
    // The disk refuses.
    chmodSync(ownFolder, 0o500);
    try {
      expect(await run()).toBe(1);
      expect(existsSync(ownFolder)).toBe(true);
      expect(await ctx.sql`select folder from removed_folders`).toHaveLength(1);
      await sweepFolders(system(ctx));
      expect(existsSync(ownFolder)).toBe(true);
    } finally {
      chmodSync(ownFolder, 0o700);
    }
    await sweepFolders(system(ctx));
    await whatStays();
  });

  it('are left alone when a book has them now', async () => {
    const [b] = await ctx.sql<{ folder: string }[]>`select folder from books where id = ${own}`;
    const author = path.dirname(b!.folder);
    await ctx.sql`insert into removed_folders (folder) values (${b!.folder}), (${author}), (${b!.folder + '/.'}), ('Nobody/Here')`;
    await sweepFolders(system(ctx));
    expect(existsSync(ownFolder)).toBe(true);
    expect(await ctx.sql`select 1 from removed_folders`).toHaveLength(0);
    await filesAreRight({ s3 });
  });

  it('they had as sources stay as they are, and can be someone else’s then', async () => {
    const dir = path.join(ctx.config.sourcesDir, 'pip');
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'sea.epub');
    const bytes = epub('The Sea', 'A. Sailor', ['Wet.']);
    writeFileSync(file, bytes);
    const source = await asOwner('POST', '/sources', { path: 'pip', personId: other.id });
    expect(source.person).toEqual({ id: other.id, name: other.name, removed: false });
    await runScan(system(ctx), null, source.id);
    expect((await shelfOf(asOther)).books).toContain('The Sea');
    await removedFor(31);
    expect(await run()).toBe(1);
    expect(existsSync(file)).toBe(true);
    expect((await asOwner('GET', '/sources')).map((s: any) => s.id)).not.toContain(source.id);
    expect(await ctx.sql`select 1 from source_files where path like ${`${dir}%`}`).toHaveLength(0);
    // The same folder, for the third.
    const again = await asOwner('POST', '/sources', { path: 'pip', personId: third.id });
    await runScan(system(ctx), null, again.id);
    expect((await shelfOf(asThird)).books).toContain('The Sea');
    expect((await shelfOf(asOwner)).books).not.toContain('The Sea');
  });
});

describe('when the server dies before the files are cleared', () => {
  it('every file is where the library says, and their own folders are cleared later', async () => {
    await prepare('on disk');
    await removedFor(31);
    vi.spyOn(FileMoves.prototype as any, 'clear').mockResolvedValue(undefined);
    expect(await run()).toBe(1);
    vi.restoreAllMocks();
    await sweepFolders(system(ctx));
    await filesAreRight({ strays: true, s3 });
    await rowsAreRight();
    expect(existsSync(ownFolder)).toBe(false);
  });
});
