import type { TrashItem, TrashResponse } from '@carrel/shared';
import type { Ctx } from './context.js';
import { conflict, notFound } from '../lib/http.js';
import { publish } from '../lib/events.js';
import { log } from '../lib/log.js';
import { summaryFromRow, summaryQuery } from './books.js';
import { deleteBook } from './catalog.js';

const DAY_MS = 86_400_000;

/**
 * Move a book to the trash. It disappears from the library, search, shelves and study, but its files,
 * places, cards and shelves stay until the trash is emptied, so restoring brings everything back.
 */
export async function trashBook(ctx: Ctx, id: string): Promise<void> {
  const { sql } = ctx;
  const [b] = await sql<{ deleted_at: Date | null }[]>`
    select deleted_at from books where id = ${id}::uuid`;
  if (!b) throw notFound('Book not found.');
  if (b.deleted_at) return;
  const [job] = await sql<{ id: string }[]>`
    select id from jobs where book_id = ${id}::uuid and status in ('queued', 'running', 'paused') limit 1`;
  if (job) throw conflict('This book has a job in progress. Stop it first.', 'job_in_progress');
  await sql`update books set deleted_at = now() where id = ${id}::uuid`;
  void publish(sql, { type: 'library', data: { reason: 'book_trashed', bookId: id } });
}

export async function restoreBook(ctx: Ctx, id: string): Promise<void> {
  const { sql } = ctx;
  const res = await sql`
    update books set deleted_at = null, updated_at = now() where id = ${id}::uuid and deleted_at is not null`;
  if (res.count === 0) throw notFound('That book isn’t in the trash.');
  void publish(sql, { type: 'library', data: { reason: 'book_restored', bookId: id } });
}

export async function listTrash(ctx: Ctx): Promise<TrashResponse> {
  const { sql, config } = ctx;
  const rows = await summaryQuery(sql, null, sql`b.deleted_at desc`, 1000, 0, true);
  const items = rows.map((r): TrashItem => {
    const at = r.deleted_at ?? new Date();
    const item: TrashItem = { ...summaryFromRow(r), trashedAt: at.toISOString() };
    if (config.trashDays > 0)
      item.deleteAfter = new Date(at.getTime() + config.trashDays * DAY_MS).toISOString();
    return item;
  });
  return { items, days: config.trashDays };
}

/** Delete one book in the trash for good. */
export async function deleteFromTrash(ctx: Ctx, id: string): Promise<void> {
  const [b] = await ctx.sql`select 1 from books where id = ${id}::uuid and deleted_at is not null`;
  if (!b) throw notFound('That book isn’t in the trash.');
  await deleteBook(ctx, id);
}

/** Delete every book in the trash for good, or only those trashed before `before`. Returns how many. */
export async function emptyTrash(ctx: Ctx, before?: Date): Promise<number> {
  const rows = await ctx.sql<{ id: string }[]>`
    select id from books where deleted_at is not null ${before ? ctx.sql`and deleted_at < ${before}` : ctx.sql``}
    order by deleted_at`;
  let n = 0;
  for (const r of rows) {
    try {
      await deleteBook(ctx, r.id);
      n++;
    } catch (e) {
      log.warn('could not delete a book from the trash', { bookId: r.id, error: String(e) });
    }
  }
  return n;
}

/** Worker: delete books that have been in the trash for longer than TRASH_DAYS. */
export async function emptyOldTrash(ctx: Ctx, now = new Date()): Promise<number> {
  if (ctx.config.trashDays <= 0) return 0;
  const n = await emptyTrash(ctx, new Date(now.getTime() - ctx.config.trashDays * DAY_MS));
  if (n) log.info('emptied old books from the trash', { count: n, days: ctx.config.trashDays });
  return n;
}
