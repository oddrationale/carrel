/**
 * Migration 0014, which gives the library its owners: on a library as it was before, on an empty server, and
 * on one where nobody can be given anything.
 */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vite-plus/test';
import { loadConfig } from '../src/config.js';
import { connect, runMigrations, type Database } from '../src/db/index.js';
import { bookDetail, libraryHome } from '../src/services/books.js';
import { listShelves } from '../src/services/catalog.js';
import { forPerson } from '../src/services/context.js';
import { personById } from '../src/services/people.js';
import { getProgress } from '../src/services/progress.js';
import { DEFAULT_SETTINGS, getSettings } from '../src/services/settings.js';
import { getDeck, studyStats } from '../src/services/study.js';
import { allRows, fillOldLibrary, migrateUpTo, migrationsUpTo, OLD } from './old-library.js';
import { IN_A_TEST } from './people.js';

const DB = 'carrel_owners_test';
const config = loadConfig({});
let admin: postgres.Sql;
let db: Database;
let root: string;
let url: string;
let n = 0;
/** This version's migrations up to 0014: what came after has tests of its own. */
let migrations: string;

beforeAll(() => {
  admin = postgres(inject('dbUrl'), { max: 1, onnotice: () => {} });
  root = mkdtempSync(path.join(tmpdir(), 'carrel-owners-'));
  migrations = path.join(root, 'to 0014');
  migrationsUpTo(config.migrationsDir, 14, migrations);
  const u = new URL(inject('dbUrl'));
  u.pathname = `/${DB}`;
  url = u.toString();
});

/** A server as version 0013 left it, empty. */
beforeEach(async () => {
  await db?.close();
  await admin.unsafe(`drop database if exists ${DB} with (force)`);
  await admin.unsafe(`create database ${DB}`);
  await migrateUpTo(url, config.migrationsDir, 13, path.join(root, String(n++)));
  db = connect(url, { max: 2 });
});

afterAll(async () => {
  await db?.close();
  await admin.unsafe(`drop database if exists ${DB} with (force)`);
  await admin.end();
  rmSync(root, { recursive: true, force: true });
});

/** The columns the migration adds. */
const NEW: Record<string, string[]> = {
  users: ['role'],
  books: ['owner_id', 'shared_at'],
  editions: ['added_by', 'shared_at', 'hidden_at'],
  progress: ['user_id'],
  shelves: ['user_id'],
  needs_look: ['user_id'],
  sources: ['user_id'],
};

describe('migration 0014', () => {
  it('gives everything to the first account, and changes nothing else', async () => {
    const { sql } = db;
    await fillOldLibrary(sql);
    const before = await allRows(sql);
    for (const [table, rows] of Object.entries(before))
      if (!['oauth_codes', 'oauth_tokens', 'removed_objects'].includes(table))
        expect(rows.length, `${table} in the old library`).toBeGreaterThan(0);

    await runMigrations(url, migrations);

    const {
      user_books: choices,
      user_settings: settings,
      ...rest
    } = await allRows(sql, (t) => NEW[t] ?? []);
    expect(rest).toEqual(before);
    expect(choices).toEqual([
      {
        user_id: OLD.first,
        book_id: OLD.whale,
        preferred_ebook_id: null,
        preferred_audiobook_id: OLD.narrated,
      },
      {
        user_id: OLD.first,
        book_id: OLD.island,
        preferred_ebook_id: OLD.islandEbook,
        preferred_audiobook_id: null,
      },
    ]);
    expect(settings).toMatchObject([
      { user_id: OLD.first, key: 'newCardsPerDay', value: 30 },
      { user_id: OLD.first, key: 'theme', value: 'dark' },
    ]);

    const whose = async (table: string, column: string) =>
      (await sql.unsafe(`select distinct ${column} as x from ${table}`)).map((r) => r.x);
    for (const [table, column] of [
      ['books', 'owner_id'],
      ['progress', 'user_id'],
      ['shelves', 'user_id'],
      ['needs_look', 'user_id'],
      ['sources', 'user_id'],
    ] as const)
      expect(await whose(table, column), table).toEqual([OLD.first]);
    for (const [table, column] of [
      ['books', 'shared_at'],
      ['editions', 'added_by'],
      ['editions', 'shared_at'],
      ['editions', 'hidden_at'],
    ] as const)
      expect(await whose(table, column), `${table}.${column}`).toEqual([null]);
    expect(await sql`select id, role from users order by role desc`).toEqual([
      { id: OLD.first, role: 'owner' },
      { id: OLD.later, role: 'member' },
    ]);
    await expect(
      sql`update users set role = 'owner' where id = ${OLD.later}::uuid`,
    ).rejects.toThrow('users_owner_idx');
  });

  it('leaves the first account with what it had, and the other with nothing', async () => {
    await fillOldLibrary(db.sql);
    await runMigrations(url, config.migrationsDir);
    const app = { sql: db.sql, config };
    const first = forPerson(app, (await personById(app, OLD.first))!, IN_A_TEST);
    const later = forPerson(app, (await personById(app, OLD.later))!, IN_A_TEST);

    const book = await bookDetail(first, OLD.whale);
    expect(book.editions).toHaveLength(3);
    expect(book.preferred).toEqual({ ebook: OLD.ebook, audiobook: OLD.narrated });
    expect(book.editions.filter((e) => e.preferred).map((e) => e.id)).toEqual([OLD.narrated]);
    expect(book.reading).toMatchObject({ fraction: 0.31, device: 'Phone' });
    expect(book.deck.id).toBe(OLD.deck);
    expect(book.readAlong).toBeTruthy();
    expect(book.shelves.map((s) => s.name)).toEqual(['Sea stories']);
    expect(await getProgress(first, OLD.audiobook)).toMatchObject({ fraction: 0.5 });
    expect(await getSettings(first)).toEqual({ newCardsPerDay: 30, theme: 'dark' });
    expect((await getDeck(first, OLD.deck)).cards).toHaveLength(5);
    const stats = await studyStats(first, new Date(Date.UTC(2026, 9, 12)));
    expect(stats.reviews30d).toBe(2);
    expect(await libraryHome(first)).toMatchObject({ total: 2, trashCount: 1, needsLookCount: 2 });

    expect(await libraryHome(later)).toEqual({
      formats: [],
      hasProgress: false,
      hasSeries: false,
      hasOtherPeople: true,
      continue: [],
      recentlyAdded: [],
      total: 0,
      needsLookCount: 0,
      trashCount: 0,
      ownCount: 0,
      sharing: [],
    });
    expect(await listShelves(later)).toEqual([]);
    expect(await getSettings(later)).toEqual(DEFAULT_SETTINGS);
    await expect(bookDetail(later, OLD.whale)).rejects.toThrow('not found');
  });

  it('changes nothing when it stops halfway, and goes through the next time', async () => {
    const { sql } = db;
    await fillOldLibrary(sql);
    const before = await allRows(sql);
    // The same migration, with something that fails once everything has been given to the first account.
    const broken = path.join(root, `broken ${n++}`);
    cpSync(migrations, broken, { recursive: true });
    const file = path.join(broken, '0014_owners.sql');
    const [start, end, ...more] = readFileSync(file, 'utf8').split('-- 6. ');
    expect(more).toEqual([]);
    writeFileSync(file, `${start}SELECT 1 / 0;--> statement-breakpoint\n-- 6. ${end}`);
    await expect(runMigrations(url, broken)).rejects.toThrow();

    expect(await allRows(sql)).toEqual(before);
    expect(
      await sql`select table_name, column_name from information_schema.columns where table_schema = 'public'
        and (table_name in ('user_books', 'user_settings') or column_name in ('role', 'owner_id', 'added_by'))`,
    ).toEqual([]);
    expect(await sql`select count(*)::int as n from drizzle.__drizzle_migrations`).toEqual([
      { n: 14 },
    ]);

    await runMigrations(url, migrations);
    expect(await sql`select distinct owner_id from books`).toEqual([{ owner_id: OLD.first }]);
    expect(await sql`select count(*)::int as n from drizzle.__drizzle_migrations`).toEqual([
      { n: 15 },
    ]);
  });

  it('works on a new server, and on one with an account and no books', async () => {
    await runMigrations(url, config.migrationsDir);
    expect(await db.sql`select * from users`).toEqual([]);
    await db.sql`insert into users (name, email, password_hash) values ('Ada', 'ada@example.test', 'x')`;
    expect(await db.sql`select role from users`).toEqual([{ role: 'member' }]);
    await expect(
      db.sql`insert into books (title, sort_title, norm_title, folder, cover_color)
        values ('Whose?', 'Whose?', 'whose', 'x', '#333')`,
    ).rejects.toThrow('owner_id');
  });

  it.each([
    [
      'a book',
      `insert into books (title, sort_title, norm_title, folder, cover_color) values ('A', 'A', 'a', 'x', '#333')`,
    ],
    ['a shelf', `insert into shelves (name) values ('A')`],
    ['a source folder', `insert into sources (path, label) values ('.', 'A')`],
    [
      'something that needs a look',
      `insert into needs_look (kind, title, reason, source_label) values ('unreadable', 'A', 'B', 'C')`,
    ],
  ])('stops when there is %s but no account, and changes nothing', async (_what, insert) => {
    await db.sql.unsafe(insert);
    const before = await allRows(db.sql);
    await expect(runMigrations(url, config.migrationsDir)).rejects.toThrow(
      /no account, so Carrel can't tell whose they are\. Nothing was changed/,
    );
    expect(await allRows(db.sql)).toEqual(before);
    expect(await db.sql`select count(*)::int as n from drizzle.__drizzle_migrations`).toEqual([
      { n: 14 },
    ]);
    // With one, it goes through.
    await db.sql`insert into users (name, email, password_hash) values ('Ada', 'ada@example.test', 'x')`;
    await runMigrations(url, config.migrationsDir);
    expect(await db.sql`select role from users`).toEqual([{ role: 'owner' }]);
  });
});
