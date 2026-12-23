/**
 * Putting the library in order against a real Postgres: correcting audiobook details an older import got
 * wrong, moving books into the book they belong to and out again, and shelves.
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vite-plus/test';
import { loadConfig } from '../src/config.js';
import { connect, runMigrations, type Database } from '../src/db/index.js';
import { createApp } from '../src/api/app.js';
import { setBookAuthors } from '../src/services/catalog.js';
import type { AppCtx } from '../src/services/context.js';
import { system } from './people.js';
import { moveToBucket } from '../src/services/storage.js';
import { repairAudioDetails } from '../src/worker/repair-details.js';
import { FakeS3 } from './fake-s3.js';

const DB = 'carrel_organize_test';

let admin: postgres.Sql;
let db: Database;
let ctx: AppCtx;
let root: string;
let s3: FakeS3;
let app: ReturnType<typeof createApp>;
let token = '';

async function call(method: string, url: string, body?: unknown) {
  const res = await app.request(`/api/v1${url}`, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, json: (await res.json()) as any };
}
const book = async (id: string) => (await call('GET', `/books/${id}`)).json;

function m4b(file: string, tags: Record<string, string>) {
  mkdirSync(path.dirname(file), { recursive: true });
  execFileSync('ffmpeg', [
    ...'-y -v error -f lavfi -i sine=frequency=300:duration=1 -ac 1 -movflags use_metadata_tags'.split(
      ' ',
    ),
    ...Object.entries(tags).flatMap(([k, v]) => ['-metadata', `${k}=${v}`]),
    '-f',
    'mp4',
    file,
  ]);
}

interface Spec {
  title: string;
  authors: string[];
  kind?: 'audiobook' | 'ebook';
  narrators?: string[];
  tags?: Record<string, string>;
  cover?: boolean;
}

async function add(s: Spec) {
  const { sql } = ctx;
  const id = randomUUID();
  const kind = s.kind ?? 'audiobook';
  const folder = `A/${s.title.slice(0, 30).replace(/[^\w ]/g, '')} [${id}]`;
  const name = kind === 'audiobook' ? 'book.m4b' : 'book.pdf';
  const abs = path.join(ctx.config.libraryDir, folder, name);
  mkdirSync(path.dirname(abs), { recursive: true });
  if (s.tags) m4b(abs, s.tags);
  else writeFileSync(abs, id);
  if (s.cover) writeFileSync(path.join(path.dirname(abs), 'cover.jpg'), `cover of ${s.title}`);
  await sql`insert into books (id, owner_id, title, sort_title, norm_title, norm_author, folder, cover_color, cover_ink, year, cover_path, cover_sm_path, cover_aspect)
    values (${id}::uuid, (select id from users where role = 'owner'), ${s.title}, ${s.title}, ${s.title.toLowerCase()}, 'x', ${folder}, '#000', '#fff', 2010,
      ${s.cover ? 'cover.jpg' : null}, ${s.cover ? 'cover.jpg' : null}, ${s.cover ? 0.7 : null})`;
  // Names go in as the old import wrote them, which today's import wouldn't.
  await setBookAuthors(sql, id, s.authors);
  const [e] = await sql<{ id: string }[]>`
    insert into editions (book_id, kind, format, title, content_hash, narrators, provenance)
    values (${id}::uuid, ${kind}, ${kind === 'audiobook' ? 'm4b' : 'pdf'}, ${s.title}, ${randomUUID()}, ${s.narrators ?? []},
      '{"madeBy":"import"}'::jsonb) returning id`;
  const [f] = await sql<{ id: string }[]>`
    insert into files (edition_id, name, rel_path, size_bytes, mime, sha256)
    values (${e!.id}::uuid, ${name}, ${name}, ${statSync(abs).size}, 'audio/mp4',
      encode(sha256(${readFileSync(abs)}), 'hex')) returning id`;
  return { id, editionId: e!.id, fileId: f!.id, folder, abs };
}

beforeAll(async () => {
  const dbUrl = inject('dbUrl');
  admin = postgres(dbUrl, { max: 1, onnotice: () => {} });
  await admin.unsafe(`drop database if exists ${DB} with (force)`);
  await admin.unsafe(`create database ${DB}`);
  const url = new URL(dbUrl);
  url.pathname = `/${DB}`;
  root = mkdtempSync(path.join(tmpdir(), 'carrel-organize-'));
  s3 = new FakeS3();
  await s3.start();
  const config = {
    ...loadConfig({}),
    databaseUrl: url.toString(),
    libraryDir: path.join(root, 'library'),
    sourcesDir: path.join(root, 'sources'),
    libraryS3: s3.config(),
  };
  mkdirSync(config.sourcesDir, { recursive: true });
  await runMigrations(config.databaseUrl, config.migrationsDir);
  db = connect(config.databaseUrl, { max: 3 });
  ctx = { sql: db.sql, config };
  app = createApp(ctx);
  const owner = { email: 'owner@example.com', password: 'a-long-password' };
  await call('POST', '/setup', { name: 'Owner', code: ctx.setupCode, ...owner });
  token = (await call('POST', '/auth/login', { ...owner, kind: 'device', deviceName: 't' })).json
    .token;
});

beforeEach(async () => {
  await ctx.sql`delete from books`;
  await ctx.sql`delete from shelves`;
  await ctx.sql`delete from settings`;
});

afterAll(async () => {
  await db?.close();
  await admin?.unsafe(`drop database if exists ${DB} with (force)`);
  await admin?.end();
  s3?.server.close();
  if (root) rmSync(root, { recursive: true, force: true });
});

const AUDIBLE = { AUDIBLE_ASIN: 'B000000000' };

describe('correcting audiobook details', () => {
  it('fixes what the old import wrote, on disk and in the bucket, once', async () => {
    const two = await add({
      title: 'Two Oars',
      authors: ['Ben Stern Ada Prow'],
      narrators: ['Cy Hull, Di Mast'],
      tags: {
        album: 'Two Oars (Unabridged)',
        artist: 'Ada Prow, Ben Stern',
        composer: 'Cy Hull, Di Mast',
        ...AUDIBLE,
      },
    });
    const promo = 'https://m.example.com/x.mp4 |ad| A sailor must save the harbour.';
    const link = await add({
      title: promo,
      authors: ['Ada Prow'],
      tags: { album: promo, title: 'The Harbour', artist: 'Ada Prow', ...AUDIBLE },
    });
    expect((await moveToBucket(system(ctx), { settleMs: -1000 })).moved).toBe(2);
    const roles = await add({
      title: 'Old Songs',
      authors: ['Eve Keel - translator Homer'],
      narrators: ['the poet'],
      tags: {
        album: 'Old Songs',
        artist: 'Homer, Eve Keel - translator',
        composer: 'Fay Deck',
        description: 'Songs, read by the poet. With notes.',
        ...AUDIBLE,
      },
    });
    const edited = await add({
      title: 'Mine',
      authors: ['Ada Prow', 'Someone Else Entirely'],
      narrators: ['Cy Hull, Di Mast'],
      tags: { album: 'Mine', artist: 'Ada Prow, Ben Stern', composer: 'Cy Hull', ...AUDIBLE },
    });

    expect(await repairAudioDetails(system(ctx))).toBe(3);
    const names = (b: any) => b.authors.map((a: any) => a.name);
    const a = await book(two.id);
    expect(names(a)).toEqual(['Ada Prow', 'Ben Stern']);
    expect(a.editions[0].narrators).toEqual(['Cy Hull', 'Di Mast']);
    const [row] = await ctx.sql`select norm_author from books where id = ${two.id}::uuid`;
    expect(row!.norm_author).toBe('prow');
    const b = await book(link.id);
    expect([b.title, b.editions[0].title]).toEqual(['The Harbour', 'The Harbour']);
    const c = await book(roles.id);
    expect(names(c)).toEqual(['Homer']);
    expect(c.editions[0].narrators).toEqual(['Fay Deck']);
    // Changed since it was imported: left alone.
    const d = await book(edited.id);
    expect(names(d)).toEqual(['Ada Prow', 'Someone Else Entirely']);
    expect(d.editions[0].narrators).toEqual(['Cy Hull, Di Mast']);

    await ctx.sql`update editions set narrators = array['the poet'] where id = ${roles.editionId}::uuid`;
    expect(await repairAudioDetails(system(ctx))).toBe(0);
  });

  it('tries files it couldn’t read again at the next start', async () => {
    const a = await add({
      title: 'Later',
      authors: ['Ben Stern Ada Prow'],
      tags: { album: 'Later', artist: 'Ada Prow, Ben Stern', ...AUDIBLE },
    });
    const bytes = readFileSync(a.abs);
    writeFileSync(a.abs, 'not audio');
    expect(await repairAudioDetails(system(ctx))).toBe(0);
    writeFileSync(a.abs, bytes);
    expect(await repairAudioDetails(system(ctx))).toBe(1);
  });
});

describe('moving books into another book', () => {
  it('moves workbooks under Study, and one out again as it was', async () => {
    const main = await add({ title: 'Row Well', authors: ['Ada Prow'], cover: true });
    const w1 = await add({ title: 'Lesson 1', authors: ['Ben Stern'], kind: 'ebook', cover: true });
    const w2 = await add({ title: 'Lesson 2', authors: ['Ben Stern'], kind: 'ebook' });
    const shelf = (await call('POST', '/shelves', { name: 'Courses' })).json;
    await call('POST', `/shelves/${shelf.id}/books`, { bookId: w1.id });
    await call('POST', '/cards', { bookId: w1.id, question: 'Port?', answer: 'Left' });
    await call('POST', `/books/${w1.id}/derived`, {
      kind: 'summary',
      title: 'In short',
      format: 'markdown',
      body: 'Row.',
      sources: [w1.editionId],
      provenance: { madeBy: 'owner' },
    });

    const r = await call('POST', `/books/${main.id}/merge`, { bookIds: [w1.id, w2.id] });
    expect(r.status).toBe(200);
    expect(
      r.json.editions.map((e: any) => [e.title, e.kind, e.extent ?? 'full', !!e.wasBook]),
    ).toEqual([
      ['Lesson 1', 'ebook', 'companion', true],
      ['Lesson 2', 'ebook', 'companion', true],
      ['Row Well', 'audiobook', 'full', false],
    ]);
    // It is still an audiobook: a workbook isn't its ebook.
    expect([r.json.hasEbook, r.json.hasAudiobook]).toEqual([false, true]);
    expect(r.json.deck.total).toBe(1);
    expect(r.json.derived.map((d: any) => d.title)).toEqual(['In short']);
    expect(r.json.shelves).toEqual([]);
    expect((await call('GET', `/books/${w1.id}`)).status).toBe(404);
    const file = await app.request(`/api/v1/files/${w2.fileId}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(await file.text()).toBe(w2.id);
    expect(existsSync(path.dirname(w1.abs))).toBe(false);

    const out = await call('POST', `/editions/${w1.editionId}/separate`, {});
    expect(out.status).toBe(200);
    expect(out.json).toMatchObject({
      title: 'Lesson 1',
      year: 2010,
      coverAspect: 0.7,
      hasEbook: true,
    });
    expect(out.json.authors.map((a: any) => a.name)).toEqual(['Ben Stern']);
    expect(out.json.editions[0]).not.toHaveProperty('extent');
    expect(out.json.derived.map((d: any) => d.title)).toEqual(['In short']);
    const cover = await app.request(`/api/v1/books/${out.json.id}/cover`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(await cover.text()).toBe('cover of Lesson 1');
    const left = await book(main.id);
    expect(left.editions.map((e: any) => e.title)).toEqual(['Lesson 2', 'Row Well']);
    expect(left.derived).toEqual([]);
  });

  it('joins another format of the same book, shelves and all', async () => {
    const audio = await add({ title: 'Row Well', authors: ['Ada Prow'] });
    const pdf = await add({
      title: 'Row Well!',
      authors: ['Ada Prow'],
      kind: 'ebook',
      cover: true,
    });
    const shelf = (await call('POST', '/shelves', { name: 'Sport' })).json;
    await call('POST', `/shelves/${shelf.id}/books`, { bookId: pdf.id });
    const r = await call('POST', `/books/${audio.id}/merge`, { bookIds: [pdf.id], as: 'full' });
    expect(r.json).toMatchObject({ title: 'Row Well', hasEbook: true, hasAudiobook: true });
    expect(r.json.coverUrl).toBeTruthy();
    expect(r.json.shelves).toEqual([{ id: shelf.id, name: 'Sport' }]);
  });

  it('moves nothing when one of them can’t move', async () => {
    const main = await add({ title: 'Row Well', authors: ['Ada Prow'] });
    const w1 = await add({ title: 'Lesson 1', authors: ['Ben Stern'], kind: 'ebook' });
    const merge = (bookIds: string[]) => call('POST', `/books/${main.id}/merge`, { bookIds });
    expect((await merge([w1.id, main.id])).status).toBe(400);
    expect((await merge([w1.id, randomUUID()])).status).toBe(404);
    await ctx.sql`insert into jobs (kind, status, label, book_id) values ('import', 'running', 'x', ${w1.id}::uuid)`;
    expect((await merge([w1.id])).json.error.code).toBe('job_in_progress');
    expect((await book(w1.id)).title).toBe('Lesson 1');
    const only = await call('POST', `/editions/${main.editionId}/separate`, {});
    expect([only.status, only.json.error.code]).toEqual([409, 'last_edition']);
  });
});

describe('shelves', () => {
  it('renames one', async () => {
    const s = (await call('POST', '/shelves', { name: 'Sport' })).json;
    const r = await call('PATCH', `/shelves/${s.id}`, { name: ' Rowing ' });
    expect(r.json).toEqual({ id: s.id, name: 'Rowing', bookCount: 0 });
    expect((await call('PATCH', `/shelves/${s.id}`, { name: ' ' })).status).toBe(400);
    expect((await call('PATCH', `/shelves/${randomUUID()}`, { name: 'x' })).status).toBe(404);
  });
});
