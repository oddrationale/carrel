/** Importing a Calibre folder: PDFs with unreadable details, Calibre's cover, and volumes of a series. */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vite-plus/test';
import { loadConfig } from '../src/config.js';
import { connect, type Database } from '../src/db/index.js';
import type { AppCtx } from '../src/services/context.js';
import { ownDatabase } from './database.js';
import { addAccount, system } from './people.js';
import { runScan } from '../src/worker/index.js';

const own = ownDatabase('calibre');

let db: Database;
let ctx: AppCtx;
let root: string;

async function pdf(pages: number, title?: string): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage().drawText(`Page ${i + 1}`);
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

function artwork(file: string) {
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=c=green:s=400x600',
    '-frames:v',
    '1',
    file,
  ]);
}

const books = () => ctx.sql<
  { title: string; cover_path: string | null; cover_from: string | null; folder: string }[]
>`
  select title, cover_path, cover_from, folder from books order by title`;

beforeAll(async () => {
  await own.create();
  root = mkdtempSync(path.join(tmpdir(), 'carrel-calibre-test-'));
  mkdirSync(path.join(root, 'sources'));
  const config = {
    ...loadConfig({}),
    databaseUrl: own.url,
    libraryDir: path.join(root, 'library'),
    sourcesDir: path.join(root, 'sources'),
  };
  db = connect(config.databaseUrl, { max: 2 });
  ctx = { sql: db.sql, config };
  await ctx.sql`insert into sources (user_id, path, label) values (${await addAccount(ctx, 'Ishmael')}::uuid, '.', 'Books')`;
});

afterAll(async () => {
  await db?.close();
  await own.drop();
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
    artwork(jpg);
    expect(await runScan(system(ctx), null, null)).toMatchObject({ imported: 0, skipped: 2 });
    const b = (await books())[1]!;
    expect(b.cover_path).toBe('cover.jpg');
    expect(existsSync(path.join(ctx.config.libraryDir, b.folder, 'cover.jpg'))).toBe(true);
    expect(b.cover_from).toBe('ebook');
    expect((await books())[0]!.cover_from).toBe('pdf_page');

    // With nothing left to do, a scan doesn't take the files one at a time.
    const begin = vi.spyOn(ctx.sql, 'begin');
    expect(await runScan(system(ctx), null, null)).toMatchObject({ imported: 0, skipped: 2 });
    expect(begin).not.toHaveBeenCalled();
    begin.mockRestore();

    // Its shape is kept.
    const [{ cover_aspect: aspect } = {}] =
      await ctx.sql`select cover_aspect from books where cover_from = 'ebook'`;
    expect(aspect).toBeCloseTo(400 / 600, 2);
  });

  it('tries a file again once it has changed', async () => {
    const file = path.join(oak, 'book.pdf');
    await ctx.sql`delete from books`;
    expect(await runScan(system(ctx), null, null)).toMatchObject({ imported: 0, skipped: 2 });
    utimesSync(file, new Date(), new Date());
    expect(await runScan(system(ctx), null, null)).toMatchObject({ imported: 1, skipped: 1 });
  });

  it('takes artwork from a Calibre copy of a PDF already in the library', async () => {
    const bytes = await pdf(1, 'Cloud Atlas Worksheet');
    writeFileSync(path.join(root, 'sources', 'worksheet.pdf'), bytes);
    expect(await runScan(system(ctx), null, null)).toMatchObject({ imported: 1 });
    expect((await books()).find((b) => b.title === 'Cloud Atlas Worksheet')?.cover_from).toBe(
      'pdf_page',
    );

    const folder = calibre('Cloud Atlas Worksheet', bytes, 3);
    artwork(path.join(folder, 'cover.jpg'));
    expect(await runScan(system(ctx), null, null)).toMatchObject({ imported: 0, duplicate: 1 });
    const matches = (await books()).filter((b) => b.title === 'Cloud Atlas Worksheet');
    expect(matches).toHaveLength(1);
    expect(matches[0]?.cover_from).toBe('ebook');
  });
});
