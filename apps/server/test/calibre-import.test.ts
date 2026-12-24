/** Importing a Calibre folder: PDFs with unreadable details, Calibre's cover, and volumes of a series. */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vite-plus/test';
import { loadConfig } from '../src/config.js';
import { connect, runMigrations, type Database } from '../src/db/index.js';
import type { AppCtx } from '../src/services/context.js';
import { addAccount, system } from './people.js';
import { measureCovers } from '../src/worker/import.js';
import { runScan } from '../src/worker/index.js';

const DB = 'carrel_calibre_test';
let admin: postgres.Sql;
let db: Database;
let ctx: AppCtx;
let root: string;

async function pdf(pages: number, title?: string): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage();
  if (title) doc.setTitle(title);
  doc.setCreationDate(new Date('2006-06-11T17:27:00Z'));
  // A date no PDF should have, as some converters write it.
  const text = Buffer.from(await doc.save({ useObjectStreams: false })).toString('latin1');
  expect(text).toContain('D:20060611172700Z');
  return Buffer.from(text.replace('D:20060611172700Z', '2006/06/11 17:27'), 'latin1');
}

function calibre(title: string, file: Buffer, id: number) {
  const dir = path.join(root, 'sources', 'A. Cook', `${title.replace(/:/g, '_')} (${id})`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'book.pdf'), file);
  writeFileSync(
    path.join(dir, 'metadata.opf'),
    `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="2.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf"><dc:title>${title}</dc:title><dc:creator opf:role="aut">A. Cook</dc:creator></metadata></package>`,
  );
  return dir;
}

const books = () => ctx.sql<{ title: string; cover_path: string | null; folder: string }[]>`
  select title, cover_path, folder from books order by title`;

beforeAll(async () => {
  const dbUrl = inject('dbUrl');
  admin = postgres(dbUrl, { max: 1, onnotice: () => {} });
  await admin.unsafe(`drop database if exists ${DB} with (force)`);
  await admin.unsafe(`create database ${DB}`);
  const url = new URL(dbUrl);
  url.pathname = `/${DB}`;
  root = mkdtempSync(path.join(tmpdir(), 'carrel-calibre-test-'));
  mkdirSync(path.join(root, 'sources'));
  const config = {
    ...loadConfig({}),
    databaseUrl: url.toString(),
    libraryDir: path.join(root, 'library'),
    sourcesDir: path.join(root, 'sources'),
  };
  await runMigrations(config.databaseUrl, config.migrationsDir);
  db = connect(config.databaseUrl, { max: 2 });
  ctx = { sql: db.sql, config };
  await ctx.sql`insert into sources (user_id, path, label) values (${await addAccount(ctx, 'Ishmael')}::uuid, '.', 'Books')`;
});

afterAll(async () => {
  await db?.close();
  await admin?.unsafe(`drop database if exists ${DB} with (force)`);
  await admin?.end();
  if (root) rmSync(root, { recursive: true, force: true });
});

describe('Calibre folders', () => {
  let oak = '';
  it('imports PDFs whose own details can’t be read, one book per volume', async () => {
    oak = calibre('Trail Food: Oak Edition', await pdf(2, 'Trail Food'), 1);
    calibre('Trail Food: Delta Edition', await pdf(3, 'Trail Food'), 2);
    expect(await runScan(system(ctx), null, null)).toMatchObject({ imported: 2, unreadable: 0 });
    expect((await books()).map((b) => b.title)).toEqual([
      'Trail Food: Delta Edition',
      'Trail Food: Oak Edition',
    ]);
    const pages = await ctx.sql<{ page_count: number }[]>`select page_count from editions`;
    expect(pages.map((p) => p.page_count).sort((a, b) => a - b)).toEqual([2, 3]);
    expect(await ctx.sql`select 1 from needs_look`).toHaveLength(0);
  });

  it('adds Calibre’s cover, also when it turns up later', async () => {
    const jpg = path.join(oak, 'cover.jpg');
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=c=green:s=400x600',
      '-frames:v',
      '1',
      jpg,
    ]);
    expect(await runScan(system(ctx), null, null)).toMatchObject({ imported: 0, skipped: 2 });
    const b = (await books())[1]!;
    expect(b.cover_path).toBe('cover.jpg');
    expect(existsSync(path.join(ctx.config.libraryDir, b.folder, 'cover.jpg'))).toBe(true);
    expect((await books())[0]!.cover_path).toBeNull();

    // With nothing left to do, a scan doesn't take the files one at a time.
    const begin = vi.spyOn(ctx.sql, 'begin');
    expect(await runScan(system(ctx), null, null)).toMatchObject({ imported: 0, skipped: 2 });
    expect(begin).not.toHaveBeenCalled();
    begin.mockRestore();

    // Its shape is kept, and measured later for covers saved before Carrel did that.
    const aspect = async () =>
      (await ctx.sql`select cover_aspect from books where cover_path is not null`)[0]!.cover_aspect;
    const imported = await aspect();
    expect(imported).toBeCloseTo(400 / 600, 2);
    await ctx.sql`update books set cover_aspect = null`;
    expect(await measureCovers(system(ctx))).toBe(1);
    expect(await aspect()).toBe(imported);
    expect(await measureCovers(system(ctx))).toBe(0);
  });

  it('tries a file again once it has changed', async () => {
    const file = path.join(oak, 'book.pdf');
    await ctx.sql`delete from books`;
    expect(await runScan(system(ctx), null, null)).toMatchObject({ imported: 0, skipped: 2 });
    utimesSync(file, new Date(), new Date());
    expect(await runScan(system(ctx), null, null)).toMatchObject({ imported: 1, skipped: 1 });
  });
});
