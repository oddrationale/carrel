import type { TrashItem, TrashResponse } from '@carrel/shared';
import type { Ctx, PersonCtx, SystemCtx } from './context.js';
import { audienceOfBook, changeBook, ownBook } from './access.js';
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
export async function trashBook(ctx: PersonCtx, id: string): Promise<void> {
  const { sql } = ctx;
  if (await inTrash(ctx, id)) return;
  await changeBook(ctx, id);
  const [job] = await sql<{ id: string }[]>`
    select id from jobs where book_id = ${id}::uuid and status in ('queued', 'running') limit 1`;
  if (job) throw conflict('This book has a job in progress. Stop it first.', 'job_in_progress');
  const audience = await audienceOfBook(ctx, id);
  await sql`update books set deleted_at = now() where id = ${id}::uuid`;
  void publish(sql, { type: 'library', data: { reason: 'book_trashed', bookId: id } }, audience);
}

/** Whether a book is in the viewer's trash. */
async function inTrash(ctx: Ctx, id: string): Promise<boolean> {
  const [b] = await ctx.sql`
    select 1 from books b where b.id = ${id}::uuid and b.deleted_at is not null and ${ownBook(ctx, 'b')}`;
  return !!b;
}

export async function restoreBook(ctx: PersonCtx, id: string): Promise<void> {
  const { sql } = ctx;
  if (!(await inTrash(ctx, id))) throw notFound('That book isn’t in the trash.');
  await sql`update books set deleted_at = null, updated_at = now() where id = ${id}::uuid`;
  void publish(
    sql,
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

/** Delete one book in the trash for good. */
export async function deleteFromTrash(ctx: PersonCtx, id: string): Promise<void> {
  if (!(await inTrash(ctx, id))) throw notFound('That book isn’t in the trash.');
  await deleteBook(ctx, id, await audienceOfBook(ctx, id));
}

/** Delete every book in the viewer's trash for good, or only those trashed before `before`. Returns how many. */
export async function emptyTrash(ctx: Ctx, before?: Date): Promise<number> {
  const rows = await ctx.sql<{ id: string }[]>`
    select b.id from books b where b.deleted_at is not null and ${ownBook(ctx, 'b')}
      ${before ? ctx.sql`and b.deleted_at < ${before}` : ctx.sql``}
    order by b.deleted_at`;
  let n = 0;
  for (const r of rows) {
    try {
      await deleteBook(ctx, r.id, await audienceOfBook(ctx, r.id));
      n++;
    } catch (e) {
      log.warn('could not delete a book from the trash', { bookId: r.id, error: String(e) });
    }
  }
  return n;
}

/** Worker: delete books that have been in the trash for longer than TRASH_DAYS. */
export async function emptyOldTrash(ctx: SystemCtx, now = new Date()): Promise<number> {
  if (ctx.config.trashDays <= 0) return 0;
  const n = await emptyTrash(ctx, new Date(now.getTime() - ctx.config.trashDays * DAY_MS));
  if (n) log.info('emptied old books from the trash', { count: n, days: ctx.config.trashDays });
  return n;
}
