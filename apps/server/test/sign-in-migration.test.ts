/**
 * Migrations 0016, which adds the table of one-time codes, 0017, which adds what email needs to it and to
 * accounts, 0018, which adds what several people need, and 0019, which lets the shared library have shelves: nothing
 * else changes, also when they stop, and back.
 */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vite-plus/test';
import { createApp } from '../src/api/app.js';
import { loadConfig } from '../src/config.js';
import { connect, runMigrations, type Database } from '../src/db/index.js';
import { hashToken, newToken } from '../src/lib/auth.js';
import { deleteLeftPeople } from '../src/services/leaving.js';
import { asSystem } from '../src/services/system-viewer.js';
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

const to = (version: number) =>
  migrateUpTo(url, config.migrationsDir, version, path.join(root, String(n++)));
const toThis = () => to(16);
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
/** Once the rest is done too: this version runs on the newest tables only. */
const signedIn = async () => {
  await runMigrations(url, config.migrationsDir);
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

describe('0017', () => {
  const NEW = {
    users: ['email_confirmed_at', 'email_used_at'],
    sign_in_codes: ['email', 'request_hash', 'short_hash', 'tries'],
  } as Record<string, string[]>;
  beforeEach(async () => {
    await toThis();
    await db.sql`insert into sign_in_codes (kind, user_id, code_hash, expires_at)
      values ('recovery', ${OLD.first}, 'x', now() + interval '1 hour')`;
  });
  /** Every row, without what 0017 adds */
  const without = async () =>
    JSON.parse(JSON.stringify(await allRows(db.sql)), (key, value) =>
      Object.values(NEW).flat().includes(key) && key !== 'email' ? undefined : value,
    );

  it('adds columns, with nobody’s address confirmed, and changes nothing else', async () => {
    const [before, had] = [await without(), await columns()];
    await to(17);
    const after = await without();
    for (const c of after.sign_in_codes) delete c.email;
    expect(after).toEqual(before);
    expect(
      (await columns()).filter(
        (c) =>
          !NEW[c.table_name]?.includes(c.column_name) ||
          (c.table_name === 'users' && c.column_name === 'email'),
      ),
    ).toEqual([...had]);
    const [u] =
      await db.sql`select count(email_confirmed_at)::int + count(email_used_at)::int as n from users`;
    expect(u!.n).toBe(0);
    expect(await signedIn()).toBe(200);
  });

  it('changes nothing when it stops at its end, and goes through the next time', async () => {
    const [before, had, count] = [await allRows(db.sql), await columns(), await applied()];
    const broken = path.join(root, 'broken-17');
    cpSync(config.migrationsDir, broken, { recursive: true });
    const file = path.join(broken, '0017_email_sign_in.sql');
    writeFileSync(file, `${readFileSync(file, 'utf8')}\n--> statement-breakpoint\nSELECT 1 / 0;`);
    await expect(runMigrations(url, broken)).rejects.toThrow();
    expect(await allRows(db.sql)).toEqual(before);
    expect(await columns()).toEqual(had);
    expect(await applied()).toBe(count);
    await to(17);
    expect(await applied()).toBe(count + 1);
  });

  it('can be taken back, before the one before it, and done again', async () => {
    const [before, had, count] = [await allRows(db.sql), await columns(), await applied()];
    await to(17);
    await db.sql`insert into sign_in_codes (kind, user_id, email, code_hash, request_hash, short_hash, expires_at)
      values ('email', ${OLD.first}, 'x', 'y', 'z', 'z', now() + interval '1 hour')`;
    await db.sql`update users set email_confirmed_at = now(), email_used_at = now()`;
    await db.sql`insert into settings (key, value) values ('passwords', '"off"')`;
    await expect(undo('0016.sql')).rejects.toThrow('0017');
    expect(await applied()).toBe(count + 1);
    await undo('0017.sql');
    // The code from the command line still works, and passwords do again.
    expect(await allRows(db.sql)).toEqual(before);
    expect(await columns()).toEqual(had);
    expect(await applied()).toBe(count);
    await undo('0016.sql');
    expect(await applied()).toBe(count - 1);
    await to(17);
    expect(await applied()).toBe(count + 1);
    expect(await signedIn()).toBe(200);
  });
});

describe('0018', () => {
  const NEW = {
    users: ['deleting_at', 'helped_at', 'removed_at'],
    sessions: ['help_seen_at', 'proven_at'],
    sign_in_codes: ['mailed', 'name', 'session_id'],
    source_files: ['removed_for'],
  } as Record<string, string[]>;
  beforeEach(async () => {
    await to(17);
    await db.sql`insert into sign_in_codes (kind, user_id, code_hash, expires_at)
      values ('recovery', ${OLD.first}, 'x', now() + interval '1 hour')`;
    await db.sql`insert into source_files (path, size_bytes, mtime_ms, status) values ('/a', 1, 1, 'removed')`;
  });

  it('adds empty columns and an empty table, and changes nothing else', async () => {
    const [before, had] = [await allRows(db.sql), await columns()];
    await to(18);
    const { removed_folders: folders, ...after } = await allRows(db.sql);
    expect(folders).toEqual([]);
    let added = 0;
    for (const [table, names] of Object.entries(NEW))
      for (const row of after[table] as Record<string, unknown>[])
        for (const name of names) {
          expect(row[name], `${table}.${name}`).toBe(name === 'mailed' ? false : null);
          delete row[name];
          added++;
        }
    expect(added).toBeGreaterThan(6);
    expect(after).toEqual(before);
    expect(
      (await columns()).filter(
        (c) => c.table_name !== 'removed_folders' && !NEW[c.table_name]?.includes(c.column_name),
      ),
    ).toEqual([...had]);
    expect(await signedIn()).toBe(200);
  });

  it('changes nothing when it stops at its end, and goes through the next time', async () => {
    const [before, had, count] = [await allRows(db.sql), await columns(), await applied()];
    const broken = path.join(root, 'broken-18');
    cpSync(config.migrationsDir, broken, { recursive: true });
    const file = path.join(broken, '0018_people.sql');
    writeFileSync(file, `${readFileSync(file, 'utf8')}\n--> statement-breakpoint\nSELECT 1 / 0;`);
    await expect(runMigrations(url, broken)).rejects.toThrow();
    expect(await allRows(db.sql)).toEqual(before);
    expect(await columns()).toEqual(had);
    expect(await applied()).toBe(count);
    await to(18);
    expect(await applied()).toBe(count + 1);
  });

  it('can be taken back, before the one before it, and done again', async () => {
    const [before, had, count] = [await allRows(db.sql), await columns(), await applied()];
    await to(18);
    await db.sql`insert into sign_in_codes (kind, name, code_hash, expires_at)
      values ('invitation', 'Pip', 'y', now() + interval '7 days')`;
    await db.sql`insert into users (name, email, password_hash, removed_at) values ('Pip', 'pip@example.test', 'x', now())`;
    // The previous image knows nothing about removal and still tries to start a session.
    await expect(db.sql`insert into sessions (user_id, token_hash)
      select id, 'old-server' from users where removed_at is not null`).rejects.toMatchObject({
      code: '23514',
    });
    await expect(undo('0017.sql')).rejects.toThrow('0018');
    // Not while someone is removed: an older version would let them in.
    await expect(undo('0018.sql')).rejects.toThrow('Bring them back first');
    expect(await applied()).toBe(count + 1);
    await db.sql`delete from users where removed_at is not null`;
    await undo('0018.sql');
    expect(await allRows(db.sql)).toEqual(before);
    expect(await columns()).toEqual(had);
    expect(await applied()).toBe(count);
    await undo('0017.sql');
    expect(await applied()).toBe(count - 1);
    await to(18);
    expect(await applied()).toBe(count + 1);
    expect(await signedIn()).toBe(200);
  });

  it('doesn’t let whoever runs the server be removed', async () => {
    await to(18);
    await expect(db.sql`update users set removed_at = now() where role = 'owner'`).rejects.toThrow(
      'users_owner_stays_check',
    );
  });
});

describe('0019', () => {
  beforeEach(() => to(18));

  it('leaves every shelf someone’s own, and changes nothing else', async () => {
    const [before, had] = [await allRows(db.sql), await columns()];
    await to(19);
    const after = await allRows(db.sql);
    expect(after.shelves!.length).toBeGreaterThan(1);
    for (const s of after.shelves as Record<string, unknown>[]) {
      expect(s.made_by).toBeNull();
      expect(s.user_id).toBe(OLD.first);
      delete s.made_by;
    }
    expect(after).toEqual(before);
    const own = { table_name: 'shelves', column_name: 'user_id' };
    expect((await columns()).filter((c) => c.column_name !== 'made_by')).toEqual(
      had.map((c) =>
        c.table_name === own.table_name && c.column_name === own.column_name
          ? { ...own, is_nullable: 'YES' }
          : c,
      ),
    );
    await expect(
      db.sql`update shelves set made_by = user_id where user_id is not null`,
    ).rejects.toThrow('shelves_one_library_check');
    expect(await signedIn()).toBe(200);
  });

  it('changes nothing when it stops at its end, and goes through the next time', async () => {
    const [before, had, count] = [await allRows(db.sql), await columns(), await applied()];
    const broken = path.join(root, 'broken-19');
    cpSync(config.migrationsDir, broken, { recursive: true });
    const file = path.join(broken, '0019_shared_shelves.sql');
    writeFileSync(file, `${readFileSync(file, 'utf8')}\n--> statement-breakpoint\nSELECT 1 / 0;`);
    await expect(runMigrations(url, broken)).rejects.toThrow();
    expect(await allRows(db.sql)).toEqual(before);
    expect(await columns()).toEqual(had);
    expect(await applied()).toBe(count);
    await to(19);
    expect(await applied()).toBe(count + 1);
  });

  it('works with what an older version asks, which doesn’t find the shared shelves', async () => {
    await to(19);
    const [s] = await db.sql<{ id: string }[]>`
      insert into shelves (made_by, name) values (${OLD.first}, 'For everyone') returning id`;
    await db.sql`insert into shelf_books (shelf_id, book_id) values (${s!.id}, ${OLD.whale})`;
    // (Its questions, as they were in 0.8.0.)
    const names = await db.sql`
      select s.name from shelves s where (s.user_id = ${OLD.first}::uuid) order by lower(s.name)`;
    expect(names.map((r) => r.name)).toEqual(['Empty', 'Sea stories']);
    await db.sql`insert into shelves (user_id, name) values (${OLD.first}::uuid, 'New')`;
    expect(
      await db.sql`select 1 from shelves s where s.id = ${s!.id}::uuid and (s.user_id = ${OLD.first}::uuid)`,
    ).toHaveLength(0);
  });

  it('can be taken back, before the one before it, and done again', async () => {
    const [before, had, count] = [await allRows(db.sql), await columns(), await applied()];
    await to(19);
    // One whose maker is here, and one whose maker is gone: each becomes someone's own.
    await db.sql`insert into shelves (made_by, name) values (${OLD.later}, 'Theirs'), (null, 'Left behind')`;
    await expect(undo('0018.sql')).rejects.toThrow('0019');
    expect(await applied()).toBe(count + 1);
    await undo('0019.sql');
    expect(
      await db.sql`select name, user_id from shelves where name in ('Theirs', 'Left behind') order by name`,
    ).toEqual([
      { name: 'Left behind', user_id: OLD.first },
      { name: 'Theirs', user_id: OLD.later },
    ]);
    await db.sql`delete from shelves where name in ('Theirs', 'Left behind')`;
    expect(await allRows(db.sql)).toEqual(before);
    expect(await columns()).toEqual(had);
    expect(await applied()).toBe(count);
    await undo('0018.sql');
    expect(await applied()).toBe(count - 1);
    await to(19);
    expect(await applied()).toBe(count + 1);
    expect(await signedIn()).toBe(200);
  });

  it('taken back, gives what a removed person made to whoever runs the server, so that it outlives them', async () => {
    await to(19);
    const [pip] = await db.sql<{ id: string }[]>`
      insert into users (name, email, password_hash, removed_at)
      values ('Pip', 'pip@example.test', 'x', now() - interval '20 days') returning id`;
    const [s] = await db.sql<{ id: string }[]>`
      insert into shelves (made_by, name) values (${pip!.id}, 'For everyone') returning id`;
    await db.sql`insert into shelf_books (shelf_id, book_id) values (${s!.id}, ${OLD.whale})`;
    await db.sql`insert into shelves (user_id, name) values (${pip!.id}, 'Pip’s own')`;
    await undo('0019.sql');
    // The older version then finishes: ten days later it deletes what is left of them. (That code is as it was.)
    await db.sql`update users set removed_at = now() - interval '31 days' where id = ${pip!.id}`;
    const old = { sql: db.sql, config: { ...config, libraryDir: path.join(root, 'library') } };
    expect(await deleteLeftPeople(asSystem(old, 'repairs'))).toBe(1);
    expect(await db.sql`select 1 from users where id = ${pip!.id}`).toHaveLength(0);
    expect(await db.sql`select user_id, name from shelves where id = ${s!.id}`).toEqual([
      { user_id: OLD.first, name: 'For everyone' },
    ]);
    expect(await db.sql`select book_id from shelf_books where shelf_id = ${s!.id}`).toEqual([
      { book_id: OLD.whale },
    ]);
    expect(await db.sql`select 1 from shelves where name = 'Pip’s own'`).toHaveLength(0);
  });
});
