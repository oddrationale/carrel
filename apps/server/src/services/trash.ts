import type { BookSummary, TrashItem, TrashResponse } from '@carrel/shared';
import type postgres from 'postgres';
import type { Check, Ctx, PersonCtx, SystemCtx } from './context.js';
import { audienceOfBook, changeBook, ownBook } from './access.js';
import { notFound } from '../lib/http.js';
import { publish } from '../lib/events.js';
import { log } from '../lib/log.js';
import { summaryFromRow, summaryQuery } from './books.js';
import { deleteBook } from './catalog.js';
import { assertNoActiveJob } from './editions.js';
import { lockBooks } from './library.js';
import { isHere } from './people.js';

const DAY_MS = 86_400_000;

/**
 * Move a book to the trash. It disappears from the library, search, shelves and study, but its files,
 * places, cards and shelves stay until the trash is emptied, so restoring brings everything back. The same goes for
 * what others have on a shared book, which they don't see meanwhile.
 */
export async function trashBook(ctx: PersonCtx, id: string, check?: Check): Promise<void> {
  if (await inTrash(ctx, id)) return;
  await changeBook(ctx, id);
  const audience = await alone(ctx, id, async (now) => {
    await changeBook(now, id);
    await assertNoActiveJob(now, id);
    await check?.(now);
    const to = await audienceOfBook(now, id);
    await now.sql`update books set deleted_at = now() where id = ${id}::uuid`;
    return to;
  });
  void publish(
    ctx.sql,
    { type: 'library', data: { reason: 'book_trashed', bookId: id } },
    audience,
  );
}

/** Do something with a book in a transaction, once nothing else can change it. */
const alone = <T>(ctx: PersonCtx, id: string, work: (now: PersonCtx) => Promise<T>): Promise<T> =>
  ctx.sql.begin(async (q) => {
    const tx = q as unknown as postgres.Sql;
    await lockBooks(tx, id);
    return work({ ...ctx, sql: tx });
  }) as Promise<T>;

/** Whether a book is in the viewer's trash. */
async function inTrash(ctx: Ctx, id: string): Promise<boolean> {
  const [b] = await ctx.sql`
    select 1 from books b where b.id = ${id}::uuid and b.deleted_at is not null and ${ownBook(ctx, 'b')}`;
  return !!b;
}

export async function restoreBook(ctx: PersonCtx, id: string, check?: Check): Promise<void> {
  const isThere = async (now: PersonCtx) => {
    if (!(await inTrash(now, id))) throw notFound('That book isn’t in the trash.');
  };
  await isThere(ctx);
  await alone(ctx, id, async (now) => {
    await isThere(now);
    await check?.(now);
    await now.sql`update books set deleted_at = null, updated_at = now() where id = ${id}::uuid`;
  });
  void publish(
    ctx.sql,
    { type: 'library', data: { reason: 'book_restored', bookId: id } },
    audienceOfBook(ctx, id),
  );
}

export async function listTrash(ctx: PersonCtx): Promise<TrashResponse> {
  const { sql, config } = ctx;
  const rows = await summaryQuery(ctx, null, sql`b.deleted_at desc`, 1000, 0, true);
  const items = rows.map((r): TrashItem => {
    const at = r.deleted_at ?? new Date();
    const item: TrashItem = { ...summaryFromRow(r), trashedAt: at.toISOString() };
    if (config.trashDays > 0)
      item.deleteAfter = new Date(at.getTime() + config.trashDays * DAY_MS).toISOString();
    return item;
  });
  return { items, days: config.trashDays };
}

/** Those of these books that are in the viewer's trash. */
export async function trashedByIds(ctx: PersonCtx, ids: string[]): Promise<BookSummary[]> {
  if (!ids.length) return [];
  const { sql } = ctx;
  const which = sql`b.id = any(${ids}::uuid[])`;
  return (await summaryQuery(ctx, which, sql`b.sort_title`, ids.length, 0, true)).map(
    summaryFromRow,
  );
}

/** Delete one book in the trash for good. */
export async function deleteFromTrash(ctx: PersonCtx, id: string, check?: Check): Promise<void> {
  if (!(await inTrash(ctx, id))) throw notFound('That book isn’t in the trash.');
  await deleteBook(ctx, id, {
    ownerId: ctx.viewer.userId,
    ...(check ? { check: (sql) => check({ ...ctx, sql }) } : {}),
  });
}

/** Delete every book in the viewer's trash for good, or only those trashed before `before`. Returns how many. */
export async function emptyTrash(ctx: Ctx, before?: Date): Promise<number> {
  const rows = await ctx.sql<{ id: string; owner_id: string }[]>`
    select b.id, b.owner_id from books b join users u on u.id = b.owner_id
    where b.deleted_at is not null and ${ownBook(ctx, 'b')} and ${isHere(ctx, 'u')}
      ${before ? ctx.sql`and b.deleted_at < ${before}` : ctx.sql``}
    order by b.deleted_at`;
  let n = 0;
  for (const r of rows) {
    try {
      await deleteBook(ctx, r.id, { ownerId: r.owner_id, ...(before ? { before } : {}) });
      n++;
    } catch (e) {
      log.warn('could not delete a book from the trash', { bookId: r.id, error: String(e) });
    }
  }
  return n;
}

/**
 * Worker: delete books that have been in the trash for longer than TRASH_DAYS. The trash of someone who was removed
 * waits, for when they are brought back.
 */
export async function emptyOldTrash(ctx: SystemCtx, now = new Date()): Promise<number> {
  if (ctx.config.trashDays <= 0) return 0;
  const n = await emptyTrash(ctx, new Date(now.getTime() - ctx.config.trashDays * DAY_MS));
  if (n) log.info('emptied old books from the trash', { count: n, days: ctx.config.trashDays });
  return n;
}
