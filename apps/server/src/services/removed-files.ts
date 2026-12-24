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
  const root = app.config.libraryDir;
  // (The folder as it is now: it may have been renamed since, with what was still in it.)
  const rows = await app.sql<Noted[]>`
    select r.id, b.id as book_id, coalesce(b.folder, r.folder) as folder, r.path
    from removed_files r left join books b on b.id = r.book_id order by r.id`;
  const done: string[] = [];

  const files = new Map<string, Noted[]>();
  for (const r of rows)
    if (r.path !== null) files.set(r.folder, [...(files.get(r.folder) ?? []), r]);
  for (const [folder, noted] of files) {
    try {
      // Without the folder of a book that is there, it's the disk that is missing, not the files.
      if (noted.some((r) => r.book_id) && !(await isThere(absInLibrary(root, folder)))) continue;
      const at = (r: Noted) => absInLibrary(root, path.join(folder, r.path!));
      const left = new Set(await new FileMoves(root).erase(app, noted.map(at)));
      done.push(...noted.filter((r) => !left.has(at(r))).map((r) => r.id));
    } catch (e) {
      log.warn('could not clear deleted files yet', { error: errorKind(e) });
    }
  }

  const json = new Map<string | null, string[]>();
  for (const r of rows)
    if (r.path === null) json.set(r.book_id, [...(json.get(r.book_id) ?? []), r.id]);
  for (const [bookId, ids] of json) {
    try {
      // (A book that is gone takes its folder with it.)
      if (bookId) await writeBookJson(app, bookId);
      done.push(...ids);
    } catch (e) {
      log.warn('could not write book.json again yet', { error: errorKind(e) });
    }
  }

  if (done.length) await app.sql`delete from removed_files where id = any(${done}::bigint[])`;
}
