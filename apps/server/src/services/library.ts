import { randomUUID } from 'node:crypto';
import { mkdir, realpath, rename, rm, rmdir, writeFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type postgres from 'postgres';
import type { AppCtx, SystemCtx } from './context.js';
import { safeSegment } from '../lib/normalize.js';
import { log } from '../lib/log.js';

/** "<Author>/<Title> [<bookId>]" relative to LIBRARY_DIR */
export function bookFolderFor(author: string | undefined, title: string, bookId: string): string {
  return path.join(
    safeSegment(author || 'Unknown Author', 60),
    `${safeSegment(title, 80)} [${bookId}]`,
  );
}

export function absInLibrary(libraryDir: string, rel: string): string {
  const abs = path.resolve(libraryDir, rel);
  const root = path.resolve(libraryDir);
  if (abs !== root && !abs.startsWith(root + path.sep))
    throw new Error('Path escapes the library folder');
  return abs;
}

const writing = new Map<string, Promise<void>>();

/**
 * Rewrite book.json (metadata, editions, links) so the library could be rebuilt from files. One write
 * at a time for each book: an earlier one that finishes later would leave old details behind.
 */
export function writeBookJson(app: AppCtx, bookId: string): Promise<void> {
  const turn: Promise<void> = (writing.get(bookId) ?? Promise.resolve())
    .catch(() => {})
    .then(() => rewriteBookJson(app, bookId))
    .finally(() => {
      if (writing.get(bookId) === turn) writing.delete(bookId);
    });
  writing.set(bookId, turn);
  return turn;
}

async function rewriteBookJson(app: AppCtx, bookId: string): Promise<void> {
  const { sql, config } = app;
  const [b] = await sql<
    {
      id: string;
      title: string;
      year: number | null;
      description: string | null;
      folder: string;
      identifiers: Record<string, string>;
      series_name: string | null;
      series_index: number | null;
      language: string | null;
      tags: string[];
      cover_path: string | null;
      created_at: Date;
    }[]
  >`select * from books where id = ${bookId}::uuid`;
  if (!b) return;
  const authors = await sql<{ name: string }[]>`
    select a.name from book_authors ba join authors a on a.id = ba.author_id where ba.book_id = ${bookId}::uuid order by ba.position`;
  const eds = await sql<
    {
      id: string;
      kind: string;
      format: string;
      title: string;
      narrators: string[];
      duration_ms: number | null;
      content_hash: string;
      provenance: unknown;
      source_edition_id: string | null;
      version: number;
      extent: string;
      added_by: string | null;
      shared_at: Date | null;
      hidden_at: Date | null;
    }[]
  >`
    select id, kind, format, title, narrators, duration_ms, content_hash, provenance, source_edition_id, version, extent,
      added_by, shared_at, hidden_at
    from editions where book_id = ${bookId}::uuid order by created_at`;
  const fileRows = await sql<
    { edition_id: string; rel_path: string; sha256: string; size_bytes: number }[]
  >`
    select f.edition_id, f.rel_path, f.sha256, f.size_bytes from files f join editions e on e.id = f.edition_id
    where e.book_id = ${bookId}::uuid and f.replaced_at is null order by f.track_index, f.name`;
  const derived = await sql<
    {
      id: string;
      kind: string;
      title: string;
      version: number;
      format: string;
      rel_path: string | null;
      made_by: string | null;
    }[]
  >`
    select i.id, i.kind, i.title, v.version, v.format, v.rel_path,
      nullif(i.owner_id, (select b.owner_id from books b where b.id = i.book_id)) as made_by
    from derived_items i
    join lateral (select * from derived_versions v where v.item_id = i.id order by version desc limit 1) v on true
    where i.book_id = ${bookId}::uuid order by i.created_at`;
  const doc = {
    carrel: 1,
    id: b.id,
    title: b.title,
    authors: authors.map((a) => a.name),
    year: b.year,
    description: b.description,
    series: b.series_name ? { name: b.series_name, index: b.series_index } : null,
    language: b.language,
    identifiers: b.identifiers,
    tags: b.tags,
    cover: b.cover_path,
    addedAt: b.created_at.toISOString(),
    editions: eds.map((e) => ({
      id: e.id,
      kind: e.kind,
      format: e.format,
      title: e.title,
      narrators: e.narrators,
      durationMs: e.duration_ms,
      contentHash: e.content_hash,
      provenance: e.provenance ?? undefined,
      sourceEditionId: e.source_edition_id ?? undefined,
      version: e.version,
      ...(e.extent !== 'full' ? { extent: e.extent } : {}),
      // One that someone else added to this book: whose it is, and who else may see it.
      ...(e.added_by
        ? { addedBy: e.added_by, shared: !!e.shared_at, ...(e.hidden_at ? { hidden: true } : {}) }
        : {}),
      files: fileRows
        .filter((f) => f.edition_id === e.id)
        .map((f) => ({ path: f.rel_path, sha256: f.sha256, sizeBytes: f.size_bytes })),
    })),
    // Summaries, notes, transcripts and read-along live in the database; files are listed by path.
    derived: derived.map((d) => ({
      id: d.id,
      kind: d.kind,
      title: d.title,
      version: d.version,
      format: d.format,
      ...(d.rel_path ? { path: d.rel_path } : {}),
      ...(d.made_by ? { madeBy: d.made_by } : {}),
    })),
  };
  const dir = absInLibrary(config.libraryDir, b.folder);
  await mkdir(dir, { recursive: true });
  // Put in place whole, so nobody reads half of it.
  const temp = path.join(dir, `.book.json.${randomUUID()}`);
  try {
    await writeFile(temp, JSON.stringify(doc, null, 2) + '\n');
    await rename(temp, path.join(dir, 'book.json'));
  } catch (e) {
    await rm(temp, { force: true });
    throw e;
  }
}

export interface LockedBook {
  id: string;
  folder: string;
  owner_id: string;
  shared_at: Date | null;
  deleted_at: Date | null;
}

/**
 * Keep these books to this transaction: nothing is added to them, and none of their files moves, until it's over.
 * Whatever changes which book a file is in, or a book's folder, starts here. A book that is gone isn't in the answer.
 *
 * **The order of locks**, so that two transactions don't wait for each other. New code follows it:
 *
 * 1. books, all of them at once in the order of their ids (`lockBooks`; `holdBookOf` when something is only added)
 * 2. people (`users`): also by adding or changing a row that names one. Then the token that asks (`holdAsker` in
 *    effects.ts)
 * 3. what Carrel wasn't sure of (`needs_look`), of all these books at once (`lockLooks`)
 * 4. shelves, in the order of their ids, `for key share`
 * 5. what is inside a book: editions, files, notes, decks, cards, jobs. Two transactions that change them in more
 *    than one book, or take them away, have the books first.
 *
 * (A shelf held `for key share` before its books, as when they're put on it, is fine as well: those two never wait for
 * each other, and who renames or deletes the shelf itself takes no book. Removing a person still takes them first and
 * then their waiting jobs; if that ever meets a move of the same books, the database refuses one of the two, whole.)
 */
export const lockBooks = async (
  tx: postgres.Sql | postgres.TransactionSql,
  ...ids: string[]
): Promise<Map<string, LockedBook>> =>
  new Map(
    // (Always in the same order, so two of them can't wait for each other.)
    (
      await (tx as postgres.Sql)<LockedBook[]>`
        select id, folder, owner_id, shared_at, deleted_at from books
        where id = any(${ids}::uuid[]) order by id for update`
    ).map((b) => [b.id, b]),
  );

/**
 * Keep everything that needs a look about these books or a file in them, or that might be one of them. It is about two
 * books, so whoever joins or deletes one of them could meet someone who does that with the other. (Also what was settled
 * before a file went to another book: it goes with the file.)
 */
export const lockLooks = (tx: postgres.Sql, bookIds: string[]) => tx`
  select 1 from needs_look where book_id = any(${bookIds}::uuid[]) or candidate_book_id = any(${bookIds}::uuid[])
    or edition_id in (select id from editions where book_id = any(${bookIds}::uuid[]))
  order by id for update`;

/**
 * Take hold of the book something is in, whichever that is by now. When it went to another one meanwhile, the first is
 * let go before waiting for the next (that is what the savepoint does): two books are only ever held in the order of
 * `lockBooks`, and this can't know the second one in time.
 */
async function bookOfNow<B>(
  tx: postgres.Sql | postgres.TransactionSql,
  bookOf: () => Promise<string>,
  take: (id: string) => Promise<B | undefined>,
): Promise<B> {
  const moved = new Error('It is in another book by now.');
  for (;;) {
    const id = await bookOf();
    try {
      return (await (tx as postgres.TransactionSql).savepoint(async () => {
        const book = await take(id);
        if (!book || (await bookOf()) !== id) throw moved;
        return book;
      })) as B;
    } catch (e) {
      if (e !== moved) throw e;
    }
  }
}

/**
 * Hold the book something is in, whichever that is by now, while something is added to it: until this transaction is
 * over it can't be moved or deleted, nor its folder. `bookOf` says which book, and fails when the thing is gone.
 */
export const holdBookOf = (
  tx: postgres.Sql | postgres.TransactionSql,
  bookOf: () => Promise<string>,
): Promise<{ id: string; folder: string }> =>
  bookOfNow(tx, bookOf, async (id) => {
    const [b] = await (tx as postgres.Sql)<{ id: string; folder: string }[]>`
      select id, folder from books where id = ${id}::uuid for key share`;
    return b;
  });

/** The same to take something out of it, as nothing else does at that time: until it's over the book is only for this. */
export const lockBookOf = (
  tx: postgres.Sql | postgres.TransactionSql,
  bookOf: () => Promise<string>,
): Promise<LockedBook> => bookOfNow(tx, bookOf, async (id) => (await lockBooks(tx, id)).get(id));

const isThere = (p: string) =>
  stat(p).then(
    () => true,
    () => false,
  );

/** Move a book's folder after a title/author change. */
export async function moveBookFolder(app: AppCtx, bookId: string): Promise<void> {
  const abs = (folder: string) => absInLibrary(app.config.libraryDir, folder);
  let moved: { from: string; to: string } | undefined;
  let saving = false;
  try {
    await app.sql.begin(async (tx) => {
      const b = (await lockBooks(tx, bookId)).get(bookId);
      const next = await nextFolder(tx, bookId);
      if (!b || !next || next === b.folder) return;
      const [from, to] = [abs(b.folder), abs(next)];
      // (Without the old folder but with the new one, an earlier move stopped halfway: only the row is left to do.)
      if ((await isThere(from)) || !(await isThere(to))) {
        await stat(from);
        await mkdir(path.dirname(to), { recursive: true });
        await rename(from, to);
        moved = { from, to };
      }
      await tx`update books set folder = ${next} where id = ${bookId}::uuid`;
      saving = true;
    });
    // remove the old author folder if it is now empty
    if (moved) await rmdir(path.dirname(moved.from)).catch(() => {});
  } catch (e) {
    // (If it stopped while saving, it may be saved or not: `finishFolderMoves` finds out.)
    if (moved && !saving) await rename(moved.to, moved.from).catch(() => {});
    log.warn('could not move book folder', { bookId, error: String(e) });
  }
}

/** The folder a book should have by its title and author. */
async function nextFolder(q: postgres.Sql | postgres.TransactionSql, bookId: string) {
  const [b] = await (q as postgres.Sql)<{ title: string; author: string | null }[]>`
    select b.title, (select a.name from book_authors ba join authors a on a.id = ba.author_id
      where ba.book_id = b.id order by ba.position limit 1) as author
    from books b where b.id = ${bookId}::uuid`;
  return b && bookFolderFor(b.author ?? undefined, b.title, bookId);
}

/** Worker start: books whose folder was moved just before the server stopped, and whose row doesn't say so yet. */
export async function finishFolderMoves(ctx: SystemCtx): Promise<number> {
  const abs = (folder: string) => absInLibrary(ctx.config.libraryDir, folder);
  const books = await ctx.sql<{ id: string; folder: string }[]>`select id, folder from books`;
  let n = 0;
  for (const b of books) {
    if (await isThere(abs(b.folder))) continue;
    const next = await nextFolder(ctx.sql, b.id);
    if (!next || next === b.folder || !(await isThere(abs(next)))) continue;
    await moveBookFolder(ctx, b.id);
    n++;
  }
  if (n) log.info('finished moving book folders', { count: n });
  return n;
}

export async function removeBookFolder(app: AppCtx, folder: string): Promise<void> {
  const dir = absInLibrary(app.config.libraryDir, folder);
  if (!folder || path.relative(app.config.libraryDir, dir) !== folder) return;
  const real = await realpath(dir).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return null;
    throw e;
  });
  if (!real || real !== path.join(await realpath(app.config.libraryDir), folder)) return;
  await rm(dir, { recursive: true, force: true });
  await rmdir(path.dirname(dir)).catch(() => {});
}

/** Clear the folder of a book that was deleted for good, unless a book has it, and note that it's done. */
export async function clearRemovedFolder(app: AppCtx, folder: string): Promise<void> {
  const [named] = await app.sql`
    select 1 from books where folder = ${folder} or starts_with(folder, ${folder + '/'}) or starts_with(${folder}, folder || '/') limit 1`;
  if (!named) await removeBookFolder(app, folder);
  await app.sql`delete from removed_folders where folder = ${folder}`;
}
