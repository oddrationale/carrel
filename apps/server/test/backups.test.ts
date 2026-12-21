/**
 * Backups against a real Postgres (its own database, so restoring can't disturb other tests):
 * back up, change the data, restore; a broken file changes nothing; daily/weekly retention; and the
 * off-server copy through a fake S3 bucket (one PUT and a multipart upload).
 */
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vite-plus/test';
import { loadConfig, type S3Config } from '../src/config.js';
import { connect, runMigrations, type Database } from '../src/db/index.js';
import type { Ctx } from '../src/services/context.js';
import {
  pgConnection,
  pruneBackups,
  requestBackup,
  restoreDatabase,
  runBackup,
  scheduledBackup,
} from '../src/services/backups.js';
import { Bucket } from '../src/lib/s3.js';

const DB = 'carrel_backup_test';

let admin: postgres.Sql;
let db: Database;
let ctx: Ctx;
let root: string;

/** A tiny S3 stand-in: PUT/DELETE objects and the three multipart calls. */
class FakeS3 {
  objects = new Map<string, Buffer>();
  uploads = new Map<string, Map<number, Buffer>>();
  requests: { method: string; url: string; auth: string }[] = [];
  server: Server;
  port = 0;

  constructor() {
    this.server = createServer((req, res) => {
      void this.handle(req).then(
        ({ status, body, headers }) => {
          res.writeHead(status, headers ?? {});
          res.end(body ?? '');
        },
        () => {
          res.writeHead(500);
          res.end();
        },
      );
    });
  }

  async start() {
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    const addr = this.server.address();
    this.port = typeof addr === 'object' && addr ? addr.port : 0;
  }

  private async handle(
    req: IncomingMessage,
  ): Promise<{ status: number; body?: string; headers?: Record<string, string> }> {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks);
    const url = new URL(req.url ?? '/', 'http://x');
    this.requests.push({
      method: req.method ?? '',
      url: req.url ?? '',
      auth: req.headers.authorization ?? '',
    });
    if (!String(req.headers.authorization).startsWith('AWS4-HMAC-SHA256 ')) return { status: 403 };
    const key = decodeURIComponent(url.pathname);
    const uploadId = url.searchParams.get('uploadId');
    if (req.method === 'POST' && url.searchParams.has('uploads')) {
      const id = `up${this.uploads.size + 1}`;
      this.uploads.set(id, new Map());
      return {
        status: 200,
        body: `<InitiateMultipartUploadResult><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`,
      };
    }
    if (req.method === 'PUT' && uploadId) {
      const n = Number(url.searchParams.get('partNumber'));
      this.uploads.get(uploadId)?.set(n, body);
      return { status: 200, headers: { etag: `"etag-${n}"` } };
    }
    if (req.method === 'POST' && uploadId) {
      const parts = this.uploads.get(uploadId)!;
      const order = [...body.toString().matchAll(/<PartNumber>(\d+)<\/PartNumber>/g)].map((m) =>
        Number(m[1]),
      );
      this.objects.set(key, Buffer.concat(order.map((n) => parts.get(n)!)));
      this.uploads.delete(uploadId);
      return { status: 200, body: '<CompleteMultipartUploadResult/>' };
    }
    if (req.method === 'PUT') {
      this.objects.set(key, body);
      return { status: 200, headers: { etag: '"x"' } };
    }
    if (req.method === 'DELETE') {
      this.objects.delete(key);
      return { status: 204 };
    }
    return { status: 400 };
  }

  config(): S3Config {
    return {
      endpoint: `http://127.0.0.1:${this.port}`,
      bucket: 'books',
      region: 'auto',
      accessKeyId: 'test-key',
      secretAccessKey: 'test-secret',
      prefix: 'carrel/',
      pathStyle: true,
    };
  }
}

let s3: FakeS3;

beforeAll(async () => {
  const dbUrl = inject('dbUrl');
  admin = postgres(dbUrl, { max: 1, onnotice: () => {} });
  await admin.unsafe(`drop database if exists ${DB} with (force)`);
  await admin.unsafe(`create database ${DB}`);
  const url = new URL(dbUrl);
  url.pathname = `/${DB}`;
  root = mkdtempSync(path.join(tmpdir(), 'carrel-backup-test-'));
  const config = {
    ...loadConfig({}),
    databaseUrl: url.toString(),
    libraryDir: path.join(root, 'library'),
    backupDir: path.join(root, 'backups'),
    backupKeepDaily: 2,
    backupKeepWeekly: 1,
  };
  await runMigrations(config.databaseUrl, config.migrationsDir);
  db = connect(config.databaseUrl, { max: 2 });
  ctx = { sql: db.sql, config };
  s3 = new FakeS3();
  await s3.start();
});

afterAll(async () => {
  await db?.close();
  await admin?.unsafe(`drop database if exists ${DB} with (force)`);
  await admin?.end();
  s3?.server.close();
  if (root) rmSync(root, { recursive: true, force: true });
});

describe('backups', () => {
  it('passes the password to the Postgres tools outside the URL', () => {
    expect(pgConnection('postgres://carrel:p%40ss@db:5432/carrel?sslmode=require')).toEqual({
      dbname: 'postgres://carrel@db:5432/carrel?sslmode=require',
      env: { PGPASSWORD: 'p@ss' },
    });
  });

  it('backs up, then restores the database as it was', async () => {
    await ctx.sql`insert into shelves (name) values ('Sea stories')`;
    const queued = await requestBackup(ctx);
    const done = await runBackup(ctx, queued.id);
    expect(done.status).toBe('done');
    const [row] = await ctx.sql<
      { file_name: string }[]
    >`select file_name from backups where id = ${done.id}::uuid`;
    const file = path.join(ctx.config.backupDir, row!.file_name);
    expect(existsSync(file)).toBe(true);
    expect(row!.file_name).toMatch(
      /^carrel-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\dZ-manual-[0-9a-f]{8}\.dump$/,
    );

    // Change things after the backup, including a table the backup doesn't know.
    await ctx.sql`delete from shelves`;
    await ctx.sql`insert into shelves (name) values ('Later')`;
    await ctx.sql`create table leftover (x int)`;
    await db.close();

    await restoreDatabase(ctx.config, file);

    db = connect(ctx.config.databaseUrl, { max: 2 });
    ctx = { ...ctx, sql: db.sql };
    expect(
      (await ctx.sql<{ name: string }[]>`select name from shelves`).map((r) => r.name),
    ).toEqual(['Sea stories']);
    const [left] = await ctx.sql<{ t: string | null }[]>`select to_regclass('leftover')::text as t`;
    expect(left!.t).toBeNull();
    // Migrations are recorded, so the next start doesn't re-run them.
    await runMigrations(ctx.config.databaseUrl, ctx.config.migrationsDir);
  });

  it('leaves the database alone when the backup file is broken', async () => {
    const broken = path.join(root, 'broken.dump');
    writeFileSync(broken, 'PGDMP not really a dump');
    await db.close();
    await expect(restoreDatabase(ctx.config, broken)).rejects.toThrow(/pg_restore failed/);
    db = connect(ctx.config.databaseUrl, { max: 2 });
    ctx = { ...ctx, sql: db.sql };
    expect((await ctx.sql`select name from shelves`).length).toBe(1);
  });

  it('keeps the newest daily and weekly backups', async () => {
    await ctx.sql`delete from backups`;
    rmSync(ctx.config.backupDir, { recursive: true, force: true });
    const day = 86_400_000;
    const t0 = Date.parse('2026-12-01T03:00:00Z');
    const kinds: string[] = [];
    for (let i = 0; i < 9; i++) {
      const b = await scheduledBackup(ctx, new Date(t0 + i * day));
      kinds.push(b!.kind);
      // Pretend each backup was made on its own day.
      await ctx.sql`update backups set created_at = ${new Date(t0 + i * day)} where id = ${b!.id}::uuid`;
    }
    expect(kinds).toEqual([
      'weekly',
      'daily',
      'daily',
      'daily',
      'daily',
      'daily',
      'daily',
      'weekly',
      'daily',
    ]);
    await pruneBackups(ctx);
    const left = await ctx.sql<{ kind: string; created_at: Date }[]>`
      select kind, created_at from backups order by created_at`;
    expect(left.map((r) => [r.kind, (r.created_at.getTime() - t0) / day])).toEqual([
      ['daily', 6],
      ['weekly', 7],
      ['daily', 8],
    ]);
    expect(readdirSync(ctx.config.backupDir).filter((n) => n.endsWith('.dump'))).toHaveLength(3);
  });

  it('uploads with one PUT or in parts, and deletes from the bucket', async () => {
    const small = path.join(root, 'small.bin');
    const big = path.join(root, 'big.bin');
    writeFileSync(small, 'hello');
    writeFileSync(big, 'abcdefghijkl');
    const bucket = new Bucket(s3.config(), 5);
    await bucket.upload(bucket.key('small.bin'), small);
    await bucket.upload(bucket.key('big.bin'), big);
    expect(s3.objects.get('/books/carrel/small.bin')?.toString()).toBe('hello');
    expect(s3.objects.get('/books/carrel/big.bin')?.toString()).toBe('abcdefghijkl');
    expect(s3.requests.filter((r) => r.url.includes('partNumber='))).toHaveLength(3);
    expect(s3.requests.every((r) => r.auth.includes('Credential=test-key/'))).toBe(true);
    await bucket.remove(bucket.key('small.bin'));
    expect(s3.objects.has('/books/carrel/small.bin')).toBe(false);
  });

  it('copies each backup to the bucket and removes old copies when pruning', async () => {
    await ctx.sql`delete from backups`;
    s3.objects.clear();
    const withBucket: Ctx = { ...ctx, config: { ...ctx.config, backupS3: s3.config() } };
    const keys: string[] = [];
    for (let i = 0; i < 4; i++) {
      const queued = await requestBackup(withBucket);
      const b = await runBackup(withBucket, queued.id);
      expect(b).toMatchObject({ status: 'done', uploaded: true });
      const [row] = await ctx.sql<
        { remote_key: string }[]
      >`select remote_key from backups where id = ${b.id}::uuid`;
      keys.push(`/books/${row!.remote_key}`);
    }
    // Three manual backups are kept; the oldest copy is gone from the bucket too.
    expect([...s3.objects.keys()].sort()).toEqual(keys.slice(1).sort());
    expect((await ctx.sql`select 1 from backups`).length).toBe(3);
  });

  it('records a failed upload but keeps the local backup', async () => {
    await ctx.sql`delete from backups`;
    const badBucket: Ctx = {
      ...ctx,
      config: { ...ctx.config, backupS3: { ...s3.config(), endpoint: 'http://127.0.0.1:1' } },
    };
    const queued = await requestBackup(badBucket);
    const b = await runBackup(badBucket, queued.id);
    expect(b.status).toBe('done');
    expect(b.uploaded).toBe(false);
    expect(b.uploadError).toBeTruthy();
    expect(b.downloadUrl).toBeTruthy();
  });

  it('marks a backup failed when pg_dump is missing', async () => {
    const noTools: Ctx = {
      ...ctx,
      config: { ...ctx.config, pgBinDir: path.join(root, 'nowhere') },
    };
    const queued = await requestBackup(noTools);
    const b = await runBackup(noTools, queued.id);
    expect(b.status).toBe('failed');
    expect(b.error).toMatch(/isn’t installed/);
  });
});
