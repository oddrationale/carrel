/**
 * For the tests of what becomes of everything of someone who was removed (leaving.test.ts, leaving-files.test.ts):
 * someone about to leave, with things of three people on their shared book, and what those who stay find.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import type postgres from 'postgres';
import { expect } from 'vite-plus/test';
import type { SystemCtx } from '../src/services/context.js';
import { audienceOfEdition } from '../src/services/access.js';
import { deleteLeftPeople } from '../src/services/leaving.js';
import { removePerson } from '../src/services/people.js';
import { hideEdition, shareBook, shareEdition } from '../src/services/sharing.js';
import { moveToBucket } from '../src/services/storage.js';
import { addTo, filesAreRight, finds, place, rowsAreRight, shelfOf, sweep } from './added-world.js';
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
import { added, s3, start } from './files-apart.js';
import { MARK } from './full-library.js';
import { system } from './people.js';

/** A book of Pip's that they shared, one that they didn't, and one in the trash that was shared. */
export let gift: string;
export let own: string;
export let trashed: string;
export let ownFolder: string;
/** A file of Pip's own on The Gift that they hid, so nobody else can open it. */
export let secret: string;

const newBook = async (as: typeof asOther, title: string) =>
  (await as('POST', '/books', { files: [await sendEpub(as, title)] })).book.id as string;
export const folderOf = async (book: string) => {
  const [b] = await ctx.sql<{ folder: string }[]>`select folder from books where id = ${book}`;
  return path.join(ctx.config.libraryDir, b!.folder);
};

/** Everyone's things on the owner's shared book (added-world.ts), and on Pip's. */
export async function prepare(where: 'on disk' | 'in the bucket') {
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

export const removedFor = async (days: number) => {
  await removePerson(owner.ctx, other.id);
  await ctx.sql`update users set removed_at = now() - make_interval(days => ${days}) where id = ${other.id}`;
};
export const run = (sql?: postgres.Sql) =>
  deleteLeftPeople(sql ? ({ ...system(ctx), sql } as SystemCtx) : system(ctx));

/** What the two who stay find: everything of their own as it was, and Pip's shared things. */
export async function whatStays() {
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
