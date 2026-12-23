import { mkdir, rename, rm, stat, copyFile } from 'node:fs/promises';
import path from 'node:path';
import type { BookDetail, NeedsLook, PatchBookRequest, Shelf } from '@carrel/shared';
import type { Ctx } from './context.js';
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
import { absInLibrary, moveBookFolder, removeBookFolder, writeBookJson } from './library.js';
import { publish } from '../lib/events.js';
import { ensureDeck } from './study.js';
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

export async function patchBook(ctx: Ctx, id: string, req: PatchBookRequest): Promise<BookDetail> {
  const { sql } = ctx;
  const [b] = await sql<
    { id: string; title: string }[]
  >`select id, title from books where id = ${id}::uuid and deleted_at is null`;
  if (!b) throw notFound('Book not found.');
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
    if (req.spoilerProtection !== undefined)
      await tx`update books set spoiler_protection = ${req.spoilerProtection} where id = ${id}::uuid`;
    await tx`update books set updated_at = now() where id = ${id}::uuid`;
  });
  if (req.title !== undefined || req.authors !== undefined) await moveBookFolder(ctx, id);
  await writeBookJson(ctx, id).catch(() => {});
  void publish(sql, { type: 'library', data: { reason: 'book_updated', bookId: id } });
  return bookDetail(ctx, id);
}

/** Delete a book for good: its database rows and its folder in the library. (The API trashes first.) */
export async function deleteBook(ctx: Ctx, id: string): Promise<void> {
  const { sql } = ctx;
  const [b] = await sql<{ folder: string }[]>`select folder from books where id = ${id}::uuid`;
  if (!b) throw notFound('Book not found.');
  await sql.begin(async (tx) => {
    // Keep the source-file records so the next scan doesn't import the book again.
    await tx`update source_files set status = 'removed', edition_id = null
      where edition_id in (select id from editions where book_id = ${id}::uuid)`;
    await tx`delete from books where id = ${id}::uuid`;
    await tx`delete from authors a where not exists (select 1 from book_authors ba where ba.author_id = a.id)`;
  });
  await removeBookFolder(ctx, b.folder).catch(() => {});
  void publish(sql, { type: 'library', data: { reason: 'book_deleted', bookId: id } });
}

export async function listAuthors(ctx: Ctx) {
  return ctx.sql<{ id: string; name: string; bookCount: number }[]>`
    select a.id, a.name, count(ba.book_id)::int as "bookCount"
    from authors a join book_authors ba on ba.author_id = a.id
      join books b on b.id = ba.book_id and b.deleted_at is null
    group by a.id order by a.sort_name`;
}

export async function coverFile(
  ctx: Ctx,
  bookId: string,
  size: 'sm' | 'lg',
): Promise<string | null> {
  const [b] = await ctx.sql<
    { folder: string; cover_path: string | null; cover_sm_path: string | null }[]
  >`
    select folder, cover_path, cover_sm_path from books where id = ${bookId}::uuid`;
  if (!b) return null;
  const rel = size === 'sm' ? (b.cover_sm_path ?? b.cover_path) : b.cover_path;
  if (!rel) return null;
  return absInLibrary(ctx.config.libraryDir, path.join(b.folder, rel));
}

// ---------------------------------------------------------------------------
// Shelves
// ---------------------------------------------------------------------------

export async function listShelves(ctx: Ctx): Promise<Shelf[]> {
  return ctx.sql<Shelf[]>`
    select s.id, s.name, (select count(*)::int from shelf_books sb join books b on b.id = sb.book_id
      where sb.shelf_id = s.id and b.deleted_at is null) as "bookCount"
    from shelves s order by lower(s.name)`;
}

export async function createShelf(ctx: Ctx, name: string): Promise<Shelf> {
  const [row] = await ctx.sql<
    { id: string; name: string }[]
  >`insert into shelves (name) values (${name.trim()}) returning id, name`;
  return { id: row!.id, name: row!.name, bookCount: 0 };
}

export async function deleteShelf(ctx: Ctx, id: string): Promise<void> {
  const res = await ctx.sql`delete from shelves where id = ${id}::uuid`;
  if (res.count === 0) throw notFound('Shelf not found.');
}

export async function addToShelf(ctx: Ctx, shelfId: string, bookId: string): Promise<void> {
  const [s] = await ctx.sql`select 1 from shelves where id = ${shelfId}::uuid`;
  if (!s) throw notFound('Shelf not found.');
  const [b] = await ctx.sql`select 1 from books where id = ${bookId}::uuid and deleted_at is null`;
  if (!b) throw notFound('Book not found.');
  await ctx.sql`insert into shelf_books (shelf_id, book_id) values (${shelfId}::uuid, ${bookId}::uuid) on conflict do nothing`;
}

export async function removeFromShelf(ctx: Ctx, shelfId: string, bookId: string): Promise<void> {
  await ctx.sql`delete from shelf_books where shelf_id = ${shelfId}::uuid and book_id = ${bookId}::uuid`;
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

export async function listNeedsLook(ctx: Ctx): Promise<NeedsLook[]> {
  const rows = await ctx.sql<
    NeedsRow[]
  >`select * from needs_look n where n.status = 'open' and ${notAboutTrashed(ctx.sql)} order by n.created_at desc`;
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

async function moveFile(from: string, to: string) {
  await mkdir(path.dirname(to), { recursive: true });
  try {
    await rename(from, to);
  } catch {
    await copyFile(from, to);
    await rm(from, { force: true });
  }
}

/** Move every edition of `fromBookId` into `intoBookId`, then delete the emptied book. */
export async function mergeBooks(ctx: Ctx, fromBookId: string, intoBookId: string): Promise<void> {
  const { sql, config } = ctx;
  if (fromBookId === intoBookId) return;
  const [from] = await sql<
    {
      folder: string;
      cover_path: string | null;
      cover_sm_path: string | null;
      cover_aspect: number | null;
    }[]
  >`
    select folder, cover_path, cover_sm_path, cover_aspect from books where id = ${fromBookId}::uuid`;
  const [into] = await sql<
    { folder: string; cover_path: string | null }[]
  >`select folder, cover_path from books where id = ${intoBookId}::uuid`;
  if (!from || !into) throw notFound('Book not found.');
  // Files in the bucket keep their key; only the ones on disk move.
  const files = await sql<{ id: string; rel_path: string; edition_id: string }[]>`
    select f.id, f.rel_path, f.edition_id from files f join editions e on e.id = f.edition_id
    where e.book_id = ${fromBookId}::uuid and f.object_key is null`;
  for (const f of files) {
    const src = absInLibrary(config.libraryDir, path.join(from.folder, f.rel_path));
    let rel = f.rel_path;
    let dst = absInLibrary(config.libraryDir, path.join(into.folder, rel));
    if (
      await stat(dst).then(
        () => true,
        () => false,
      )
    ) {
      rel = path.join(f.edition_id.slice(0, 8), f.rel_path);
      dst = absInLibrary(config.libraryDir, path.join(into.folder, rel));
    }
    await moveFile(src, dst).catch(() => {});
    await sql`update files set rel_path = ${rel} where id = ${f.id}::uuid`;
  }
  // Bring the cover along when the target has none.
  if (!into.cover_path && from.cover_path) {
    for (const rel of [from.cover_path, from.cover_sm_path].filter((x): x is string => !!x)) {
      await moveFile(
        absInLibrary(config.libraryDir, path.join(from.folder, rel)),
        absInLibrary(config.libraryDir, path.join(into.folder, rel)),
      ).catch(() => {});
    }
    await sql`update books set cover_path = ${from.cover_path}, cover_sm_path = ${from.cover_sm_path},
        cover_aspect = ${from.cover_aspect}, cover_from = 'merged', updated_at = now()
      where id = ${intoBookId}::uuid`;
  }
  const intoDeck = await ensureDeck(ctx, intoBookId);
  await sql.begin(async (tx) => {
    await tx`update editions set book_id = ${intoBookId}::uuid where book_id = ${fromBookId}::uuid`;
    await tx`update cards set book_id = ${intoBookId}::uuid, deck_id = ${intoDeck}::uuid where book_id = ${fromBookId}::uuid`;
    await tx`insert into shelf_books (shelf_id, book_id) select shelf_id, ${intoBookId}::uuid from shelf_books
      where book_id = ${fromBookId}::uuid on conflict do nothing`;
    await tx`update needs_look set status = 'resolved', resolved_at = now()
      where status = 'open' and (book_id = ${fromBookId}::uuid or candidate_book_id = ${fromBookId}::uuid)`;
    await tx`delete from books where id = ${fromBookId}::uuid`;
    await tx`update books set updated_at = now() where id = ${intoBookId}::uuid`;
  });
  await removeBookFolder(ctx, from.folder).catch(() => {});
  await writeBookJson(ctx, intoBookId).catch(() => {});
}

export async function deleteEdition(ctx: Ctx, editionId: string): Promise<void> {
  const { sql, config } = ctx;
  const [e] = await sql<{ book_id: string; folder: string }[]>`
    select e.book_id, b.folder from editions e join books b on b.id = e.book_id where e.id = ${editionId}::uuid`;
  if (!e) return;
  const files = await sql<
    { rel_path: string }[]
  >`select rel_path from files where edition_id = ${editionId}::uuid and object_key is null`;
  await sql`update source_files set status = 'removed', edition_id = null where edition_id = ${editionId}::uuid`;
  await sql`delete from editions where id = ${editionId}::uuid`;
  for (const f of files)
    await rm(absInLibrary(config.libraryDir, path.join(e.folder, f.rel_path)), {
      force: true,
    }).catch(() => {});
  await writeBookJson(ctx, e.book_id).catch(() => {});
}

export async function resolveNeedsLook(
  ctx: Ctx,
  id: string,
  action: 'merge' | 'dismiss' | 'keep_separate',
): Promise<void> {
  const { sql } = ctx;
  const [n] = await sql<NeedsRow[]>`select * from needs_look where id = ${id}::uuid`;
  if (!n) throw notFound('Item not found.');
  if (n.kind === 'unreadable' || n.kind === 'missing_details') {
    if (action === 'merge') throw badRequest('This item cannot be merged.');
  }
  if (action === 'merge') {
    if (n.kind === 'uncertain_match') {
      if (!n.book_id || !n.candidate_book_id) throw badRequest('Nothing to merge.');
      await mergeBooks(ctx, n.book_id, n.candidate_book_id);
    } else if (n.kind === 'duplicate') {
      if (n.edition_id) await deleteEdition(ctx, n.edition_id);
    }
    await sql`update needs_look set status = 'resolved', resolved_at = now() where id = ${id}::uuid`;
  } else {
    await sql`update needs_look set status = ${action === 'dismiss' ? 'dismissed' : 'resolved'}, resolved_at = now()
      where id = ${id}::uuid`;
  }
  void publish(sql, { type: 'library', data: { reason: 'needs_look' } });
}
