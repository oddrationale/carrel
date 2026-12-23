/**
 * Sharing books, and what people add to them, with everyone on this server.
 *
 * No route or tool leads here yet: sharing gets its screens in a later release (issue #41), and with one person
 * on a server it would do nothing. test/access-declared.test.ts keeps it that way.
 */
import type { PersonCtx } from './context.js';
import {
  audienceOfBook,
  audienceOfDerived,
  audienceOfEdition,
  changeBook,
  changeDerived,
  changeEdition,
  seeEdition,
} from './access.js';
import { badRequest, notFound } from '../lib/http.js';
import { publish, type Audience } from '../lib/events.js';
import { READ_ALONG, TRANSCRIPT } from '../db/schema.js';
import { getDerived } from './derived.js';
import { movingFiles } from './file-moves.js';
import { keepOwn, type Kept } from './keep-own.js';
import { lockBooks, writeBookJson } from './library.js';

function changed(ctx: PersonCtx, reason: string, bookId: string, to: Audience) {
  void writeBookJson(ctx, bookId).catch(() => {});
  void publish(ctx.sql, { type: 'library', data: { reason, bookId } }, to);
}

/** Let everyone on the server see a book of the viewer's. Files and notes that others add stay theirs to share. */
export async function shareBook(ctx: PersonCtx, id: string): Promise<void> {
  await changeBook(ctx, id);
  await ctx.sql`update books set shared_at = coalesce(shared_at, now()) where id = ${id}::uuid`;
  changed(ctx, 'book_shared', id, await audienceOfBook(ctx, id));
}

/** Keep a book of the viewer's to themselves again. Whoever added something to it goes on with that in a book of their own. */
export async function stopSharingBook(ctx: PersonCtx, id: string): Promise<Kept[]> {
  await changeBook(ctx, id);
  const audience = await audienceOfBook(ctx, id);
  const kept = await movingFiles(ctx, async (tx, moves) => {
    const book = (await lockBooks(tx, id)).get(id);
    if (!book) throw notFound('Book not found.');
    await tx`update books set shared_at = null where id = ${id}::uuid`;
    return keepOwn(tx, moves, book);
  });
  for (const k of kept) await writeBookJson(ctx, k.bookId).catch(() => {});
  changed(ctx, 'book_unshared', id, audience);
  return kept;
}

/** An edition that someone added to another's book. What came with a book goes with it. */
async function bookOfAdded(ctx: PersonCtx, id: string): Promise<string> {
  const { book_id } = await seeEdition(ctx, id);
  const [e] = await ctx.sql`select 1 from editions where id = ${id}::uuid and added_by is not null`;
  if (!e) throw badRequest('This came with the book, so it’s shared when the book is.');
  return book_id;
}

/** Let everyone who sees the book see a file the viewer added to it, or take that back. It doesn't undo hiding. */
export async function shareEdition(ctx: PersonCtx, id: string, on: boolean): Promise<void> {
  const bookId = await bookOfAdded(ctx, id);
  await changeEdition(ctx, id);
  const before = await audienceOfEdition(ctx, id);
  await ctx.sql`
    update editions set shared_at = ${on ? ctx.sql`coalesce(shared_at, now())` : null} where id = ${id}::uuid`;
  changed(ctx, 'edition_changed', bookId, on ? await audienceOfEdition(ctx, id) : before);
}

/** Keep a file that someone shared on the viewer's book from everyone but them and whoever added it, or undo that. */
export async function hideEdition(ctx: PersonCtx, id: string, on: boolean): Promise<void> {
  const bookId = await bookOfAdded(ctx, id);
  await changeBook(ctx, bookId);
  const before = await audienceOfEdition(ctx, id);
  await ctx.sql`
    update editions set hidden_at = ${on ? ctx.sql`coalesce(hidden_at, now())` : null} where id = ${id}::uuid`;
  changed(ctx, 'edition_changed', bookId, on ? before : await audienceOfEdition(ctx, id));
}

/** Let everyone who sees the book read notes the viewer made from it, or take that back. */
export async function shareNotes(ctx: PersonCtx, id: string, on: boolean): Promise<void> {
  const item = await getDerived(ctx, id);
  if (item.kind === TRANSCRIPT || item.kind === READ_ALONG)
    throw badRequest('This goes with the editions it was made for.');
  await changeDerived(ctx, id);
  const before = await audienceOfDerived(ctx, id);
  await ctx.sql`
    update derived_items set shared_at = ${on ? ctx.sql`coalesce(shared_at, now())` : null} where id = ${id}::uuid`;
  changed(ctx, 'derived_changed', item.bookId, on ? await audienceOfDerived(ctx, id) : before);
}
