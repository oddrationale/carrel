/**
 * Uploads: a file is streamed to disk first (POST /uploads), then added to a book by id as a new
 * edition, chapter audio or derived content. Large audiobooks never sit in memory, and every other
 * endpoint stays plain JSON. Unused uploads are deleted after a day.
 */
import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream, existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import type { Upload } from '@carrel/shared';
import type { AppCtx, Ctx, PersonCtx, SystemCtx } from './context.js';
import { ownUpload } from './access.js';
import { placeNew } from './file-moves.js';
import { badRequest, HttpError, notFound } from '../lib/http.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * What a member's files that aren't in the library yet may take together, and what must stay free on the disk for
 * them to send any. So nobody can fill the disk that everyone's library, and the database, are on. Whoever runs the
 * server looks after the disk and has no such limits.
 */
export const LIMITS = { waitingBytes: 20 * 1024 ** 3, freeBytes: 2 * 1024 ** 3 };
const LOOK_AT_DISK_EVERY = 4 * 1024 * 1024;

// Allow for concurrent writes that may not yet show in statfs, including copies from staging.
let reserved = 0;
export async function reserveRoom(dir: string, bytes: number) {
  reserved += bytes;
  const release = () => {
    reserved -= bytes;
  };
  try {
    const disk = await statfs(dir);
    if (disk.bavail * disk.bsize < LIMITS.freeBytes + reserved)
      throw new HttpError(
        507,
        'disk_full',
        'The server’s disk is nearly full, so it takes no new files. Tell whoever runs it.',
      );
    return release;
  } catch (e) {
    release();
    throw e;
  }
}

export interface StoredUpload {
  id: string;
  /** Absolute path of the uploaded bytes */
  path: string;
  name: string;
  sizeBytes: number;
  sha256: string;
}

export const uploadDirOf = (app: AppCtx) =>
  app.config.uploadDir ?? path.join(app.config.libraryDir, '.carrel-uploads');

/** A safe file name: no folders, no control characters, at most 255 bytes. */
export function cleanUploadName(name: string): string {
  const base = path
    .basename(name.replace(/\\/g, '/'))
    // oxlint-disable-next-line no-control-regex -- control characters can't go in file names
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim();
  if (!base || base === '.' || base === '..') throw badRequest('Give the file a name.');
  return base.length > 200 ? base.slice(0, 160) + path.extname(base).slice(0, 40) : base;
}

/** What members who are sending something have waiting, by person: `kept` is on disk, `coming` isn't yet. */
interface Waiting {
  uploads: number;
  kept: number;
  coming: number;
  /** How many came in since; for noticing one that did while the disk was looked at */
  came: number;
}
const waitingOf = new Map<string, Waiting>();

/** Whose the uploads on disk are, by file name. What is on record doesn't change, so each is read once. */
let seen = new Map<string, { userId?: string; sizeBytes?: number }>();

/** What of someone's uploads is waiting to be added. */
async function waitingBytes(dir: string, userId: string): Promise<number> {
  const now: typeof seen = new Map();
  for (const n of await readdir(dir)) {
    if (!n.endsWith('.json')) continue;
    const meta =
      seen.get(n) ??
      (await readFile(path.join(dir, n), 'utf8')
        .then(JSON.parse)
        .catch(() => null));
    if (meta) now.set(n, { userId: meta.userId, sizeBytes: meta.sizeBytes });
  }
  seen = now;
  return [...now.values()].reduce(
    (sum, m) => (m.userId === userId ? sum + (m.sizeBytes ?? 0) : sum),
    0,
  );
}

/** For a member's upload: `room` is asked as it grows, and fails when it would take too much. */
function memberLimits(ctx: PersonCtx, dir: string) {
  const { userId } = ctx.viewer;
  const w = waitingOf.get(userId) ?? { uploads: 0, kept: 0, coming: 0, came: 0 };
  waitingOf.set(userId, w);
  w.uploads++;
  let counted = 0;
  let left = 0;
  let finished = false;
  let release: (() => void) | undefined;
  const look = async () => {
    const { came } = w;
    const kept = await waitingBytes(dir, userId);
    if (came === w.came) w.kept = kept;
  };
  const first = look();
  first.catch(() => {});
  const full = () => w.kept + w.coming > LIMITS.waitingBytes;
  return {
    room: async (bytes: number) => {
      counted += bytes;
      w.coming += bytes;
      await first;
      // (Some may have been added to the library since.)
      if (full()) await look();
      if (full())
        throw new HttpError(
          413,
          'too_much_waiting',
          'The files you’ve sent but not added yet take too much room. Add some of them first, or wait a day: then they’re cleared.',
        );
      if (bytes > left) {
        release?.();
        release = undefined;
        left = Math.max(bytes, LOOK_AT_DISK_EVERY);
        release = await reserveRoom(dir, left);
        if (finished) release();
      }
      left -= bytes;
    },
    /** It's on disk now, or it stopped. */
    done: (kept: boolean) => {
      finished = true;
      release?.();
      w.coming -= counted;
      if (kept) {
        w.kept += counted;
        w.came++;
      }
      if (!--w.uploads) waitingOf.delete(userId);
    },
  };
}

export async function receiveUpload(
  ctx: PersonCtx,
  rawName: string,
  body: ReadableStream<Uint8Array> | null,
): Promise<Upload> {
  const name = cleanUploadName(rawName);
  if (!body) throw badRequest('Send the file as the request body.');
  const max = ctx.config.maxUploadBytes ?? 4096 * 1024 * 1024;
  const dir = uploadDirOf(ctx);
  await mkdir(dir, { recursive: true });
  const id = randomUUID();
  const partial = path.join(dir, `${id}.partial`);
  const hash = createHash('sha256');
  let size = 0;
  const limits = ctx.viewer.role === 'owner' ? null : memberLimits(ctx, dir);
  const meter = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      size += chunk.length;
      if (size > max) {
        cb(
          new HttpError(
            413,
            'too_large',
            `That file is larger than ${Math.round(max / 1024 / 1024)} MB, the most this server accepts.`,
          ),
        );
        return;
      }
      hash.update(chunk);
      if (!limits) return cb(null, chunk);
      limits.room(chunk.length).then(() => cb(null, chunk), cb);
    },
  });
  let kept = false;
  try {
    try {
      await pipeline(
        Readable.fromWeb(body as unknown as WebReadableStream<Uint8Array>),
        meter,
        createWriteStream(partial, { mode: 0o600 }),
      );
    } catch (e) {
      await rm(partial, { force: true });
      if (e instanceof HttpError) throw e;
      throw badRequest('The upload didn’t finish. Try again.', 'upload_failed');
    }
    if (size === 0) {
      await rm(partial, { force: true });
      throw badRequest('That file is empty.');
    }
    const sha256 = hash.digest('hex');
    await rename(partial, path.join(dir, id));
    await writeFile(
      path.join(dir, `${id}.json`),
      JSON.stringify({
        name,
        sizeBytes: size,
        sha256,
        userId: ctx.viewer.userId,
        createdAt: new Date().toISOString(),
      }),
    );
    kept = true;
    return { id, name, sizeBytes: size, sha256 };
  } finally {
    limits?.done(kept);
  }
}

/** A file the viewer sent. */
export async function getUpload(ctx: Ctx, id: string): Promise<StoredUpload> {
  if (!ID.test(id)) throw notFound('That upload wasn’t found. Upload the file again.');
  const dir = uploadDirOf(ctx);
  try {
    const meta = JSON.parse(await readFile(path.join(dir, `${id}.json`), 'utf8')) as {
      name: string;
      sizeBytes: number;
      sha256: string;
      movedTo?: string;
      userId?: string;
    };
    if (!ownUpload(ctx, meta.userId)) throw new Error('Someone else’s');
    let file = path.join(dir, id);
    // (Adding a file used to move it first. Work that was interrupted then finds it there.)
    if (!existsSync(file) && meta.movedTo) file = meta.movedTo;
    await stat(file);
    return {
      id,
      path: file,
      name: meta.name,
      sizeBytes: meta.sizeBytes,
      sha256: meta.sha256,
    };
  } catch {
    throw notFound('That upload wasn’t found. Upload the file again.');
  }
}

/**
 * Give uploads their names back in a folder of their own, for work that reads them from there (parsers go by file
 * names). The uploads themselves stay until the work is saved, so nothing is lost when it fails or is stopped.
 */
export async function stageUploads<T>(
  ctx: PersonCtx,
  ups: StoredUpload[],
  /** `name`: the folder's, unique to this work. `inside`: a folder in it. `as`: another name for the only file */
  { name, inside = '', as }: { name: string; inside?: string; as?: string },
  work: (files: string[]) => Promise<T>,
): Promise<T> {
  const stage = path.join(uploadDirOf(ctx), name);
  await rm(stage, { recursive: true, force: true });
  try {
    const files: string[] = [];
    for (const u of ups) files.push(await placeNew(u.path, path.join(stage, inside), as ?? u.name));
    const done = await work(files);
    for (const u of ups) await discardUpload(ctx, u.id);
    return done;
  } finally {
    await rm(stage, { recursive: true, force: true }).catch(() => {});
  }
}

/** Forget an upload (from getUpload) once its file is in the library, or isn't wanted. */
export async function discardUpload(app: AppCtx, id: string): Promise<void> {
  if (!ID.test(id)) return;
  const dir = uploadDirOf(app);
  await rm(path.join(dir, id), { force: true });
  await rm(path.join(dir, `${id}.json`), { force: true });
}

/** Delete uploads (and broken partial files) older than a day. */
export async function cleanupUploads(ctx: SystemCtx, now = Date.now()): Promise<number> {
  const dir = uploadDirOf(ctx);
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return 0;
  }
  let removed = 0;
  for (const n of names) {
    const p = path.join(dir, n);
    const s = await stat(p).catch(() => null);
    if (!s || now - s.mtimeMs < DAY_MS) continue;
    // (a folder is a book that was being added when the server stopped)
    await rm(p, { recursive: true, force: true });
    if (!n.endsWith('.json')) removed++;
  }
  return removed;
}
