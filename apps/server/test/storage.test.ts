/**
 * Book files in a bucket: they move there after they are added (checked, then deleted from disk), are
 * served from there with ranges, follow their book through merges, leave when removed, and can come back.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vite-plus/test';
import { loadConfig } from '../src/config.js';
import { connect, type Database } from '../src/db/index.js';
import { createApp } from '../src/api/app.js';
import type { AppCtx } from '../src/services/context.js';
import { owner, system } from './people.js';
import { deleteFromTrash, trashBook } from '../src/services/trash.js';
import { dropEdition } from '../src/services/editions.js';
import { mergeBooks } from '../src/services/move-editions.js';
import {
  moveToBucket,
  moveToDisk,
  withStoredFile,
  storageStatus,
  sweepBucket,
} from '../src/services/storage.js';
import { Bucket } from '../src/lib/s3.js';
import { FakeS3 } from './fake-s3.js';

const DB = 'carrel_storage_test';

let admin: postgres.Sql;
let db: Database;
let ctx: AppCtx;
let root: string;
let s3: FakeS3;
let app: ReturnType<typeof createApp>;
let token = '';

interface Added {
  bookId: string;
  editionId: string;
  fileId: string;
  folder: string;
  abs: string;
  bytes: Buffer;
}

async function addFile(title: string, name: string, size = 5000): Promise<Added> {
  const bookId = randomUUID();
  const folder = `José Ángel/${title} [${bookId}]`;
  const bytes = randomBytes(size);
  const abs = path.join(ctx.config.libraryDir, folder, name);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, bytes);
  const { sql } = ctx;
  await sql`insert into books (id, owner_id, title, sort_title, norm_title, norm_author, folder, cover_color, cover_ink)
    values (${bookId}::uuid, (select id from users where role = 'owner'), ${title}, ${title}, ${title}, 'angel', ${folder}, '#000', '#fff')`;
  const [e] = await sql<{ id: string }[]>`
    insert into editions (book_id, kind, format, title, content_hash)
    values (${bookId}::uuid, 'audiobook', 'm4b', ${title}, ${randomUUID()}) returning id`;
  const [f] = await sql<{ id: string }[]>`
    insert into files (edition_id, name, rel_path, size_bytes, mime, sha256)
    values (${e!.id}::uuid, ${path.basename(name)}, ${name}, ${size}, 'audio/mp4',
      ${createHash('sha256').update(bytes).digest('hex')}) returning id`;
  return { bookId, editionId: e!.id, fileId: f!.id, folder, abs, bytes };
}

const move = () => moveToBucket(system(ctx), { settleMs: -1000 });
const keyOf = async (fileId: string) =>
  (
    await ctx.sql<
      { object_key: string | null }[]
    >`select object_key from files where id = ${fileId}::uuid`
  )[0]?.object_key;
const get = (fileId: string, headers: Record<string, string> = {}, method = 'GET') =>
  app.request(`/api/v1/files/${fileId}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...headers },
  });

beforeAll(async () => {
  const dbUrl = inject('dbUrl');
  admin = postgres(dbUrl, { max: 1, onnotice: () => {} });
  await admin.unsafe(`drop database if exists ${DB} with (force)`);
  await admin.unsafe(`create database ${DB} template ${inject('templateDb')}`);
  const url = new URL(dbUrl);
  url.pathname = `/${DB}`;
  root = mkdtempSync(path.join(tmpdir(), 'carrel-storage-test-'));
  s3 = new FakeS3();
  await s3.start();
  const config = {
    ...loadConfig({}),
    databaseUrl: url.toString(),
    libraryDir: path.join(root, 'library'),
    sourcesDir: path.join(root, 'sources'),
    libraryS3: { ...s3.config(), prefix: 'library/' },
  };
  mkdirSync(config.sourcesDir, { recursive: true });
  db = connect(config.databaseUrl, { max: 3 });
  ctx = { sql: db.sql, config };
  app = createApp(ctx);
  const post = (url: string, body: object) =>
    app.request(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const owner = { email: 'owner@example.com', password: 'a-long-password' };
  await post('/api/v1/setup', { name: 'Owner', code: ctx.setupCode, ...owner });
  const res = await post('/api/v1/auth/login', { ...owner, kind: 'device', deviceName: 'test' });
  token = ((await res.json()) as { token: string }).token;
});

beforeEach(async () => {
  await ctx.sql`delete from books`;
  await ctx.sql`delete from removed_objects`;
  s3.objects.clear();
});

afterAll(async () => {
  await db?.close();
  await admin?.unsafe(`drop database if exists ${DB} with (force)`);
  await admin?.end();
  s3?.server.close();
  if (root) rmSync(root, { recursive: true, force: true });
});

describe('library bucket', () => {
  it('keeps a disk name or bucket key until the last row using it is gone', async () => {
    const a = await addFile('Two copies', 'part.m4b');
    // A second row still reads from disk when only the first is old enough to move.
    const [other] = await ctx.sql<
      { id: string }[]
    >`insert into files (edition_id,name,rel_path,size_bytes,mime,sha256,created_at)
      select edition_id,name,rel_path,size_bytes,mime,sha256,now()+interval '1 day' from files where id=${a.fileId} returning id`;
    expect(await move()).toMatchObject({ moved: 1, failed: 0 });
    expect(existsSync(a.abs)).toBe(true);
    const key = await keyOf(a.fileId);
    await ctx.sql`update files set object_key=${key!} where id=${other!.id}`;
    await ctx.sql`delete from files where id=${a.fileId}`;
    const bucket = new Bucket(ctx.config.libraryS3!);
    expect(await sweepBucket(system(ctx), bucket)).toBe(0);
    expect(s3.objects.get(`/books/${key}`)).toEqual(a.bytes);
    await ctx.sql`delete from files where id=${other!.id}`;
    expect(await sweepBucket(system(ctx), bucket)).toBe(1);
    expect(s3.objects.size).toBe(0);
  });

  it('moves files off the disk and serves them from the bucket', async () => {
    const a = await addFile('What’s “New”? 100% + more', 'audio/Part 1.m4b');
    expect(await move()).toEqual({ moved: 1, bytes: 5000, failed: 0 });
    expect(existsSync(a.abs)).toBe(false);
    expect(existsSync(path.dirname(a.abs))).toBe(false);
    const key = await keyOf(a.fileId);
    expect(key).toBe(
      `library/Jose Angel/What_s _New_ 100_ _ more - ${a.bookId}/${a.fileId} Part 1.m4b`,
    );
    expect(s3.objects.get(`/books/${key}`)).toEqual(a.bytes);

    const whole = await get(a.fileId);
    expect(whole.status).toBe(200);
    expect(whole.headers.get('content-length')).toBe('5000');
    expect(Buffer.from(await whole.arrayBuffer())).toEqual(a.bytes);
    const part = await get(a.fileId, { range: 'bytes=100-199' });
    expect(part.status).toBe(206);
    expect(part.headers.get('content-range')).toBe('bytes 100-199/5000');
    expect(Buffer.from(await part.arrayBuffer())).toEqual(a.bytes.subarray(100, 200));
    const end = await get(a.fileId, { range: 'bytes=4990-' });
    expect(Buffer.from(await end.arrayBuffer())).toEqual(a.bytes.subarray(4990));
    // (Where a PDF says what is where.)
    const last = await get(a.fileId, { range: 'bytes=-20' });
    expect([last.status, last.headers.get('content-range')]).toEqual([206, 'bytes 4980-4999/5000']);
    expect(Buffer.from(await last.arrayBuffer())).toEqual(a.bytes.subarray(4980));
    expect((await get(a.fileId, { range: 'bytes=9000-' })).status).toBe(416);
    const etag = whole.headers.get('etag')!;
    expect((await get(a.fileId, { 'if-none-match': etag })).status).toBe(304);
    const reads = s3.requests.length;
    const head = await get(a.fileId, {}, 'HEAD');
    expect([head.status, head.headers.get('content-length')]).toEqual([200, '5000']);
    expect(s3.requests.length).toBe(reads); // the headers come from the database

    let copy = '';
    await withStoredFile(await owner(ctx), a.fileId, async (file) => {
      copy = file;
      expect(readFileSync(file)).toEqual(a.bytes);
    });
    expect(existsSync(copy)).toBe(false);
    expect(await storageStatus(await owner(ctx))).toMatchObject({
      kind: 'bucket',
      disk: { files: 0, bytes: 0 },
      bucket: { files: 1, bytes: 5000 },
    });
    expect(await move()).toEqual({ moved: 0, bytes: 0, failed: 0 });
  });

  it('keeps the file on disk when the copy is wrong or the bucket is down', async () => {
    const a = await addFile('Broken', 'a.m4b');
    s3.corruptNext = true;
    expect(await move()).toMatchObject({ moved: 0, failed: 1 });
    expect(readFileSync(a.abs)).toEqual(a.bytes);
    expect(await keyOf(a.fileId)).toBeNull();
    expect(s3.objects.size).toBe(0);
    // Left alone for a while, so a bad file doesn't upload over and over.
    expect(await move()).toEqual({ moved: 0, bytes: 0, failed: 0 });
    expect((await get(a.fileId)).status).toBe(200);
  });

  it('finds files that moved after the restored database backup was made', async () => {
    const a = await addFile('Restored', 'a.m4b');
    await move();
    const key = await keyOf(a.fileId);
    await ctx.sql`update files set object_key = null`; // as in a backup from before the move
    expect((await get(a.fileId)).status).toBe(404);
    expect(await move()).toMatchObject({ moved: 1, failed: 0 });
    expect(await keyOf(a.fileId)).toBe(key);
    expect((await get(a.fileId)).status).toBe(200);
  });

  it('waits for new files and books with a running job', async () => {
    const a = await addFile('Fresh', 'a.m4b');
    expect(await moveToBucket(system(ctx))).toMatchObject({ moved: 0, failed: 0 });
    await ctx.sql`insert into jobs (kind, label, status, book_id)
      values ('import', 'Test', 'running', ${a.bookId}::uuid)`;
    expect(await move()).toMatchObject({ moved: 0, failed: 0 });
    expect(existsSync(a.abs)).toBe(true);
    await ctx.sql`delete from jobs`;
    expect(await move()).toMatchObject({ moved: 1 });
  });

  it('answers clearly when the bucket fails or isn’t set up', async () => {
    const a = await addFile('Gone', 'a.m4b');
    await move();
    s3.objects.clear();
    const res = await get(a.fileId);
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ error: { code: 'storage_error' } });
    const { libraryS3, ...rest } = ctx.config;
    ctx.config = rest;
    try {
      const none = await get(a.fileId);
      expect(none.status).toBe(503);
      expect(await none.json()).toMatchObject({ error: { code: 'storage_unavailable' } });
    } finally {
      ctx.config = { ...rest, libraryS3: libraryS3! };
    }
  });

  it('says in the log when the bucket breaks off, not when the reader does', async () => {
    const a = await addFile('Broken off', 'a.m4b');
    await move();
    const said: string[] = [];
    const listening = (['warn', 'error'] as const).map((to) =>
      vi.spyOn(console, to).mockImplementation((line) => void said.push(String(line))),
    );
    try {
      // (As the web server ends a request, once its reader has gone.)
      const reader = new AbortController();
      s3.before = () => reader.abort('Error: aborted');
      const url = `/api/v1/files/${a.fileId}`;
      const headers = { authorization: `Bearer ${token}` };
      expect((await app.request(url, { headers, signal: reader.signal })).status).toBe(499);
      expect(said).toEqual([]);

      s3.before = (req) => req.socket.destroy();
      expect((await get(a.fileId)).status).toBe(502);
      expect(said).toEqual([expect.stringContaining('the storage bucket did not send a file')]);
    } finally {
      s3.before = undefined;
      for (const l of listening) l.mockRestore();
    }
  });

  it('deletes objects of removed books and editions, however they were removed', async () => {
    const a = await addFile('One', 'a.m4b');
    const b = await addFile('Two', 'a.m4b');
    const c = await addFile('Three', 'a.m4b');
    await move();
    expect(s3.objects.size).toBe(3);
    await trashBook(await owner(ctx), a.bookId);
    await deleteFromTrash(await owner(ctx), a.bookId);
    await dropEdition(await owner(ctx), b.editionId);
    expect(await sweepBucket(system(ctx), new Bucket(ctx.config.libraryS3!))).toBe(2);
    expect([...s3.objects.keys()]).toEqual([`/books/${await keyOf(c.fileId)}`]);
  });

  it('keeps a file through a merge, and never touches another file with the same name', async () => {
    const a = await addFile('Same', 'Same.m4b');
    await move();
    const b = await addFile('Same', 'Same.m4b');
    await mergeBooks(await owner(ctx), a.bookId, b.bookId); // a's file is in the bucket, b's on disk, both "Same.m4b"
    expect(Buffer.from(await (await get(a.fileId)).arrayBuffer())).toEqual(a.bytes);
    await dropEdition(await owner(ctx), a.editionId);
    expect(readFileSync(b.abs)).toEqual(b.bytes);
    await move();
    expect(s3.objects.size).toBe(1);
    expect(Buffer.from(await (await get(b.fileId)).arrayBuffer())).toEqual(b.bytes);
  });

  it('brings everything back to disk', async () => {
    const a = await addFile('Back', 'audio/1.m4b');
    await move();
    mkdirSync(path.dirname(a.abs), { recursive: true });
    writeFileSync(a.abs, 'someone else’s file');
    expect(await moveToDisk(system(ctx))).toEqual({ moved: 1, bytes: 5000, failed: 0 });
    expect(await keyOf(a.fileId)).toBeNull();
    expect(readFileSync(a.abs, 'utf8')).toBe('someone else’s file');
    expect(Buffer.from(await (await get(a.fileId)).arrayBuffer())).toEqual(a.bytes);
    expect(s3.objects.size).toBe(0);
  });
});
