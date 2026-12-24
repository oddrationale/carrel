/**
 * Moving book files on disk from one book's folder to another's so that none is ever lost, or missing where the
 * database says it is, wherever it stops: a file first gets its new place next to the old one, then the rows
 * change in one transaction, and only when that is saved does the old place go. Stopped before that, the old rows
 * and places are still right; stopped after, so are the new ones. What can be left behind is a second name for a file.
 * No name of a file goes before the database was asked, with its book held, that no row has it (`clearUnnamed`).
 */
import { randomUUID } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import { copyFile, link, mkdir, open, rename, rm, rmdir, stat } from 'node:fs/promises';
import path from 'node:path';
import type postgres from 'postgres';
import type { AppCtx } from './context.js';
import { absInLibrary } from './library.js';
import { errorKind, log } from '../lib/log.js';

const codeOf = (e: unknown) => (e as { code?: string }).code;

const statOf = (file: string): Promise<Stats | null> =>
  stat(file).catch((e: unknown) => {
    if (codeOf(e) === 'ENOENT' || codeOf(e) === 'ENOTDIR') return null;
    throw e;
  });

/**
 * Copy a file and make sure all of it is on the disk before it has its name. A book file takes a name nothing has
 * (`over` false): the name is taken first, so two copies at once never get the same one, and the second fails with
 * EEXIST as a second name for a file would. A cover is written over what was there.
 */
async function copyWhole(from: string, to: string, over = false): Promise<void> {
  if (!over) await (await open(to, 'wx')).close();
  const part = `${to}.${randomUUID()}.part`;
  try {
    await copyFile(from, part, constants.COPYFILE_FICLONE);
    const file = await open(part, 'r+');
    await file.sync().finally(() => file.close());
    const [a, b] = [await stat(from), await stat(part)];
    if (a.size !== b.size) throw new Error('The copy of a book file isn’t whole.');
    await rename(part, to);
  } catch (e) {
    await rm(part, { force: true });
    if (!over) await rm(to, { force: true });
    throw e;
  }
}

/** A second name for a file, or on a disk that has no such thing a copy. */
async function linkOrCopy(from: string, to: string): Promise<void> {
  await mkdir(path.dirname(to), { recursive: true });
  try {
    await link(from, to);
  } catch (e) {
    if (codeOf(e) === 'EEXIST' || codeOf(e) === 'ENOENT') throw e;
    await copyWhole(from, to);
  }
}

/** Give a file a second name in a folder: this one, or with " 2", " 3"… before the extension if it's taken. */
export async function placeNew(src: string, dir: string, name: string): Promise<string> {
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let n = 1; ; n++) {
    const dst = path.join(dir, n === 1 ? name : `${stem} ${n}${ext}`);
    if (await statOf(dst)) continue;
    try {
      await linkOrCopy(src, dst);
      return dst;
    } catch (e) {
      if (codeOf(e) !== 'EEXIST') throw e;
    }
  }
}

export class FileMoves {
  /** New places, to take back when it fails */
  private made: string[] = [];
  /** Old places, to clear when it's saved */
  private old: string[] = [];
  /** Those of them that are deleted, not moved: what noting them for later goes by (removed-files.ts) */
  readonly dropped: string[] = [];

  constructor(private readonly root: string) {}

  /**
   * Move a file to another folder of the library, and return its path there: the one it had, or one in `spare` when
   * something else is in the way.
   */
  async place(from: string, to: string, rel: string, spare: string): Promise<string> {
    const src = absInLibrary(this.root, path.join(from, rel));
    const file = await statOf(src);
    if (!file) {
      // Without the whole folder it's the disk that is missing, not a file: nothing may change then.
      if (!(await statOf(absInLibrary(this.root, from))))
        throw new Error(`The folder of a book is missing: ${from}`);
      log.warn('a book file was missing before it was moved');
    }
    for (let n = 0; ; n++) {
      const at = n === 0 ? rel : path.join(n === 1 ? spare : `${spare}-${n}`, path.basename(rel));
      const dst = absInLibrary(this.root, path.join(to, at));
      const there = await statOf(dst);
      // (A move that stopped halfway may have put it there already.)
      const same = there && there.ino === file?.ino && there.dev === file.dev;
      if (there && !same) continue;
      if (!file) return at;
      if (!same) {
        await linkOrCopy(src, dst);
        this.made.push(dst);
      }
      if (src !== dst) this.old.push(src);
      return at;
    }
  }

  /**
   * Copy a cover to another book's folder as `as`, where no other file has that name. Answers null when there is no
   * file to copy: a book can do without. (A real copy, because covers are written over.)
   */
  async copy(from: string, to: string, rel: string, as: string): Promise<string | null> {
    const src = absInLibrary(this.root, path.join(from, rel));
    if (!(await statOf(src))) {
      log.warn('a cover was missing before it was copied');
      return null;
    }
    const dst = absInLibrary(this.root, path.join(to, as));
    await mkdir(path.dirname(dst), { recursive: true });
    await copyWhole(src, dst, true);
    this.made.push(dst);
    return as;
  }

  /** Give a new file (an upload) a place in a book's folder, and return its path there. */
  async bring(src: string, folder: string, dir: string, name: string): Promise<string> {
    const at = absInLibrary(this.root, folder);
    const dst = await placeNew(src, path.join(at, dir), name);
    this.made.push(dst);
    return path.relative(at, dst);
  }

  /** Clear this file when it's saved: nothing names it any more. */
  drop(abs: string): void {
    this.old.push(abs);
    this.dropped.push(abs);
  }

  /**
   * Try again to clear files that were deleted, in the caller's transaction. Returns those that are still there, though
   * nothing names them.
   */
  erase(tx: postgres.Sql, files: string[]): Promise<string[]> {
    return this.clearUnnamedIn(tx, files, 3);
  }

  /**
   * What has a place in this folder by now keeps it, also when it isn't saved: something else may use it as soon as
   * this is over, and a second name for a file does no harm. (Moved again, it's the place it gets.)
   */
  leaveIn(folder: string): void {
    const dir = absInLibrary(this.root, folder) + path.sep;
    this.made = this.made.filter((f) => !f.startsWith(dir));
  }

  /** Folders that end up empty go too, down to those `depth` deep: an author's (1), a book's (2), one inside it (3). */
  private async clear(files: string[], depth: number): Promise<string[]> {
    const left: string[] = [];
    const root = path.resolve(this.root);
    const deep = (d: string) => path.relative(root, d).split(path.sep).length;
    const dirs = new Set<string>();
    for (const f of files) {
      await rm(f, { force: true }).catch((e) => {
        left.push(f);
        log.warn('could not clear a file', { error: errorKind(e) });
      });
      for (let d = path.dirname(f); d !== root && deep(d) >= depth; d = path.dirname(d))
        dirs.add(d);
    }
    for (const d of [...dirs].sort((a, b) => b.length - a.length)) await rmdir(d).catch(() => {});
    return left;
  }

  /** It wasn't saved: take back the new places. */
  undo = async (app: AppCtx): Promise<void> => {
    await this.clearUnnamed(app, this.made, 1);
  };

  /** It's saved: clear the old places. */
  async finish(app?: AppCtx): Promise<void> {
    await (app ? this.clearUnnamed(app, this.old, 3) : this.clear(this.old, 3));
  }

  /**
   * Clear those of these files that no row names. By now anyone else may have moved something: the same file to the
   * same place, or back to where it was. So the books in these folders are kept from other moves meanwhile, and a
   * file that one of them has stays. When that can't be found out, all of them stay: a second name for a file does
   * no harm.
   */
  private async clearUnnamed(app: AppCtx, files: string[], depth: number): Promise<string[]> {
    if (!files.length) return [];
    return app.sql.begin((tx) => this.clearUnnamedIn(tx as unknown as postgres.Sql, files, depth));
  }

  private async clearUnnamedIn(
    tx: postgres.Sql,
    files: string[],
    depth: number,
  ): Promise<string[]> {
    if (!files.length) return [];
    const folders = new Set<string>();
    for (const file of files) {
      for (
        let dir = path.dirname(path.relative(this.root, file));
        dir !== '.';
        dir = path.dirname(dir)
      )
        folders.add(dir);
    }
    const inThese = [...folders];
    await tx`select 1 from books where folder = any(${inThese}::text[]) order by id for no key update`;
    const rows = await tx<{ folder: string; rel: string }[]>`
      with touched as (select id,folder,cover_path,cover_sm_path from books where folder=any(${inThese}::text[]))
      select folder, f.rel_path as rel from touched b join editions e on b.id=e.book_id
        join files f on e.id=f.edition_id where f.object_key is null
      union all select folder,v.rel_path from touched b join derived_items i on b.id=i.book_id
        join derived_versions v on i.id=v.item_id where v.rel_path is not null
      union all select folder, unnest(array[e.was_book->'cover'->>'lg', e.was_book->'cover'->>'sm'])
        from touched b join editions e on b.id=e.book_id
      union all select folder, unnest(array[cover_path,cover_sm_path,'book.json']) from touched`;
    // By the name without regard to case, which some disks have none for.
    const named = new Map<string, string[]>();
    for (const r of rows.filter((r) => r.rel)) {
      const at = path.resolve(this.root, r.folder, r.rel);
      named.set(at.toLowerCase(), [...(named.get(at.toLowerCase()) ?? []), at]);
    }
    const unnamed: string[] = [];
    for (const file of files) {
      const at = path.resolve(file);
      const alike = named.get(at.toLowerCase());
      if (alike && (alike.includes(at) || (await isOneOf(at, alike)))) continue;
      unnamed.push(file);
    }
    return this.clear(unnamed, depth);
  }
}

/**
 * Whether this file is one of those on the disk itself. Names that differ only in case are one file on a disk that
 * ignores case, and two on one that doesn't.
 */
async function isOneOf(file: string, others: string[]): Promise<boolean> {
  const here = await statOf(file);
  if (!here) return false;
  for (const other of others) {
    const there = await statOf(other);
    if (there && there.ino === here.ino && there.dev === here.dev) return true;
  }
  return false;
}

/** Change where files are, on disk and in the database together. */
export async function movingFiles<T>(
  app: AppCtx,
  work: (tx: postgres.Sql, moves: FileMoves) => Promise<T>,
): Promise<T> {
  const moves = new FileMoves(app.config.libraryDir);
  let worked = false;
  let out: T;
  try {
    out = (await app.sql.begin(async (tx) => {
      const done = await work(tx as unknown as postgres.Sql, moves);
      worked = true;
      return done;
    })) as T;
  } catch (e) {
    // When only the last word of the database is missing, it may have been saved: then both places stay.
    if (!worked)
      await moves.undo(app).catch((error: unknown) =>
        log.warn('could not check new file names after a move that failed', {
          error: errorKind(error),
        }),
      );
    throw e;
  }
  await moves
    .finish(app)
    .catch((error: unknown) =>
      log.warn('could not check old file names after a move', { error: errorKind(error) }),
    );
  return out;
}

/** Place an edition's files on disk in another book's folder. Files in the bucket keep their key. */
export async function moveEditionFiles(
  tx: postgres.Sql,
  moves: FileMoves,
  editionIds: string[],
  from: string,
  to: string,
): Promise<void> {
  // (Held until the end, so none of them goes to the bucket meanwhile.)
  const files = await tx<{ id: string; rel_path: string; edition_id: string }[]>`
    select id, rel_path, edition_id from files
    where edition_id = any(${editionIds}::uuid[]) and object_key is null order by id for update`;
  for (const f of files) {
    const rel = await moves.place(from, to, f.rel_path, f.edition_id.slice(0, 8));
    if (rel !== f.rel_path) await tx`update files set rel_path = ${rel} where id = ${f.id}::uuid`;
  }
}

/** The same for files of summaries and notes, which are named after their item. */
export async function moveDerivedFiles(
  tx: postgres.Sql,
  moves: FileMoves,
  itemIds: string[],
  from: string,
  to: string,
): Promise<void> {
  const rows = await tx<{ id: string; item_id: string; rel_path: string }[]>`
    select id, item_id, rel_path from derived_versions
    where item_id = any(${itemIds}::uuid[]) and rel_path is not null order by id for update`;
  for (const r of rows) {
    const rel = await moves.place(from, to, r.rel_path, r.item_id.slice(0, 8));
    if (rel !== r.rel_path)
      await tx`update derived_versions set rel_path = ${rel} where id = ${r.id}::uuid`;
  }
}
