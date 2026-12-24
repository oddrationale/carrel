/**
 * Files deleted with someone's account, in books that stay. Deleting from the disk can fail, and the server can stop
 * between saving and deleting, and nothing else would ever ask for these files again. So each is noted in the
 * transaction that forgets it, and the note goes only once the file is gone. A second note keeps the book's book.json,
 * which may still name it, to be written again. (Whole folders of deleted books: removed_folders. Files in the bucket:
 * removed_objects.)
 */
import { stat } from 'node:fs/promises';
import path from 'node:path';
import type postgres from 'postgres';
import type { SystemCtx } from './context.js';
import { FileMoves } from './file-moves.js';
import { absInLibrary, writeBookJson } from './library.js';
import { errorKind, log } from '../lib/log.js';

/** Note what `moves` has dropped from a book that stays, in the transaction that forgets it. */
export async function noteRemoved(
  tx: postgres.Sql,
  libraryDir: string,
  moves: FileMoves,
  bookId: string,
): Promise<void> {
  const [book] = await tx<
    { folder: string }[]
  >`select folder from books where id = ${bookId}::uuid`;
  if (!book) return;
  const folder = absInLibrary(libraryDir, book.folder);
  // (No path: book.json.)
  const paths = [...moves.dropped.map((f) => path.relative(folder, f)), null];
  for (const p of paths)
    await tx`insert into removed_files (book_id, folder, path)
      values (${bookId}::uuid, ${book.folder}, ${p})`;
}

interface Noted {
  id: string;
  book_id: string | null;
  folder: string;
  path: string | null;
}

const isThere = (dir: string) =>
  stat(dir).then(
    () => true,
    () => false,
  );

/** Clear what is noted and still there. What can't be cleared stays noted, for the next time. */
export async function finishRemoved(app: SystemCtx): Promise<void> {
  const rows = await app.sql<
    Noted[]
  >`select id, book_id, folder, path from removed_files order by id`;
  // By the book, and once that is gone by where it was.
  const books = new Map<string, Noted[]>();
  for (const r of rows) {
    const key = r.book_id ?? r.folder;
    books.set(key, [...(books.get(key) ?? []), r]);
  }
  for (const noted of books.values()) {
    try {
      await app.sql.begin((tx) =>
        clearNoted({ ...app, sql: tx as unknown as postgres.Sql }, noted),
      );
    } catch (e) {
      log.warn('could not clear deleted files yet', { error: errorKind(e) });
    }
  }
}

/**
 * What is noted of one book, in a transaction that holds the book all through: an edit of its title or author renames
 * its folder, and the files go with it.
 */
async function clearNoted(app: SystemCtx, noted: Noted[]): Promise<void> {
  const { sql: tx } = app;
  const root = app.config.libraryDir;
  const { book_id: bookId } = noted[0]!;
  const [book] = bookId
    ? await tx<{ folder: string }[]>`
        select folder from books where id = ${bookId}::uuid for no key update`
    : [];
  // Without the folder of a book that is there, it's the disk that is missing, not the files.
  if (book && !(await isThere(absInLibrary(root, book.folder)))) return;

  const files = noted.filter((r) => r.path !== null);
  const at = (r: Noted) => absInLibrary(root, path.join(book?.folder ?? r.folder, r.path!));
  const left = new Set(await new FileMoves(root).erase(tx, files.map(at)));
  const done = files.filter((r) => !left.has(at(r))).map((r) => r.id);

  const json = noted.filter((r) => r.path === null).map((r) => r.id);
  try {
    // (A book that is gone takes its folder with it.)
    if (book && json.length) await writeBookJson(app, bookId!);
    done.push(...json);
  } catch (e) {
    log.warn('could not write book.json again yet', { error: errorKind(e) });
  }

  if (done.length) await tx`delete from removed_files where id = any(${done}::bigint[])`;
}
