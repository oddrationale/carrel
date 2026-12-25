/**
 * Where the library's book files are kept: on this server's disk, or in an S3-compatible bucket
 * (LIBRARY_S3_*). New files always land on disk first, so importing works the same either way. With a
 * bucket, the worker then uploads each file, reads the copy back to compare its hash, points the row at
 * it (files.object_key) and only then deletes the file on disk. Covers, book.json, summary files,
 * uploads and the database stay on disk.
 */
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  stat,
  statfs,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type postgres from 'postgres';
import type { StorageStatus } from '@carrel/shared';
import type { AppCtx, Ctx, PersonCtx, SystemCtx } from './context.js';
import { canSeeEdition, checkRunsServer, showsFile } from './access.js';
import { FileMoves } from './file-moves.js';
import { absInLibrary, holdBookOf, lockBooks } from './library.js';
import { Bucket } from '../lib/s3.js';
import { HttpError, notFound } from '../lib/http.js';
import { log } from '../lib/log.js';
import { stripDiacritics } from '../lib/normalize.js';

/** Files added this recently stay on disk: whatever added them may still be reading them. */
const SETTLE_MS = 2 * 60_000;
/** Give up on a run after this many failures in a row (the bucket is probably unreachable). */
const MAX_FAILURES = 3;

/** How long to leave a file alone after it couldn't be moved. */
const RETRY_MS = 3600_000;
const retryAt = new Map<string, number>();

export const libraryBucket = (app: AppCtx): Bucket | null =>
  app.config.libraryS3 ? new Bucket(app.config.libraryS3) : null;

/** The bucket, for a file that is in it. */
export function needBucket(app: AppCtx): Bucket {
  const b = libraryBucket(app);
  if (!b)
    throw new HttpError(
      503,
      'storage_unavailable',
      'This file is in a storage bucket, but the server has no LIBRARY_S3 settings.',
    );
  return b;
}

const keySegment = (s: string, max: number) =>
  stripDiacritics(s)
    .replace(/[^A-Za-z0-9 ._-]+/g, '_')
    .trim()
    .slice(0, max) || '_';

/**
 * "<Author>/<Title> - <book id>/<file id> <name>", in plain characters every bucket takes. It is set once:
 * renaming or merging a book doesn't move the object.
 */
export function objectKeyFor(
  bucket: Bucket,
  f: { id: string; name: string; folder: string; bookId: string },
): string {
  const [author = '', title = ''] = f.folder.split(path.sep);
  const ext = path.extname(f.name);
  return bucket.key(
    [
      // Never "." or "..", which a URL would swallow.
      keySegment(author, 60).replace(/^\.+/, '_'),
      `${keySegment(title.replace(/\s*\[[^\]]*\]$/, ''), 80)} - ${f.bookId}`,
      `${f.id} ${keySegment(path.basename(f.name, ext), 100)}${ext ? keySegment(ext, 10) : ''}`,
    ].join('/'),
  );
}

export interface StoredFile {
  id: string;
  name: string;
  mime: string;
  sha256: string;
  size: number;
  /** Set = in the bucket under this key; otherwise on disk at `abs`. */
  objectKey: string | null;
  abs: string;
}

/** A file of an edition the viewer can open. */
export async function storedFile(ctx: Ctx, id: string): Promise<StoredFile | null> {
  const [f] = await ctx.sql<
    {
      id: string;
      name: string;
      mime: string;
      sha256: string;
      size_bytes: number;
      object_key: string | null;
      rel_path: string;
      folder: string;
    }[]
  >`
    select f.id, f.name, f.mime, f.sha256, f.size_bytes, f.object_key, f.rel_path, b.folder
    from files f join editions e on e.id = f.edition_id join books b on b.id = e.book_id
    where f.id = ${id}::uuid and ${canSeeEdition(ctx, 'e')} and ${showsFile(ctx, 'f', 'e', 'b')}`;
  if (!f) return null;
  return {
    id: f.id,
    name: f.name,
    mime: f.mime,
    sha256: f.sha256,
    size: Number(f.size_bytes),
    objectKey: f.object_key,
    abs: absInLibrary(ctx.config.libraryDir, path.join(f.folder, f.rel_path)),
  };
}

/** Do something with a book file on disk: the file itself, or for one in the bucket a copy that goes away afterwards. */
export async function withStoredFile<T>(
  ctx: Ctx,
  id: string,
  use: (file: string) => Promise<T>,
): Promise<T> {
  let f = await storedFile(ctx, id);
  while (f && !f.objectKey) {
    const { abs } = f;
    try {
      return await use(abs);
    } catch (e) {
      // It may have moved since the row was read: to the bucket, or to another book.
      f = await storedFile(ctx, id);
      if (!f || (!f.objectKey && f.abs === abs)) throw e;
    }
  }
  if (!f) throw new Error('File not found.');
  const dir = await mkdtemp(path.join(tmpdir(), 'carrel-book-'));
  try {
    const copy = path.join(dir, 'file');
    const res = await needBucket(ctx).get(f.objectKey!);
    await pipeline(bodyOf(res), createWriteStream(copy));
    return await use(copy);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const bodyOf = (res: Response) =>
  Readable.fromWeb(res.body as unknown as Parameters<typeof Readable.fromWeb>[0]);

async function hashObject(bucket: Bucket, key: string): Promise<string> {
  const h = createHash('sha256');
  const res = await bucket.get(key);
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) h.update(chunk);
  return h.digest('hex');
}

// ---------------------------------------------------------------- screenshots of problem reports (reports.ts)

/** Where a screenshot is on disk, when it isn't in the bucket. */
export const shotPath = (ctx: Ctx, id: string) =>
  path.join(ctx.config.libraryDir, '.carrel-reports', id);

/** Keep a report's screenshot. Returns its key in the bucket, or null when it's on disk. */
export async function keepShot(ctx: Ctx, id: string, from: string): Promise<string | null> {
  const bucket = libraryBucket(ctx);
  if (!bucket) {
    await mkdir(path.dirname(shotPath(ctx, id)), { recursive: true });
    await copyFile(from, shotPath(ctx, id));
    return null;
  }
  const key = bucket.key(`reports/${id}`);
  await bucket.upload(key, from).catch((e: unknown) => {
    log.warn('the storage bucket did not take a screenshot', { error: String(e) });
    throw new HttpError(
      502,
      'storage_error',
      'Can’t save the screenshot. Try again, or remove it and send.',
    );
  });
  return key;
}

export async function readShot(
  ctx: Ctx,
  id: string,
  key: string | null,
): Promise<Uint8Array<ArrayBuffer>> {
  if (key) return new Uint8Array(await (await needBucket(ctx).get(key)).arrayBuffer());
  return new Uint8Array(
    await readFile(shotPath(ctx, id)).catch(() => {
      throw notFound('Screenshot not found.');
    }),
  );
}

/** One on disk. (One in the bucket is noted in removed_objects instead.) */
export const removeShot = (ctx: Ctx, id: string) => rm(shotPath(ctx, id), { force: true });

/** Delete the objects of files that are no longer in the library. */
export async function sweepBucket(ctx: SystemCtx, bucket: Bucket): Promise<number> {
  const rows = await ctx.sql<{ key: string }[]>`
    select key from removed_objects r where not exists (select 1 from files f where f.object_key = r.key)
    order by created_at limit 1000`;
  for (const { key } of rows) {
    await bucket.remove(key);
    await ctx.sql`delete from removed_objects where key = ${key}`;
  }
  return rows.length;
}

export interface MoveResult {
  moved: number;
  bytes: number;
  failed: number;
}

/** Where a file is on disk, or was before it went to the bucket: within its book's folder. */
async function placeOf(sql: postgres.Sql, fileId: string) {
  const [r] = await sql<{ rel_path: string; folder: string; book_id: string }[]>`
    select f.rel_path, b.folder, b.id as book_id from files f join editions e on e.id = f.edition_id
    join books b on b.id = e.book_id where f.id = ${fileId}::uuid`;
  return r;
}

/** Move the library's files from disk to the bucket, oldest first. Safe to stop and run again. */
export async function moveToBucket(
  ctx: SystemCtx,
  opts: { settleMs?: number; stopped?: () => boolean } = {},
): Promise<MoveResult> {
  const out: MoveResult = { moved: 0, bytes: 0, failed: 0 };
  const bucket = libraryBucket(ctx);
  if (!bucket) return out;
  const { sql, config } = ctx;
  await sweepBucket(ctx, bucket);
  const settled = new Date(Date.now() - (opts.settleMs ?? SETTLE_MS));
  const rows = await sql<{ id: string; book_id: string; folder: string }[]>`
    select f.id, b.id as book_id, b.folder from files f join editions e on e.id = f.edition_id
    join books b on b.id = e.book_id
    where f.object_key is null and f.created_at < ${settled}
      and not exists (select 1 from jobs j where j.book_id = b.id and j.status in ('queued', 'running'))
    order by f.created_at, f.id`;
  let inARow = 0;
  for (const r of rows) {
    if (opts.stopped?.()) break;
    if ((retryAt.get(r.id) ?? 0) > Date.now()) continue;
    // Read again: an earlier upload may have taken a while.
    const f = await storedFile(ctx, r.id);
    if (!f || f.objectKey) continue;
    const key = objectKeyFor(bucket, { ...f, folder: r.folder, bookId: r.book_id });
    try {
      const onDisk = await stat(f.abs).catch(() => null);
      if (onDisk) {
        if (onDisk.size !== f.size)
          throw new Error(`The file on disk is ${onDisk.size} bytes, not ${f.size}.`);
        await bucket.upload(key, f.abs);
      } else if ((await bucket.size(key)) !== f.size)
        // It's in the bucket already when the database was restored from before the move.
        throw new Error('The file is missing.');
      const sha = await hashObject(bucket, key);
      if (sha !== f.sha256) {
        await bucket.remove(key).catch(() => {});
        throw new Error('The copy in the bucket differs from the original.');
      }
      // The row changes while its book is held, so the file on disk is where it says: a move to another book is over
      // by then, or starts afterwards and leaves this file where it is.
      const row = await sql.begin(async (tx) => {
        const q = tx as unknown as postgres.Sql;
        const gone = new Error('gone');
        const book = await holdBookOf(q, async () => {
          const at = await placeOf(q, f.id);
          if (!at) throw gone;
          return at.book_id;
        }).catch((e: unknown) => {
          if (e !== gone) throw e;
          return null;
        });
        if (!book) return null;
        const [set] = await q<{ rel_path: string }[]>`
          update files set object_key = ${key} where id = ${f.id}::uuid and object_key is null returning rel_path`;
        return set ? { folder: book.folder, rel_path: set.rel_path } : null;
      });
      if (!row) {
        // Removed from the library meanwhile (or another worker moved it, which the sweep checks for).
        await sql`insert into removed_objects (key) values (${key}) on conflict do nothing`;
        continue;
      }
      // An earlier import may have given two rows the same disk name. Only the last copy frees it.
      const moves = new FileMoves(config.libraryDir);
      moves.drop(absInLibrary(config.libraryDir, path.join(row.folder, row.rel_path)));
      await moves.finish(ctx);
      out.moved++;
      out.bytes += f.size;
      inARow = 0;
      retryAt.delete(f.id);
    } catch (e) {
      out.failed++;
      retryAt.set(f.id, Date.now() + RETRY_MS);
      log.warn('could not move a file to the bucket', { fileId: f.id, error: String(e) });
      if (++inARow >= MAX_FAILURES) break;
    }
  }
  if (out.moved || out.failed) log.info('moved files to the bucket', { ...out });
  return out;
}

/**
 * Bring every file back from the bucket to disk (the `storage-to-disk` command), for leaving the bucket.
 * Each is checked against its hash before the row changes; the sweep then deletes the object.
 */
export async function moveToDisk(ctx: SystemCtx): Promise<MoveResult> {
  const out: MoveResult = { moved: 0, bytes: 0, failed: 0 };
  const { sql, config } = ctx;
  const rows = await sql<
    { id: string }[]
  >`select id from files where object_key is not null order by created_at, id`;
  const shots = await sql<{ id: string; screenshot_key: string }[]>`
    select id, screenshot_key from problem_reports where screenshot_key is not null`;
  if (!rows.length && !shots.length) return out;
  const bucket = needBucket(ctx);
  for (const { id, screenshot_key: key } of shots) {
    try {
      const bytes = await readShot(ctx, id, key);
      await mkdir(path.dirname(shotPath(ctx, id)), { recursive: true });
      await writeFile(shotPath(ctx, id), bytes);
      await sql.begin(async (tx) => {
        await tx`update problem_reports set screenshot_key = null where id = ${id}::uuid`;
        await tx`insert into removed_objects (key) values (${key}) on conflict do nothing`;
      });
      out.moved++;
      out.bytes += bytes.length;
    } catch (e) {
      out.failed++;
      log.warn('could not bring a screenshot back from the bucket', { error: String(e) });
    }
  }
  for (const { id } of rows) {
    const r = await placeOf(sql, id);
    const f = await storedFile(ctx, id);
    if (!r || !f?.objectKey) continue;
    // Another file may have taken its old path while it was away.
    let rel = r.rel_path;
    const taken = () =>
      stat(absInLibrary(config.libraryDir, path.join(r.folder, rel))).then(
        () => true,
        () => false,
      );
    if (await taken()) rel = path.join(id.slice(0, 8), path.basename(r.rel_path));
    const abs = absInLibrary(config.libraryDir, path.join(r.folder, rel));
    const part = `${abs}.part`;
    try {
      await mkdir(path.dirname(abs), { recursive: true });
      const h = createHash('sha256');
      const res = await bucket.get(f.objectKey);
      await pipeline(
        bodyOf(res),
        async function* (chunks: AsyncIterable<Buffer>) {
          for await (const c of chunks) {
            h.update(c);
            yield c;
          }
        },
        createWriteStream(part),
      );
      if (h.digest('hex') !== f.sha256)
        throw new Error('The file from the bucket differs from the original.');
      const key = f.objectKey;
      await sql.begin(async (tx) => {
        // It must still be the same book in the same folder, and stay so until the row says it's here.
        const book = (await lockBooks(tx, r.book_id)).get(r.book_id);
        const now = await placeOf(tx as unknown as postgres.Sql, id);
        if (now?.book_id !== r.book_id || book?.folder !== r.folder)
          throw new Error('Its book was moved meanwhile. The next run brings it back.');
        // (Nothing is added to a held book, so what isn't there now can't come in the way.)
        if (await taken())
          throw new Error('Another file took its place meanwhile. The next run brings it back.');
        await rename(part, abs);
        await tx`update files set object_key = null, rel_path = ${rel} where id = ${id}::uuid`;
        await tx`insert into removed_objects (key) values (${key}) on conflict do nothing`;
      });
      out.moved++;
      out.bytes += f.size;
    } catch (e) {
      await rm(part, { force: true });
      out.failed++;
      log.warn('could not bring a file back from the bucket', { fileId: id, error: String(e) });
    }
  }
  await sweepBucket(ctx, bucket).catch(() => {});
  return out;
}

export async function storageStatus(ctx: PersonCtx): Promise<StorageStatus> {
  checkRunsServer(ctx);
  const [n] = await ctx.sql<
    { disk_n: number; disk_b: number; bucket_n: number; bucket_b: number }[]
  >`
    select count(*) filter (where object_key is null)::int as disk_n,
      coalesce(sum(size_bytes) filter (where object_key is null), 0)::bigint as disk_b,
      count(*) filter (where object_key is not null)::int as bucket_n,
      coalesce(sum(size_bytes) filter (where object_key is not null), 0)::bigint as bucket_b
    from files`;
  const fs = await statfs(ctx.config.libraryDir).catch(() => null);
  return {
    kind: ctx.config.libraryS3 ? 'bucket' : 'disk',
    disk: {
      files: n!.disk_n,
      bytes: Number(n!.disk_b),
      ...(fs ? { freeBytes: fs.bavail * fs.bsize, totalBytes: fs.blocks * fs.bsize } : {}),
    },
    bucket: { files: n!.bucket_n, bytes: Number(n!.bucket_b) },
  };
}

/** Moves files whenever there are some to move: at the start, then every minute. */
export function startBucketMover(ctx: SystemCtx): () => void {
  if (!ctx.config.libraryS3) return () => {};
  let stopped = false;
  let busy = false;
  const run = async () => {
    if (busy || stopped) return;
    busy = true;
    try {
      await moveToBucket(ctx, { stopped: () => stopped });
    } catch (e) {
      log.warn('moving files to the bucket failed', { error: String(e) });
    } finally {
      busy = false;
    }
  };
  void run();
  const timer = setInterval(() => void run(), 60_000);
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
