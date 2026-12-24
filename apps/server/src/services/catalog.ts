import path from 'node:path';
import type { BookDetail, NeedsLook, PatchBookRequest, Shelf } from '@carrel/shared';
import type { AppCtx, Ctx, PersonCtx } from './context.js';
import {
  audienceOfBook,
  canSeeBook,
  changeBook,
  inLibrary,
  onlyMe,
  ownNeedsLook,
  ownShelf,
  seeBook,
  seeShelf,
} from './access.js';
import { badRequest, notFound } from '../lib/http.js';
import {
  authorSortName,
  authorSurname,
  displayAuthorName,
  normalizeAuthorName,
  normalizeTitle,
  sortTitle,
} from '../lib/normalize.js';
import { bookDetail, notAboutTrashed } from './books.js';
import { dropEdition } from './editions.js';
import { movingFiles } from './file-moves.js';
import { keepOwn } from './keep-own.js';
import {
  absInLibrary,
  clearRemovedFolder,
  lockBooks,
  moveBookFolder,
  writeBookJson,
} from './library.js';
import { publish } from '../lib/events.js';
import { log } from '../lib/log.js';
import { mergeBooks } from './move-editions.js';
import type postgres from 'postgres';

type Sql = postgres.Sql | postgres.TransactionSql;

/** Find or create an author by display name; returns id. */
export async function upsertAuthor(sql: Sql, rawName: string): Promise<string> {
  const name = displayAuthorName(rawName);
  const norm = normalizeAuthorName(name) || name.toLowerCase();
  const q = sql as postgres.Sql;
  const [row] = await q<{ id: string }[]>`
    insert into authors (name, sort_name, norm_name) values (${name}, ${authorSortName(name)}, ${norm})
    on conflict (norm_name) do update set norm_name = excluded.norm_name returning id`;
  return row!.id;
}

export async function setBookAuthors(sql: Sql, bookId: string, names: string[]): Promise<void> {
  const q = sql as postgres.Sql;
  await q`delete from book_authors where book_id = ${bookId}::uuid`;
  let pos = 0;
  const seen = new Set<string>();
  for (const n of names) {
    if (!n.trim()) continue;
    const id = await upsertAuthor(sql, n);
    if (seen.has(id)) continue;
    seen.add(id);
    await q`insert into book_authors (book_id, author_id, position) values (${bookId}::uuid, ${id}::uuid, ${pos++})`;
  }
  await q`delete from authors a where not exists (select 1 from book_authors ba where ba.author_id = a.id)`;
}

export async function patchBook(
  ctx: PersonCtx,
  id: string,
  req: PatchBookRequest,
): Promise<BookDetail> {
  await updateBook(ctx, id, req);
  return bookDetail(ctx, id);
}

export async function updateBook(ctx: Ctx, id: string, req: PatchBookRequest): Promise<void> {
  const { sql } = ctx;
  await changeBook(ctx, id);
  await sql.begin(async (tx) => {
    if (req.title !== undefined) {
      await tx`update books set title = ${req.title}, sort_title = ${sortTitle(req.title)}, norm_title = ${normalizeTitle(req.title)}
        where id = ${id}::uuid`;
    }
    if (req.authors !== undefined) {
      await setBookAuthors(tx, id, req.authors);
      await tx`update books set norm_author = ${authorSurname(req.authors[0] ?? '')} where id = ${id}::uuid`;
    }
    if (req.year !== undefined)
      await tx`update books set year = ${req.year} where id = ${id}::uuid`;
    if (req.description !== undefined)
      await tx`update books set description = ${req.description} where id = ${id}::uuid`;
    await tx`update books set updated_at = now() where id = ${id}::uuid`;
  });
  if (req.title !== undefined || req.authors !== undefined) await moveBookFolder(ctx, id);
  await writeBookJson(ctx, id).catch(() => {});
  void publish(
    sql,
    { type: 'library', data: { reason: 'book_updated', bookId: id } },
    audienceOfBook(ctx, id),
  );
}

/**
 * Delete a book in the trash for good: its database rows and its folder in the library. What others added to it goes
 * on in books of their own. The caller has checked whose it is.
 */
export async function deleteBook(
  app: AppCtx,
  id: string,
  expected?: { ownerId: string; before?: Date },
): Promise<void> {
  const { sql } = app;
  const [book, kept] = await movingFiles(app, async (tx, moves) => {
    const book = (await lockBooks(tx, id)).get(id);
    // (It may have been restored just now.)
    if (!book?.deleted_at) throw notFound('That book isn’t in the trash.');
    if (expected) {
      if (
        expected.ownerId !== book.owner_id ||
        (expected.before && book.deleted_at >= expected.before)
      )
        throw notFound('That book isn’t in the trash.');
      if (expected.before) {
        const [here] =
          await tx`select 1 from users where id = ${book.owner_id}::uuid and removed_at is null for share`;
        if (!here) throw notFound('That book isn’t in the trash.');
      }
    }
    const kept = await keepOwn(tx, moves, book);
    // Keep the source-file records so the next scan doesn't import the book again.
    await tx`update source_files set status = 'removed', edition_id = null, removed_for = ${book.owner_id}::uuid
      where edition_id in (select id from editions where book_id = ${id}::uuid)`;
    await tx`insert into removed_folders (folder) values (${book.folder}) on conflict do nothing`;
    await tx`delete from books where id = ${id}::uuid`;
    await tx`delete from authors a where not exists (select 1 from book_authors ba where ba.author_id = a.id)`;
    return [book, kept] as const;
  });
  // (What can't be cleared now is tried again each day: leaving.ts.)
  await clearRemovedFolder(app, book.folder).catch((e) =>
    log.warn('could not clear the folder of a deleted book', { bookId: id, error: String(e) }),
  );
  for (const k of kept) await writeBookJson(app, k.bookId).catch(() => {});
  void publish(
    sql,
    { type: 'library', data: { reason: 'book_deleted', bookId: id } },
    { people: [book.owner_id, ...kept.map((k) => k.person)] },
  );
}

/** The authors of the books the viewer sees. */
export async function listAuthors(ctx: PersonCtx) {
  return ctx.sql<{ id: string; name: string; bookCount: number }[]>`
    select a.id, a.name, count(ba.book_id)::int as "bookCount"
    from authors a join book_authors ba on ba.author_id = a.id
      join books b on b.id = ba.book_id and ${inLibrary(ctx, 'b')}
    group by a.id order by a.sort_name`;
}

/** A book's cover, also in the trash (which shows covers). */
export async function coverFile(
  ctx: PersonCtx,
  bookId: string,
  size: 'sm' | 'lg',
): Promise<string | null> {
  const [b] = await ctx.sql<
    { folder: string; cover_path: string | null; cover_sm_path: string | null }[]
  >`
    select b.folder, b.cover_path, b.cover_sm_path from books b
    where b.id = ${bookId}::uuid and ${canSeeBook(ctx, 'b')}`;
  if (!b) return null;
  const rel = size === 'sm' ? (b.cover_sm_path ?? b.cover_path) : b.cover_path;
  if (!rel) return null;
  return absInLibrary(ctx.config.libraryDir, path.join(b.folder, rel));
}

// ---------------------------------------------------------------------------
// Shelves
// ---------------------------------------------------------------------------

export async function listShelves(ctx: PersonCtx): Promise<Shelf[]> {
  return ctx.sql<Shelf[]>`
    select s.id, s.name, (select count(*)::int from shelf_books sb join books b on b.id = sb.book_id
      where sb.shelf_id = s.id and ${inLibrary(ctx, 'b')}) as "bookCount"
    from shelves s where ${ownShelf(ctx, 's')} order by lower(s.name)`;
}

export async function createShelf(ctx: PersonCtx, name: string): Promise<Shelf> {
  const [row] = await ctx.sql<
    { id: string; name: string }[]
  >`insert into shelves (user_id, name) values (${ctx.viewer.userId}::uuid, ${name.trim()}) returning id, name`;
  return { id: row!.id, name: row!.name, bookCount: 0 };
}

export async function renameShelf(ctx: PersonCtx, id: string, name: string): Promise<Shelf> {
  await seeShelf(ctx, id);
  await ctx.sql`update shelves set name = ${name.trim()} where id = ${id}::uuid`;
  return (await listShelves(ctx)).find((s) => s.id === id)!;
}

export interface DeletedShelf {
  name: string;
  /** What the viewer sees of it, their own books in the trash too */
  books: { id: string; title: string; authors: string | null; trashed: boolean }[];
}

/**
 * Delete a shelf. Its books stay. `keep` is told what was on it before it's gone, in the same transaction: when it
 * can't write that down, nothing is deleted.
 */
export async function deleteShelf(
  ctx: PersonCtx,
  id: string,
  keep?: (now: PersonCtx, was: DeletedShelf) => Promise<void>,
): Promise<DeletedShelf> {
  return ctx.sql.begin(async (q) => {
    const tx = q as unknown as postgres.Sql;
    const now = { ...ctx, sql: tx };
    await seeShelf(now, id);
    // (Nobody can put a book on it until this is over.)
    const [shelf] = await tx<{ name: string }[]>`
      select name from shelves where id = ${id}::uuid for update`;
    if (!shelf) throw notFound('Shelf not found.');
    const books = await tx<DeletedShelf['books']>`
      select b.id, b.title, b.deleted_at is not null as trashed,
        (select string_agg(a.name, ', ' order by ba.position) from book_authors ba
          join authors a on a.id = ba.author_id where ba.book_id = b.id) as authors
      from shelf_books sb join books b on b.id = sb.book_id
      where sb.shelf_id = ${id}::uuid and ${canSeeBook(now, 'b')} order by b.sort_title, b.id`;
    const was = { name: shelf.name, books: [...books] };
    await keep?.(now, was);
    await tx`delete from shelves where id = ${id}::uuid`;
    return was;
  }) as Promise<DeletedShelf>;
}

export async function addToShelf(ctx: PersonCtx, shelfId: string, bookId: string): Promise<void> {
  await seeShelf(ctx, shelfId);
  await seeBook(ctx, bookId);
  await ctx.sql`insert into shelf_books (shelf_id, book_id) values (${shelfId}::uuid, ${bookId}::uuid) on conflict do nothing`;
}

export async function removeFromShelf(
  ctx: PersonCtx,
  shelfId: string,
  bookId: string,
): Promise<void> {
  await ctx.sql`delete from shelf_books sb using shelves s
    where s.id = sb.shelf_id and ${ownShelf(ctx, 's')} and s.id = ${shelfId}::uuid and sb.book_id = ${bookId}::uuid`;
}

// ---------------------------------------------------------------------------
// Needs a look
// ---------------------------------------------------------------------------

interface NeedsRow {
  id: string;
  book_id: string | null;
  candidate_book_id: string | null;
  edition_id: string | null;
  kind: NeedsLook['kind'];
  title: string;
  reason: string;
  caption: string | null;
  source_label: string;
  action: NeedsLook['action'] | null;
  created_at: Date;
}

export async function listNeedsLook(ctx: PersonCtx): Promise<NeedsLook[]> {
  const rows = await ctx.sql<
    NeedsRow[]
  >`select * from needs_look n where n.status = 'open' and ${ownNeedsLook(ctx, 'n')}
    and ${notAboutTrashed(ctx.sql)} order by n.created_at desc`;
  return rows.map((r) => {
    const n: NeedsLook = {
      id: r.id,
      title: r.title,
      reason: r.reason,
      kind: r.kind,
      sourceLabel: r.source_label,
      createdAt: r.created_at.toISOString(),
    };
    if (r.book_id) n.bookId = r.book_id;
    if (r.candidate_book_id) n.candidateBookId = r.candidate_book_id;
    if (r.action) n.action = r.action;
    if (r.caption) n.caption = r.caption;
    return n;
  });
}

export async function resolveNeedsLook(
  ctx: PersonCtx,
  id: string,
  action: 'merge' | 'dismiss' | 'keep_separate',
): Promise<void> {
  const { sql } = ctx;
  const [n] = await sql<NeedsRow[]>`
    select * from needs_look n where n.id = ${id}::uuid and ${ownNeedsLook(ctx, 'n')}`;
  if (!n) throw notFound('Item not found.');
  if (n.kind === 'unreadable' || n.kind === 'missing_details') {
    if (action === 'merge') throw badRequest('This item cannot be merged.');
  }
  if (action === 'merge') {
    if (n.kind === 'uncertain_match') {
      if (!n.book_id || !n.candidate_book_id) throw badRequest('Nothing to merge.');
      const audience = await audienceOfBook(ctx, n.book_id, n.candidate_book_id);
      await mergeBooks(ctx, n.book_id, n.candidate_book_id);
      void publish(
        sql,
        { type: 'library', data: { reason: 'books_merged', bookId: n.candidate_book_id } },
        audience,
      );
    } else if (n.kind === 'duplicate') {
      if (n.edition_id) await dropEdition(ctx, n.edition_id);
    }
    await sql`update needs_look set status = 'resolved', resolved_at = now() where id = ${id}::uuid`;
  } else {
    await sql`update needs_look set status = ${action === 'dismiss' ? 'dismissed' : 'resolved'}, resolved_at = now()
      where id = ${id}::uuid`;
  }
  void publish(sql, { type: 'library', data: { reason: 'needs_look' } }, onlyMe(ctx));
}
