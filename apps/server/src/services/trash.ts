import type {
  BookSummary,
  DeleteTrashedBookEffects,
  RestoreBookEffects,
  TrashBookEffects,
  TrashItem,
  TrashResponse,
} from '@carrel/shared';
import type postgres from 'postgres';
import type { Ctx, PersonCtx, SystemCtx } from './context.js';
import { audienceOfBook, changeBook, ownBook } from './access.js';
import { forbidden, notFound } from '../lib/http.js';
import { publish } from '../lib/events.js';
import { log } from '../lib/log.js';
import {
  stateOfBooks,
  summariesByIds,
  summaryFromRow,
  summaryQuery,
  whatIsHidden,
} from './books.js';
import { deleteBook } from './catalog.js';
import { assertNoActiveJob } from './editions.js';
import { begins, holdAsker, mustBeAgreed, namedBook, noteDone, type How } from './effects.js';
import { lockBooks } from './library.js';
import { isHere } from './people.js';

const DAY_MS = 86_400_000;

/**
 * Move a book to the trash. It disappears from the library, search, shelves and study, but its files,
 * places, cards and shelves stay until the trash is emptied, so restoring brings everything back. The same goes for
 * what others have on a shared book, which they don't see meanwhile. An agent's person has to agree to it first.
 * False when it was there already, so that nobody takes it for their own doing.
 */
export async function trashBook(ctx: PersonCtx, id: string, how: How = {}): Promise<boolean> {
  // (Again, there is nothing to agree to any more.)
  if (!how.preview && (await inTrash(ctx, id))) return false;
  await seen(ctx, id);
  const audience = await alone(ctx, id, how, async (now) => {
    const b = await seen(now, id);
    if (b.already && !how.preview) return null;
    const effects: TrashBookEffects = {
      operation: 'trashBook',
      book: namedBook(b),
      seenBy: b.shared ? 'everyone' : 'you',
      already: b.already,
      undo: b.already
        ? { how: 'restore', ...(b.deleteAfter ? { deleteAfter: b.deleteAfter } : {}) }
        : { how: 'restore', days: ctx.config.trashDays },
    };
    mustBeAgreed(now, how, {
      effects,
      ask: !b.already,
      input: { id },
      state: await stateOf(now, id),
    });
    // (After the question: the job may be over when they say yes, and one busy book doesn't hold up others.)
    await assertNoActiveJob(now, id);
    const to = await audienceOfBook(now, id);
    await now.sql`update books set deleted_at = now() where id = ${id}::uuid`;
    await noteDone(now, { tool: 'move_to_trash', effects, bookId: id }, how);
    return to;
  });
  if (!audience) return false;
  void publish(
    ctx.sql,
    { type: 'library', data: { reason: 'book_trashed', bookId: id } },
    audience,
  );
  return true;
}

/** The viewer's own book, in the library or already in their trash. */
async function seen(
  ctx: PersonCtx,
  id: string,
): Promise<BookSummary & { already: boolean; deleteAfter?: string | undefined }> {
  const [trashed] = await trashedByIds(ctx, [id]);
  if (trashed) return { ...trashed, already: true };
  await changeBook(ctx, id);
  const [b] = await summariesByIds(ctx, [id]);
  if (!b) throw notFound('Book not found.');
  return { ...b, already: false };
}

const stateOf = async (now: PersonCtx, id: string) => [...(await stateOfBooks(now, [id]))];

/** Do something with a book in a transaction, once nothing else can change it, nor whoever asks. */
const alone = <T>(
  ctx: PersonCtx,
  id: string,
  how: How,
  work: (now: PersonCtx) => Promise<T>,
): Promise<T> =>
  ctx.sql.begin(async (q) => {
    const now = { ...ctx, sql: q as unknown as postgres.Sql };
    await begins(now, how);
    await lockBooks(now.sql, id);
    await holdAsker(now);
    return work(now);
  }) as Promise<T>;

/** Whether a book is in the viewer's trash. */
async function inTrash(ctx: Ctx, id: string): Promise<boolean> {
  const [b] = await ctx.sql`
    select 1 from books b where b.id = ${id}::uuid and b.deleted_at is not null and ${ownBook(ctx, 'b')}`;
  return !!b;
}

/** Put a book back as it was. When it's shared, others see it again: an agent's person has to agree to that first. */
export async function restoreBook(ctx: PersonCtx, id: string, how: How = {}): Promise<void> {
  const inIt = async (now: PersonCtx) => {
    const [b] = await trashedByIds(now, [id]);
    if (!b) throw notFound('This book is not in the trash.');
    return b;
  };
  await inIt(ctx);
  await alone(ctx, id, how, async (now) => {
    const b = await inIt(now);
    // (No file in it is renamed until this is over.)
    await now.sql`select 1 from editions where book_id = ${id}::uuid order by id for update`;
    const inside = (await whatIsHidden(now, [id])).get(id) ?? [];
    const effects: RestoreBookEffects = {
      operation: 'restoreBook',
      book: namedBook(b),
      seenBy: b.shared ? 'everyone' : 'you',
      hidden: inside.filter((e) => e.hidden).map(({ id, title }) => ({ id, title })),
      undo: { how: 'trash' },
    };
    mustBeAgreed(now, how, {
      effects,
      ask: !!b.shared,
      input: { id },
      state: await stateOf(now, id),
    });
    await now.sql`update books set deleted_at = null, updated_at = now() where id = ${id}::uuid`;
    await noteDone(now, { tool: 'restore_from_trash', effects, bookId: id }, how);
  });
  void publish(
    ctx.sql,
    { type: 'library', data: { reason: 'book_restored', bookId: id } },
    audienceOfBook(ctx, id),
  );
}

export async function listTrash(ctx: PersonCtx): Promise<TrashResponse> {
  const rows = await summaryQuery(ctx, null, ctx.sql`b.deleted_at desc`, 1000, 0, true);
  return { items: rows.map((r) => trashItem(ctx, r)), days: ctx.config.trashDays };
}

function trashItem({ config }: Ctx, r: Parameters<typeof summaryFromRow>[0]): TrashItem {
  const at = r.deleted_at ?? new Date();
  const item: TrashItem = { ...summaryFromRow(r), trashedAt: at.toISOString() };
  if (config.trashDays > 0)
    item.deleteAfter = new Date(at.getTime() + config.trashDays * DAY_MS).toISOString();
  return item;
}

/** Those of these books that are in the viewer's trash. */
export async function trashedByIds(ctx: PersonCtx, ids: string[]): Promise<TrashItem[]> {
  if (!ids.length) return [];
  const { sql } = ctx;
  const which = sql`b.id = any(${ids}::uuid[])`;
  return (await summaryQuery(ctx, which, sql`b.sort_title`, ids.length, 0, true)).map((r) =>
    trashItem(ctx, r),
  );
}

/** Delete one book in the trash for good. An agent's person has to agree to it first. */
export async function deleteFromTrash(ctx: PersonCtx, id: string, how: How = {}): Promise<void> {
  if (!(await inTrash(ctx, id))) throw notFound('This book is not in the trash.');
  let effects!: DeleteTrashedBookEffects;
  await deleteBook(ctx, id, {
    ownerId: ctx.viewer.userId,
    first: (sql) => begins({ ...ctx, sql }, how),
    check: async (sql) => {
      const now = { ...ctx, sql };
      await holdAsker(now);
      const [b] = await trashedByIds(now, [id]);
      if (!b) throw notFound('This book is not in the trash.');
      effects = {
        operation: 'deleteTrashedBook',
        book: namedBook(b),
        seenBy: b.shared ? 'everyone' : 'you',
        undo: { how: 'none' },
      };
      mustBeAgreed(now, how, { effects, ask: true, input: { id }, state: await stateOf(now, id) });
    },
    last: (sql) => noteDone({ ...ctx, sql }, { tool: 'delete_for_good', effects }, how),
  });
}

/** Delete every book in the viewer's trash for good, or only those trashed before `before`. Returns how many. */
export async function emptyTrash(ctx: Ctx, before?: Date): Promise<number> {
  // An agent names each book, and its person agrees to those.
  if (ctx.viewer.kind === 'person' && ctx.viewer.by.kind !== 'app') throw forbidden();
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
