/**
 * Sharing books, and the files people add to them, with everyone on this server. Notes and flashcards are never
 * shared.
 *
 * Someone in the app does this (api/library-routes.ts, closed to access tokens), or their agent with Full access, which
 * has to ask them first (mcp/sharing-tools.ts). Nothing else leads here (test/access-declared.test.ts). Tools that
 * would change who sees something in passing ask first too (mcp/agree.ts).
 *
 * What others kept when a book is no longer shared isn't told to its owner: it would say who has something private.
 */
import type postgres from 'postgres';
import type { Check, PersonCtx } from './context.js';
import {
  audienceOfBook,
  audienceOfEdition,
  changeBook,
  changeEdition,
  either,
  seeEdition,
  sharedShelf,
} from './access.js';
import { badRequest } from '../lib/http.js';
import { publish, type Audience } from '../lib/events.js';
import { log } from '../lib/log.js';
import { movingFiles } from './file-moves.js';
import { keepOwn, type Kept } from './keep-own.js';
import { holdBookOf, lockBooks, writeBookJson, type LockedBook } from './library.js';

const tell = (ctx: PersonCtx, reason: string, to: Audience, bookId?: string) =>
  void publish(ctx.sql, { type: 'library', data: { reason, ...(bookId ? { bookId } : {}) } }, to);

/** A book of the viewer's, which nothing else changes until this transaction is over. */
async function lockOwn(now: PersonCtx, id: string): Promise<LockedBook> {
  await changeBook(now, id);
  const [book] = (await lockBooks(now.sql, id)).values();
  // (Again, now that it stays as it is.)
  await changeBook(now, id);
  return book!;
}

const offSharedShelves = (now: PersonCtx, id: string) => now.sql`
  delete from shelf_books sb using shelves s
  where s.id = sb.shelf_id and sb.book_id = ${id}::uuid and ${sharedShelf(now, 's')}`;

/** Who hears of it, or null when it was shared already. */
const share = (ctx: PersonCtx, id: string, check?: Check): Promise<Audience | null> =>
  ctx.sql.begin(async (q) => {
    const tx = q as unknown as postgres.Sql;
    const now = { ...ctx, sql: tx };
    const book = await lockOwn(now, id);
    if (book.shared_at) return null;
    await check?.(now);
    // (It was on none, unless the version before 0019 stopped sharing it.)
    await offSharedShelves(now, id);
    await tx`update books set shared_at = now() where id = ${id}::uuid`;
    return audienceOfBook(now, id);
  }) as Promise<Audience | null>;

/** Who saw it until now, or null when it wasn't shared; and who goes on with something in a book of their own. */
async function stopSharing(
  ctx: PersonCtx,
  id: string,
  check?: Check,
): Promise<{ to: Audience | null; kept: Kept[] }> {
  const done = await movingFiles(ctx, async (tx, moves) => {
    const now = { ...ctx, sql: tx };
    const book = await lockOwn(now, id);
    if (!book.shared_at) return { to: null, kept: [] };
    await check?.(now);
    const to = await audienceOfBook(now, id);
    await tx`update books set shared_at = null where id = ${id}::uuid`;
    // (Also those that whoever owns the book put it on. Sharing it again doesn't put it back.)
    await offSharedShelves(now, id);
    return { to, kept: await keepOwn(tx, moves, book) };
  });
  if (done.to)
    for (const b of [id, ...done.kept.map((k) => k.bookId)])
      await writeBookJson(ctx, b).catch(() => {});
  return done;
}

/** Let everyone on the server see a book of the viewer's. Files that others add stay theirs to share. */
export async function shareBook(ctx: PersonCtx, id: string): Promise<void> {
  const to = await share(ctx, id);
  if (to) tell(ctx, 'book_shared', to, id);
}

/** Keep a book of the viewer's to themselves again. Whoever added something to it goes on with that in a book of their own. */
export async function stopSharingBook(ctx: PersonCtx, id: string): Promise<Kept[]> {
  const { to, kept } = await stopSharing(ctx, id);
  if (to) tell(ctx, 'book_unshared', to, id);
  return kept;
}

/**
 * The same for several books. When one of them isn't the viewer's, nothing happens to any. Otherwise they go one by
 * one, so a book whose files can't be moved just now doesn't hold up the others: the answer says which those are.
 */
export async function shareBooks(
  ctx: PersonCtx,
  bookIds: string[],
  on: boolean,
  /** For each of them */
  check?: (id: string) => Check,
): Promise<{ failed: string[] }> {
  const ids = [...new Set(bookIds)];
  for (const id of ids) await changeBook(ctx, id);
  const failed: string[] = [];
  let to: Audience = { people: [] };
  let changed = 0;
  let error: unknown;
  for (const id of ids)
    try {
      const heard = on
        ? await share(ctx, id, check?.(id))
        : (await stopSharing(ctx, id, check?.(id))).to;
      if (!heard) continue;
      to = either(to, heard);
      changed++;
    } catch (e) {
      error = e;
      failed.push(id);
      log.warn('could not change who sees a book', { bookId: id, shared: on, error: String(e) });
    }
  if (changed)
    tell(ctx, on ? 'book_shared' : 'book_unshared', to, ids.length === 1 ? ids[0] : undefined);
  if (failed.length === ids.length) throw error;
  return { failed };
}

/**
 * Change who sees an edition, once nothing else can move it to another book or do the same. `may` checks that the
 * viewer can, and `set` does it. Whoever saw it before hears of it, and whoever does now.
 */
async function changeWhoSees(
  ctx: PersonCtx,
  id: string,
  may: (now: PersonCtx, bookId: string) => Promise<unknown>,
  set: (tx: postgres.Sql) => Promise<unknown>,
): Promise<void> {
  const { bookId, to } = (await ctx.sql.begin(async (q) => {
    const tx = q as unknown as postgres.Sql;
    const now = { ...ctx, sql: tx };
    const book = await holdBookOf(tx, async () => (await seeEdition(now, id)).book_id);
    await tx`select 1 from editions where id = ${id}::uuid for update`;
    // (Again, now that nobody else can change it.)
    await seeEdition(now, id);
    await may(now, book.id);
    const before = await audienceOfEdition(now, id);
    await set(tx);
    return { bookId: book.id, to: either(before, await audienceOfEdition(now, id)) };
  })) as { bookId: string; to: Audience };
  await writeBookJson(ctx, bookId).catch(() => {});
  tell(ctx, 'edition_changed', to, bookId);
}

/** What came with a book goes with it, but for a hidden file that its owner was left with (leaving.ts). */
async function checkAdded(ctx: PersonCtx, id: string, showing = false): Promise<void> {
  const [e] =
    await ctx.sql`select 1 from editions where id = ${id}::uuid and (added_by is not null or (${showing} and hidden_at is not null))`;
  if (!e) throw badRequest('This came with the book, so it’s shared when the book is.');
}

/** Let everyone who sees the book see a file the viewer added to it, or take that back. It doesn't undo hiding. */
export const shareEdition = (
  ctx: PersonCtx,
  id: string,
  on: boolean,
  check?: Check,
): Promise<void> =>
  changeWhoSees(
    ctx,
    id,
    async (now) => {
      await checkAdded(now, id);
      await changeEdition(now, id);
      await check?.(now);
    },
    (tx) => tx`
      update editions set shared_at = ${on ? tx`coalesce(shared_at, now())` : null} where id = ${id}::uuid`,
  );

/** Keep a file that someone shared on the viewer's book from everyone but them and whoever added it, or undo that. */
export const hideEdition = (
  ctx: PersonCtx,
  id: string,
  on: boolean,
  check?: Check,
): Promise<void> =>
  changeWhoSees(
    ctx,
    id,
    async (now, bookId) => {
      await checkAdded(now, id, !on);
      await changeBook(now, bookId);
      await check?.(now);
    },
    (tx) => tx`
      update editions set hidden_at = ${on ? tx`coalesce(hidden_at, now())` : null} where id = ${id}::uuid`,
  );
