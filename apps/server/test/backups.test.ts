/**
 * Backups against a real Postgres (its own database, so restoring can't disturb other tests):
 * back up, change the data, restore; a broken file changes nothing; daily/weekly retention; and the
 * off-server copy through a fake S3 bucket (one PUT and a multipart upload).
 */
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vite-plus/test';
import { loadConfig } from '../src/config.js';
import { connect, runMigrations, type Database } from '../src/db/index.js';
import { forPerson, type AppCtx } from '../src/services/context.js';
import { addAccount, owner, system } from './people.js';
import {
  failInterrupted,
  pgConnection,
  pruneBackups,
  requestBackup,
  restoreDatabase,
  runBackup,
  scheduledBackup,
} from '../src/services/backups.js';
import { bookDetail } from '../src/services/books.js';
import { getSettings } from '../src/services/settings.js';
import { Bucket } from '../src/lib/s3.js';
import { AGENT_SCHEMA_SQL } from './agent-schema.js';
import { FakeS3 } from './fake-s3.js';
import { allRows, fillOldLibrary, migrateUpTo, OLD } from './old-library.js';

const DB = 'carrel_backup_test';

let admin: postgres.Sql;
let db: Database;
let ctx: AppCtx;
let root: string;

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
  await addAccount(ctx, 'Ishmael');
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
    await ctx.sql`insert into shelves (user_id, name) values (${(await owner(ctx)).viewer.userId}::uuid, 'Sea stories')`;
    const queued = await requestBackup(await owner(ctx));
    const done = await runBackup(system(ctx), queued.id);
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
    await ctx.sql`insert into shelves (user_id, name) values (${(await owner(ctx)).viewer.userId}::uuid, 'Later')`;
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
    // It was being made when it was saved, so it would be in the way of the next one.
    expect(await failInterrupted(ctx)).toBe(1);
    // Migrations are recorded, so the next start doesn't re-run them.
    await runMigrations(ctx.config.databaseUrl, ctx.config.migrationsDir);
  });

  it('keeps whose each deck, schedule, review and note is, and what was shared', async () => {
    const { sql } = ctx;
    const me = (await owner(ctx)).viewer.userId;
    const [pip] = await sql<{ id: string }[]>`
      insert into users (name, email, password_hash, role) values ('Pip', 'pip@example.test', 'x', 'member') returning id`;
    const [book] = await sql<{ id: string }[]>`
      insert into books (title, sort_title, norm_title, folder, cover_color, owner_id, shared_at)
      values ('Whale', 'Whale', 'whale', 'W', '#333', ${me}::uuid, now()) returning id`;
    const [deck] = await sql<{ id: string }[]>`
      insert into decks (book_id, owner_id, shared_at) values (${book!.id}, ${me}, now()) returning id`;
    await sql`insert into decks (book_id, owner_id) values (${book!.id}, ${pip!.id})`;
    const [card] = await sql<{ id: string }[]>`
      insert into cards (deck_id, book_id, question, answer) values (${deck!.id}, ${book!.id}, 'Q', 'A') returning id`;
    for (const [who, reps] of [
      [me, 3],
      [pip!.id, 1],
    ] as const) {
      await sql`insert into card_states (user_id, card_id, state, due, stability, reps, suspended)
        values (${who}, ${card!.id}, 2, now(), ${reps / 7}, ${reps}, ${reps === 1})`;
      await sql`insert into card_reviews (user_id, card_id, kind, rating, state_before)
        values (${who}, ${card!.id}, 'review', ${reps}, 2)`;
      await sql`insert into derived_items (book_id, owner_id, kind, title, sources)
        values (${book!.id}, ${who}, 'summary', ${`Notes ${reps}`}, '{}')`;
    }
    const rows = async () => {
      const all = await allRows(ctx.sql);
      return ['decks', 'cards', 'card_states', 'card_reviews', 'derived_items'].map((t) => all[t]);
    };
    const before = await rows();
    expect(before.map((r) => r!.length)).toEqual([2, 1, 2, 2, 2]);
    const made = await runBackup(system(ctx), (await requestBackup(await owner(ctx))).id);
    const [row] = await sql<{ file_name: string }[]>`
      select file_name from backups where id = ${made.id}::uuid`;
    await sql`delete from users where id = ${pip!.id}`;
    await sql`update card_states set reps = 9`;
    await db.close();
    await restoreDatabase(ctx.config, path.join(ctx.config.backupDir, row!.file_name));
    db = connect(ctx.config.databaseUrl, { max: 2 });
    ctx = { ...ctx, sql: db.sql };
    expect(await rows()).toEqual(before);
    await ctx.sql`delete from books`;
    await ctx.sql`delete from users where id = ${pip!.id}`;
  });

  it('restores a backup from before narration and the librarian were removed and books had owners, and brings it up to date', async () => {
    // The database as version 0011 left it.
    const url = new URL(ctx.config.databaseUrl);
    url.pathname = `/${DB}_old`;
    await admin.unsafe(`drop database if exists ${DB}_old with (force)`);
    await admin.unsafe(`create database ${DB}_old`);
    await migrateUpTo(url.toString(), ctx.config.migrationsDir, 11, path.join(root, 'to-0011'));
    const oldDb = connect(url.toString(), { max: 2 });
    const oldCtx: AppCtx = {
      sql: oldDb.sql,
      config: { ...ctx.config, databaseUrl: url.toString() },
    };
    await fillOldLibrary(oldDb.sql);
    // Installs from then have the extension, though nothing used it.
    await oldDb.sql`create extension if not exists vector`;
    const [book] = await oldDb.sql<{ id: string }[]>`
      insert into books (title, sort_title, norm_title, folder, cover_color)
      values ('Alice', 'Alice', 'alice', 'A/Alice', '#333') returning id`;
    const voice = { provider: 'elevenlabs', model: 'm', voice: 'sarah', voiceName: 'Sarah' };
    await oldDb.sql`
      insert into editions (book_id, kind, format, title, content_hash, narration, provenance)
      values (${book!.id}, 'audiobook', 'm4b', 'x', 'h', ${oldDb.sql.json(voice)}, '{"madeBy": "librarian", "costUsd": 2.5}')`;
    await oldDb.sql`insert into ai_usage (kind, model, cost_usd) values ('narration', 'm', 2.5)`;
    await oldDb.sql`update books set spoiler_protection = true`;
    await oldDb.sql`
      with u as (insert into users (name, email, password_hash) values ('Old', 'old@example.com', 'x') returning id),
        c as (insert into chats (user_id, book_id) select id, ${book!.id} from u returning id)
      insert into chat_messages (chat_id, role, text) select id, 'user', 'Hello' from c`;
    await oldDb.sql.unsafe(AGENT_SCHEMA_SQL);
    const made = await runBackup(
      system(oldCtx),
      (await requestBackup(forPerson(oldCtx, { id: OLD.first, role: 'owner' }))).id,
    );
    expect(made.status).toBe('done');
    const [row] = await oldDb.sql<{ file_name: string }[]>`
      select file_name from backups where id = ${made.id}::uuid`;
    await oldDb.close();
    await admin.unsafe(`drop database ${DB}_old with (force)`);

    // Restored over today's database, then started.
    const keep = path.join(root, 'today.dump');
    const now = await runBackup(system(ctx), (await requestBackup(await owner(ctx))).id);
    const [mine] = await ctx.sql<{ file_name: string }[]>`
      select file_name from backups where id = ${now.id}::uuid`;
    cpSync(path.join(ctx.config.backupDir, mine!.file_name), keep);
    await db.close();
    await restoreDatabase(ctx.config, path.join(ctx.config.backupDir, row!.file_name));
    await runMigrations(ctx.config.databaseUrl, ctx.config.migrationsDir);
    db = connect(ctx.config.databaseUrl, { max: 2 });
    ctx = { ...ctx, sql: db.sql };
    const me = await owner(ctx);
    expect(me.viewer.userId).toBe(OLD.first);
    const whale = await bookDetail(me, OLD.whale);
    expect(whale.reading).toMatchObject({ fraction: 0.31 });
    expect(whale.preferred).toEqual({ ebook: OLD.ebook, audiobook: OLD.narrated });
    expect(whale.deck).toMatchObject({ id: OLD.deck, total: 5 });
    expect(await getSettings(me)).toEqual({ newCardsPerDay: 30, theme: 'dark' });
    const [detail] = (await bookDetail(me, book!.id)).editions;
    expect(detail).toMatchObject({
      narration: voice,
      provenance: { madeBy: 'librarian', costUsd: 2.5, ...voice },
    });
    const [gone] = await ctx.sql`
      select to_regclass('ai_usage') as usage, to_regclass('chats') as chats,
        to_regclass('chat_messages') as messages, to_regnamespace('agent') as agent,
        (select count(*)::int from information_schema.columns
          where table_name = 'books' and column_name = 'spoiler_protection') as setting,
        (select count(*)::int from users where email = 'old@example.com') as users`;
    expect(gone).toEqual({
      usage: null,
      chats: null,
      messages: null,
      agent: null,
      setting: 0,
      users: 1,
    });

    // Back to where the other tests expect it.
    await db.close();
    await restoreDatabase(ctx.config, keep);
    db = connect(ctx.config.databaseUrl, { max: 2 });
    ctx = { ...ctx, sql: db.sql };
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

  describe('when a worker stops in the middle of one', () => {
    /** A worker with its own connections, whose pg_dump goes on until `finish()` or `die()`. */
    async function busyWorker() {
      const bin = mkdtempSync(path.join(root, 'bin-'));
      const go = path.join(bin, 'go');
      const script = `#!/bin/sh\nuntil [ -e '${go}' ]; do sleep 0.05; done\n[ -s '${go}' ] && exit 1\nfor a; do case $a in --file=*) echo dump > "\${a#--file=}";; esac; done\n`;
      writeFileSync(path.join(bin, 'pg_dump'), script);
      chmodSync(path.join(bin, 'pg_dump'), 0o755);
      const own = connect(ctx.config.databaseUrl, { max: 3 });
      const worker = system({ sql: own.sql, config: { ...ctx.config, pgBinDir: bin } });
      await ctx.sql`delete from backups`;
      const { id } = await requestBackup(await owner(ctx));
      const result = runBackup(worker, id).catch((e: unknown) => e);
      await expect.poll(() => statusOf(id)).toBe('running');
      return {
        id,
        own,
        result,
        finish: () => writeFileSync(go, ''),
        die: () => {
          // In one step, so that it isn't seen while it is still empty.
          writeFileSync(`${go}.new`, 'die');
          renameSync(`${go}.new`, go);
        },
      };
    }
    const statusOf = async (id: string) =>
      (await ctx.sql<{ status: string }[]>`select status from backups where id = ${id}::uuid`)[0]
        ?.status;

    it('leaves one alone that is still being made, also when another worker starts', async () => {
      const { id, own, result, finish } = await busyWorker();
      expect(await failInterrupted(ctx)).toBe(0);
      expect((await requestBackup(await owner(ctx))).id).toBe(id);
      expect(await scheduledBackup(system(ctx))).toBeNull();
      expect(await statusOf(id)).toBe('running');
      finish();
      expect(await result).toMatchObject({ id, status: 'done' });
      expect(await failInterrupted(ctx)).toBe(0);
      expect(await statusOf(id)).toBe('done');
      await own.close();
    });

    it('makes a new one at once when the worker is gone, and deletes no file', async () => {
      const { id, own, result, die } = await busyWorker();
      mkdirSync(ctx.config.backupDir, { recursive: true });
      const partial = path.join(ctx.config.backupDir, 'carrel-cut-off.dump.partial');
      writeFileSync(partial, 'half');
      // As when the process is killed: Postgres sees its connections end.
      await own.sql.end({ timeout: 0 });
      die();
      await result;
      let next = id;
      await expect
        .poll(async () => (next = (await requestBackup(await owner(ctx))).id))
        .not.toBe(id);
      expect(await statusOf(id)).toBe('failed');
      expect((await runBackup(system(ctx), next)).status).toBe('done');
      expect(existsSync(partial)).toBe(true);
      expect(await statusOf(id)).toBe('failed');
      rmSync(partial);
    });

    it('leaves one alone that a worker from before the lock is making', async () => {
      await ctx.sql`delete from backups`;
      const [row] = await ctx.sql<{ id: string }[]>`
        insert into backups (kind, status) values ('daily', 'running') returning id`;
      const dump = postgres(ctx.config.databaseUrl, {
        max: 1,
        connection: { application_name: 'pg_dump' },
      });
      await dump`select 1`;
      expect(await failInterrupted(ctx)).toBe(0);
      await dump.end();
      await expect.poll(() => failInterrupted(ctx)).toBe(1);
      expect(await statusOf(row!.id)).toBe('failed');
    });
  });

  it('keeps the newest daily and weekly backups', async () => {
    await ctx.sql`delete from backups`;
    rmSync(ctx.config.backupDir, { recursive: true, force: true });
    const day = 86_400_000;
    const t0 = Date.parse('2026-12-01T03:00:00Z');
    const kinds: string[] = [];
    for (let i = 0; i < 9; i++) {
      const b = await scheduledBackup(system(ctx), new Date(t0 + i * day));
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
    await pruneBackups(system(ctx));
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
    const withBucket: AppCtx = { ...ctx, config: { ...ctx.config, backupS3: s3.config() } };
    const keys: string[] = [];
    for (let i = 0; i < 4; i++) {
      const queued = await requestBackup(await owner(withBucket));
      const b = await runBackup(system(withBucket), queued.id);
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
    const badBucket: AppCtx = {
      ...ctx,
      config: { ...ctx.config, backupS3: { ...s3.config(), endpoint: 'http://127.0.0.1:1' } },
    };
    const queued = await requestBackup(await owner(badBucket));
    const b = await runBackup(system(badBucket), queued.id);
    expect(b.status).toBe('done');
    expect(b.uploaded).toBe(false);
    expect(b.uploadError).toBeTruthy();
    expect(b.downloadUrl).toBeTruthy();
  });

  it('marks a backup failed when pg_dump is missing', async () => {
    const noTools: AppCtx = {
      ...ctx,
      config: { ...ctx.config, pgBinDir: path.join(root, 'nowhere') },
    };
    const queued = await requestBackup(await owner(noTools));
    const b = await runBackup(system(noTools), queued.id);
    expect(b.status).toBe('failed');
    expect(b.error).toMatch(/isn’t installed/);
  });
});
