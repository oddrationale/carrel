/** Migration 0016, which adds the table of one-time codes: nothing else changes, also when it stops, and back. */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, expect, inject, it } from 'vite-plus/test';
import { createApp } from '../src/api/app.js';
import { loadConfig } from '../src/config.js';
import { connect, runMigrations, type Database } from '../src/db/index.js';
import { hashToken, newToken } from '../src/lib/auth.js';
import { allRows, fillOldLibrary, migrateUpTo, OLD } from './old-library.js';

const DB = 'carrel_sign_in_migration_test';
const config = loadConfig({});
const session = newToken();
let admin: postgres.Sql;
let db: Database;
let root: string;
let url: string;
let n = 0;

beforeAll(() => {
  admin = postgres(inject('dbUrl'), { max: 1, onnotice: () => {} });
  root = mkdtempSync(path.join(tmpdir(), 'carrel-sign-in-'));
  const u = new URL(inject('dbUrl'));
  u.pathname = `/${DB}`;
  url = u.toString();
});
/** A server as version 0015 left it, with someone signed in. */
beforeEach(async () => {
  await db?.close();
  await admin.unsafe(`drop database if exists ${DB} with (force)`);
  await admin.unsafe(`create database ${DB}`);
  await migrateUpTo(url, config.migrationsDir, 13, path.join(root, String(n++)));
  db = connect(url, { max: 2 });
  await fillOldLibrary(db.sql);
  await migrateUpTo(url, config.migrationsDir, 15, path.join(root, String(n++)));
  await db.sql`insert into sessions (user_id, token_hash, kind) values (${OLD.first}, ${hashToken(session)}, 'web')`;
});
afterAll(async () => {
  await db?.close();
  await admin.unsafe(`drop database if exists ${DB} with (force)`);
  await admin.end();
  rmSync(root, { recursive: true, force: true });
});

const toThis = () => migrateUpTo(url, config.migrationsDir, 16, path.join(root, String(n++)));
const applied = async () =>
  (await db.sql`select count(*)::int as n from drizzle.__drizzle_migrations`)[0]!.n as number;
const columns = () =>
  db.sql`select table_name, column_name, is_nullable from information_schema.columns
    where table_schema = 'public' order by 1, 2`;
const undo = async (file: string) => {
  const psql = postgres(url, { max: 1, onnotice: () => {} });
  await psql
    .unsafe(readFileSync(path.join(config.migrationsDir, 'undo', file), 'utf8'))
    .finally(() => psql.end());
};
const signedIn = async () => {
  const res = await createApp({ sql: db.sql, config }).request('/api/v1/me', {
    headers: { cookie: `carrel_session=${session}` },
  });
  return res.status;
};

it('adds an empty table and changes nothing else; whoever is signed in stays so', async () => {
  const [before, had] = [await allRows(db.sql), await columns()];
  await toThis();
  const { sign_in_codes: codes, ...rest } = await allRows(db.sql);
  expect(codes).toEqual([]);
  expect(rest).toEqual(before);
  expect((await columns()).filter((c) => c.table_name !== 'sign_in_codes')).toEqual([...had]);
  expect(await signedIn()).toBe(200);
});

it('changes nothing when it stops at its end, and goes through the next time', async () => {
  const [before, had, count] = [await allRows(db.sql), await columns(), await applied()];
  const broken = path.join(root, 'broken');
  cpSync(config.migrationsDir, broken, { recursive: true });
  const file = path.join(broken, '0016_sign_in_codes.sql');
  writeFileSync(file, `${readFileSync(file, 'utf8')}\n--> statement-breakpoint\nSELECT 1 / 0;`);
  await expect(runMigrations(url, broken)).rejects.toThrow();
  expect(await allRows(db.sql)).toEqual(before);
  expect(await columns()).toEqual(had);
  expect(await applied()).toBe(count);
  await toThis();
  expect(await applied()).toBe(count + 1);
});

it('can be taken back, before the one before it, and done again', async () => {
  const [before, had, count] = [await allRows(db.sql), await columns(), await applied()];
  await toThis();
  await db.sql`insert into sign_in_codes (kind, user_id, code_hash, expires_at)
    values ('recovery', ${OLD.first}, 'x', now())`;
  // In the wrong order nothing happens.
  await expect(undo('0015.sql')).rejects.toThrow('0016');
  expect(await applied()).toBe(count + 1);
  await undo('0016.sql');
  expect(await allRows(db.sql)).toEqual(before);
  expect(await columns()).toEqual(had);
  expect(await applied()).toBe(count);
  await undo('0015.sql');
  expect(await applied()).toBe(count - 1);
  await toThis();
  expect(await applied()).toBe(count + 1);
  expect(await signedIn()).toBe(200);
});
