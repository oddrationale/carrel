/**
 * Uploads: a file is streamed to disk first, then added to a book by id as a new edition, chapter audio or
 * derived content. Large audiobooks never sit in memory, and every other endpoint stays plain JSON. Unused
 * uploads are deleted after a day.
 *
 * A file comes in one request (`receiveUpload`), or in pieces, each a request that is over before Node or a proxy
 * would cut it off: start, send pieces, finish. How far it got is the size of the file on disk and nothing else, so
 * whatever arrived counts, also from a request that was cut off, and it goes on after the server was restarted.
 *
 * In the folder: `<id>` is a file that is here, `<id>.partial` one that is coming, `<id>.json` what is known of it.
 */
import { createHash, randomUUID, type Hash } from 'node:crypto';
import { createWriteStream, existsSync } from 'node:fs';
import {
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  statfs,
  utimes,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import type { StartUploadRequest, Upload, UploadProgress } from '@carrel/shared';
import type { AppCtx, Ctx, PersonCtx, SystemCtx } from './context.js';
import { ownJob, ownUpload } from './access.js';
import { placeNew } from './file-moves.js';
import { sha256File } from '../worker/audiobook-parts.js';
import { badRequest, conflict, HttpError, notFound } from '../lib/http.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * What a member's files that aren't in the library yet may take together, and what must stay free on the disk for
 * them to send any. So nobody can fill the disk that everyone's library, and the database, are on. Whoever runs the
 * server looks after the disk and has no such limits.
 */
export const LIMITS = { waitingBytes: 20 * 1024 ** 3, freeBytes: 2 * 1024 ** 3 };
const LOOK_AT_DISK_EVERY = 4 * 1024 * 1024;

const diskFull = () =>
  new HttpError(
    507,
    'disk_full',
    'The server’s disk is nearly full, so it takes no new files. Tell whoever runs it.',
  );

// Allow for concurrent writes that may not yet show in statfs, including copies from staging.
let reserved = 0;
export async function reserveRoom(dir: string, bytes: number) {
  reserved += bytes;
  const release = () => {
    reserved -= bytes;
  };
  try {
    const disk = await statfs(dir);
    if (disk.bavail * disk.bsize < LIMITS.freeBytes + reserved) throw diskFull();
    return release;
  } catch (e) {
    release();
    throw e;
  }
}

/** For a file as it comes in: reserves room for it every few MB. */
function diskRoom(dir: string) {
  let left = 0;
  let over = false;
  let release: (() => void) | undefined;
  return {
    take: async (bytes: number) => {
      if (bytes > left) {
        release?.();
        release = undefined;
        left = Math.max(bytes, LOOK_AT_DISK_EVERY);
        release = await reserveRoom(dir, left);
        if (over) release();
      }
      left -= bytes;
    },
    /** It's on disk now, or it stopped. */
    done: () => {
      over = true;
      release?.();
    },
  };
}

export interface StoredUpload {
  id: string;
  /** Absolute path of the uploaded bytes */
  path: string;
  name: string;
  sizeBytes: number;
  sha256: string;
}

/** What `<id>.json` says. */
interface OnRecord {
  name: string;
  /** Of the whole file, also while it's still coming */
  sizeBytes: number;
  /** Only once all of it is here */
  sha256?: string;
  userId?: string;
  createdAt?: string;
  /** Which file it is, in the words of whoever sends it in pieces */
  key?: string;
  movedTo?: string;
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

/** The uploads on disk, by file name. What is kept of them here doesn't change, so each is read once. */
let seen = new Map<string, Partial<Pick<OnRecord, 'name' | 'userId' | 'sizeBytes' | 'key'>>>();

async function allUploads(dir: string): Promise<typeof seen> {
  const now: typeof seen = new Map();
  for (const n of await readdir(dir)) {
    if (!n.endsWith('.json')) continue;
    const meta =
      seen.get(n) ??
      (await readFile(path.join(dir, n), 'utf8')
        .then(JSON.parse)
        .catch(() => null));
    if (meta) {
      const { name, userId, sizeBytes, key } = meta;
      now.set(n, { name, userId, sizeBytes, key });
    }
  }
  seen = now;
  return now;
}

/** What of someone's uploads is waiting to be added. A file that is still coming counts whole. */
async function waitingBytes(dir: string, userId: string): Promise<number> {
  return [...(await allUploads(dir)).values()].reduce(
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
  const disk = diskRoom(dir);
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
      await disk.take(bytes);
    },
    /** It's on disk now, or it stopped. */
    done: (kept: boolean) => {
      disk.done();
      w.coming -= counted;
      if (kept) {
        w.kept += counted;
        w.came++;
      }
      if (!--w.uploads) waitingOf.delete(userId);
    },
  };
}

const mostBytes = (app: AppCtx) => app.config.maxUploadBytes ?? 4096 * 1024 * 1024;
const tooLarge = (app: AppCtx) =>
  new HttpError(
    413,
    'too_large',
    `That file is larger than ${Math.round(mostBytes(app) / 1024 / 1024)} MB, the most this server accepts.`,
  );

/** All at once, so that a server that stops never leaves half a record. */
async function putOnRecord(dir: string, id: string, meta: OnRecord): Promise<void> {
  const tmp = path.join(dir, `${id}.tmp`);
  await writeFile(tmp, JSON.stringify(meta));
  await rename(tmp, path.join(dir, `${id}.json`));
}

/** A whole file in one request. */
export async function receiveUpload(
  ctx: PersonCtx,
  rawName: string,
  body: ReadableStream<Uint8Array> | null,
): Promise<Upload> {
  const name = cleanUploadName(rawName);
  if (!body) throw badRequest('Send the file as the request body.');
  const max = mostBytes(ctx);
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
        cb(tooLarge(ctx));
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
    await putOnRecord(dir, id, {
      name,
      sizeBytes: size,
      sha256,
      userId: ctx.viewer.userId,
      createdAt: new Date().toISOString(),
    });
    kept = true;
    return { id, name, sizeBytes: size, sha256 };
  } finally {
    limits?.done(kept);
  }
}

// ---------------------------------------------------------------------------- in pieces

const NOT_FOUND = 'That upload wasn’t found. Upload the file again.';

/** What is known of a file the viewer sent, or is sending. */
async function recordOf(ctx: Ctx, id: string): Promise<OnRecord> {
  if (!ID.test(id)) throw notFound(NOT_FOUND);
  try {
    const meta: OnRecord = JSON.parse(
      await readFile(path.join(uploadDirOf(ctx), `${id}.json`), 'utf8'),
    );
    if (ownUpload(ctx, meta.userId)) return meta;
  } catch {
    /* the same answer as for someone else's */
  }
  throw notFound(NOT_FOUND);
}

/** The last request about each upload that is still being answered. */
const busy = new Map<string, { stop: AbortController; over: Promise<void> }>();

/**
 * One at a time for each upload, and the newest goes first: after a lost connection the server can go on waiting for
 * the old request for minutes, while the sender is back already. It keeps what that one brought.
 */
async function alone<T>(id: string, work: (stopped: AbortSignal) => Promise<T>): Promise<T> {
  const before = busy.get(id);
  let over!: () => void;
  const me = { stop: new AbortController(), over: new Promise<void>((r) => (over = r)) };
  busy.set(id, me);
  before?.stop.abort();
  try {
    await before?.over;
    return await work(me.stop.signal);
  } finally {
    over();
    if (busy.get(id) === me) busy.delete(id);
  }
}

/**
 * SHA-256 of the first `at` bytes of files that are coming, so that finishing needn't read them again. It's only a
 * shortcut: after a restart, or when it isn't about exactly what is on disk, the file is read.
 */
const hashes = new Map<string, { hash: Hash; at: number }>();
const MOST_HASHES = 200;

/** Nobody else counts on an upload staying, or deletes it, during this: not in another process either. */
const holding = <T>(app: AppCtx, id: string, work: () => Promise<T>) =>
  app.sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(727007, hashtext(${id}))`;
    return work();
  }) as Promise<T>;

/** From here on it's kept for another day, or it's gone already. Before anything is taken in for it. */
const keep = (ctx: PersonCtx, id: string) =>
  holding(ctx, id, () =>
    utimes(path.join(uploadDirOf(ctx), `${id}.json`), new Date(), new Date()).catch(() => {
      throw notFound(NOT_FOUND);
    }),
  );

/** The same file from the same person, sent before and not added yet: whole, or as far as it got. */
async function sentBefore(
  ctx: PersonCtx,
  { name, sizeBytes, key }: StartUploadRequest,
): Promise<UploadProgress | undefined> {
  if (!key) return;
  for (const [file, u] of await allUploads(uploadDirOf(ctx))) {
    if (u.key !== key || u.sizeBytes !== sizeBytes || u.name !== name) continue;
    if (u.userId !== ctx.viewer.userId) continue;
    const id = path.basename(file, '.json');
    // One that waits to be added will be gone after that.
    const [taken] = await ctx.sql`select 1 from jobs j where j.kind = 'import'
      and j.status in ('queued', 'running') and ${ownJob(ctx, 'j')} and position(${id}::text in j.payload::text) > 0`;
    if (taken) continue;
    const now = await keep(ctx, id)
      .then(() => uploadProgress(ctx, id))
      .catch(() => null);
    if (now) return now;
  }
}

/**
 * Start a file that comes in pieces, or go on with it: `key` is the sender's own mark for this very file, so that it
 * finds what it sent before. All its room is asked for now, rather than when most of it has been sent.
 */
export async function startUpload(
  ctx: PersonCtx,
  req: StartUploadRequest,
): Promise<UploadProgress> {
  const name = cleanUploadName(req.name);
  const { sizeBytes, key } = req;
  if (!sizeBytes) throw badRequest('That file is empty.');
  if (sizeBytes > mostBytes(ctx)) throw tooLarge(ctx);
  const dir = uploadDirOf(ctx);
  await mkdir(dir, { recursive: true });
  const before = await sentBefore(ctx, { name, sizeBytes, key });
  if (before) return before;
  const id = randomUUID();
  const { userId, role } = ctx.viewer;
  const limits = role === 'owner' ? null : memberLimits(ctx, dir);
  let kept = false;
  try {
    await limits?.room(sizeBytes);
    await writeFile(path.join(dir, `${id}.partial`), '', { mode: 0o600 });
    await putOnRecord(dir, id, {
      name,
      sizeBytes,
      userId,
      createdAt: new Date().toISOString(),
      ...(key ? { key } : {}),
    });
    kept = true;
  } finally {
    limits?.done(kept);
  }
  return { id, name, sizeBytes, receivedBytes: 0, finished: false };
}

/** How much of a file is here. */
export async function uploadProgress(ctx: Ctx, id: string): Promise<UploadProgress> {
  const { name, sizeBytes, sha256 } = await recordOf(ctx, id);
  const file = path.join(uploadDirOf(ctx), id);
  if (sha256 && existsSync(file))
    return { id, name, sizeBytes, receivedBytes: sizeBytes, finished: true };
  const s = await stat(`${file}.partial`).catch(() => null);
  if (!s) throw notFound(NOT_FOUND);
  return { id, name, sizeBytes, receivedBytes: s.size, finished: false };
}

/** The next piece, of any length. It has to start where the server is. */
export async function receivePiece(
  ctx: PersonCtx,
  id: string,
  at: number,
  body: ReadableStream<Uint8Array> | null,
): Promise<UploadProgress> {
  await recordOf(ctx, id);
  if (!body) throw badRequest('Send the piece as the request body.');
  return alone(id, async (stopped) => {
    await keep(ctx, id);
    const now = await uploadProgress(ctx, id);
    // (It may have been lowered since this file was started.)
    if (now.sizeBytes > mostBytes(ctx)) throw tooLarge(ctx);
    if (now.finished || at !== now.receivedBytes)
      throw conflict(
        `The server has ${now.receivedBytes} bytes of this file. Go on from there.`,
        'wrong_offset',
      );
    const dir = uploadDirOf(ctx);
    const room = ctx.viewer.role === 'owner' ? null : diskRoom(dir);
    const file = await open(path.join(dir, `${id}.partial`), 'r+');
    const from = body.getReader();
    const stop = () => void from.cancel().catch(() => {});
    if (stopped.aborted) stop();
    stopped.addEventListener('abort', stop);
    const known = hashes.get(id);
    hashes.delete(id);
    let hash = at === 0 ? createHash('sha256') : known?.at === at ? known.hash : undefined;
    let to = at;
    try {
      for (;;) {
        const { done, value } = await from.read().catch(() => {
          throw badRequest('This piece didn’t arrive whole. Ask how far it got.', 'upload_failed');
        });
        if (done) break;
        if (to + value.length > now.sizeBytes) {
          // Not the file that was announced, so nothing of this piece is to be trusted.
          hash = undefined;
          await file.truncate(at);
          throw badRequest('That is more than the size this file was said to have.', 'wrong_size');
        }
        await room?.take(value.length);
        for (let n = 0; n < value.length;)
          n += (await file.write(value, n, value.length - n, to + n)).bytesWritten;
        to += value.length;
        hash?.update(value);
      }
    } catch (e) {
      stop();
      throw (e as NodeJS.ErrnoException).code === 'ENOSPC' ? diskFull() : e;
    } finally {
      room?.done();
      if (hash) hashes.set(id, { hash, at: to });
      if (hashes.size > MOST_HASHES) hashes.delete(hashes.keys().next().value!);
      await file.close();
    }
    if (stopped.aborted)
      throw conflict('Another request sends this piece now. Ask how far it got.', 'wrong_offset');
    return { ...now, receivedBytes: to };
  });
}

/** All pieces are here: from now on it's an upload like any other. Asking again gives the same answer. */
export async function finishUpload(ctx: PersonCtx, id: string): Promise<Upload> {
  await recordOf(ctx, id);
  return alone(id, async () => {
    await keep(ctx, id);
    const meta = await recordOf(ctx, id);
    const { name, sizeBytes } = meta;
    const now = await uploadProgress(ctx, id);
    const file = path.join(uploadDirOf(ctx), id);
    let { sha256 } = meta;
    if (!now.finished) {
      if (sizeBytes > mostBytes(ctx)) throw tooLarge(ctx);
      if (now.receivedBytes !== sizeBytes)
        throw conflict(
          `Only ${now.receivedBytes} of ${sizeBytes} bytes of this file are here.`,
          'not_complete',
        );
      const known = hashes.get(id);
      hashes.delete(id);
      sha256 =
        known?.at === sizeBytes ? known.hash.digest('hex') : await sha256File(`${file}.partial`);
      await putOnRecord(uploadDirOf(ctx), id, { ...meta, sha256 });
      await rename(`${file}.partial`, file);
    }
    return { id, name, sizeBytes, sha256: sha256! };
  });
}

// ---------------------------------------------------------------------------- using them

/** A file the viewer sent. */
export async function getUpload(ctx: Ctx, id: string): Promise<StoredUpload> {
  const meta = await recordOf(ctx, id);
  if (!meta.sha256) throw badRequest('That file hasn’t arrived whole yet.', 'not_complete');
  let file = path.join(uploadDirOf(ctx), id);
  // (Adding a file used to move it first. Work that was interrupted then finds it there.)
  if (!existsSync(file) && meta.movedTo) file = meta.movedTo;
  if (!existsSync(file)) throw notFound(NOT_FOUND);
  return { id, path: file, name: meta.name, sizeBytes: meta.sizeBytes, sha256: meta.sha256 };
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

/**
 * Delete uploads that nothing came in of for a day, whole or not. What belongs to one goes together: a file that takes
 * long to arrive keeps its record. The worker does this while the server takes files in, so it looks again once nobody
 * can go on with one (`keep`).
 */
export async function cleanupUploads(ctx: SystemCtx, now = Date.now()): Promise<number> {
  const dir = uploadDirOf(ctx);
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return 0;
  }
  const isOld = async (paths: string[]) => {
    const all = await Promise.all(paths.map((p) => stat(p).catch(() => null)));
    const last = Math.max(0, ...all.map((s) => s?.mtimeMs ?? 0));
    return last > 0 && now - last >= DAY_MS;
  };
  let removed = 0;
  // (A folder is a book that was being added when the server stopped.)
  for (const id of new Set(names.map((n) => n.replace(/\.(json|partial|tmp)$/, '')))) {
    const paths = ['.json', '.tmp', '.partial', ''].map((end) => path.join(dir, `${id}${end}`));
    if (!(await isOld(paths))) continue;
    await holding(ctx, id, async () => {
      if (!(await isOld(paths))) return;
      for (const p of paths) await rm(p, { recursive: true, force: true });
      removed++;
    });
  }
  return removed;
}
