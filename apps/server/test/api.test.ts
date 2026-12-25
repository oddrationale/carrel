/**
 * API smoke test against a real Postgres: setup, login, import (EPUB + MP3 folder, linked into one book),
 * library, search in text, file ranges, progress, cards, review (Again = 10 min) and undo.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vite-plus/test';
import { strToU8, zipSync } from 'fflate';
import {
  API_LEVEL,
  MIN_APP_API_LEVEL,
  PASSAGE_BOOK_PAGE_SIZE,
  SearchResult,
  BookLettersResponse,
  BooksResponse,
  bookListLetter,
} from '@carrel/shared';
import { loadConfig } from '../src/config.js';
import { connect, type Database } from '../src/db/index.js';
import { createApp } from '../src/api/app.js';
import type { AppCtx } from '../src/services/context.js';
import { ownDatabase } from './database.js';
import { system } from './people.js';
import { runScan } from '../src/worker/index.js';
import { emptyOldTrash } from '../src/services/trash.js';
import { runBackup } from '../src/services/backups.js';

const own = ownDatabase('api');

function makeEpub(file: string, opts: { title: string; author: string; paragraphs: string[] }) {
  const chapter = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>c1</title></head><body>
<h2 id="c1">Chapter 1. Loomings</h2>
${opts.paragraphs.map((p) => `<p>${p}</p>`).join('\n')}
</body></html>`;
  const nav = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body>
<nav epub:type="toc"><ol><li><a href="c1.xhtml#c1">Chapter 1. Loomings</a></li></ol></nav></body></html>`;
  const opf = `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="id">urn:uuid:0b3c8e0a-1111-2222-3333-444455556666</dc:identifier>
<dc:title>${opts.title}</dc:title>
<dc:creator id="a1">${opts.author}</dc:creator>
<meta refines="#a1" property="role" scheme="marc:relators">aut</meta>
<dc:language>en</dc:language>
<dc:date>1851</dc:date>
</metadata>
<manifest>
<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
<item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/>
</manifest>
<spine><itemref idref="c1"/></spine>
</package>`;
  const zip = zipSync({
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8(
      '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
    ),
    'OEBPS/content.opf': strToU8(opf),
    'OEBPS/nav.xhtml': strToU8(nav),
    'OEBPS/c1.xhtml': strToU8(chapter),
  });
  writeFileSync(file, zip);
}

function makeMp3(file: string, title: string) {
  execFileSync('ffmpeg', [
    '-y',
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:duration=2',
    '-ac',
    '1',
    '-b:a',
    '32k',
    '-metadata',
    'album=Moby Dick, or The Whale',
    '-metadata',
    'artist=Herman Melville',
    '-metadata',
    `title=${title}`,
    file,
  ]);
}

let db: Database;
let app: ReturnType<typeof createApp>;
let ctx: AppCtx;
let root: string;
let token = '';

async function call(
  method: string,
  url: string,
  body?: unknown,
  headers: Record<string, string> = {},
) {
  const res = await app.request(url, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json: any = undefined;
  try {
    json = JSON.parse(text);
  } catch {
    /* binary */
  }
  return { status: res.status, json, text, headers: res.headers };
}

beforeAll(async () => {
  await own.create();
  root = mkdtempSync(path.join(tmpdir(), 'carrel-test-'));
  const sources = path.join(root, 'sources');
  mkdirSync(path.join(sources, 'ebooks'), { recursive: true });
  mkdirSync(path.join(sources, 'audiobooks', 'Moby-Dick'), { recursive: true });
  mkdirSync(path.join(sources, 'more'), { recursive: true });
  makeEpub(path.join(sources, 'ebooks', 'moby.epub'), {
    title: 'Moby Dick; Or, The Whale',
    author: 'Herman Melville',
    paragraphs: [
      'Call me Ishmael. Some years ago—never mind how long precisely—having little or no money in my purse.',
      'It is a way I have of driving off the spleen and regulating the circulation.',
      'Whenever I find myself growing grim about the mouth; whenever it is a damp, drizzly November in my soul.',
      'Down the rabbit-hole went the whale, and the harpooneer after it.',
    ],
  });
  makeMp3(path.join(sources, 'audiobooks', 'Moby-Dick', '01.mp3'), 'Chapter 1: Loomings');
  makeMp3(path.join(sources, 'audiobooks', 'Moby-Dick', '02.mp3'), 'Chapter 2: The Carpet-Bag');
  // identical copy -> "Needs a look" duplicate
  copyFileSync(
    path.join(sources, 'ebooks', 'moby.epub'),
    path.join(sources, 'more', 'moby-copy.epub'),
  );
  // unreadable
  writeFileSync(path.join(sources, 'more', 'broken.epub'), 'not a zip');

  const config = {
    ...loadConfig({}),
    databaseUrl: own.url,
    libraryDir: path.join(root, 'library'),
    sourcesDir: sources,
    webDir: path.join(root, 'web'),
    readerDir: path.join(root, 'no-reader'),
    backupDir: path.join(root, 'backups'),
    autoSource: true,
  };
  mkdirSync(path.join(config.webDir, 'assets'), { recursive: true });
  writeFileSync(path.join(config.webDir, 'index.html'), '<title>Test library</title>');
  writeFileSync(path.join(config.webDir, 'assets', 'app.js'), 'console.log("test");\n'.repeat(200));
  db = connect(own.url, { max: 4 });
  ctx = { sql: db.sql, config };
  app = createApp(ctx);
});

afterAll(async () => {
  await db?.close();
  await own.drop();
  if (root) rmSync(root, { recursive: true, force: true });
});

describe('API smoke test', () => {
  let bookId = '';
  let ebookId = '';
  let audioId = '';
  let cardId = '';

  it('reports health and first-run status', async () => {
    expect((await call('GET', '/healthz')).json).toEqual({ ok: true });
    const s = await call('GET', '/api/v1/status');
    expect(s.json).toMatchObject({ setupNeeded: true, serverName: 'Carrel' });
    expect(Date.parse(s.json.startedAt)).toBeLessThanOrEqual(Date.now());
    expect((await call('GET', '/api/v1/status')).json.startedAt).toBe(s.json.startedAt);
    expect((await call('GET', '/api/v1/library/home')).status).toBe(401);
  });

  it('creates the owner, refuses a second setup, and signs in', async () => {
    const short = await call('POST', '/api/v1/setup', {
      name: 'Owner',
      email: 'o@example.com',
      password: 'short',
    });
    expect(short.status).toBe(400);
    expect(short.json.error.code).toBe('invalid_request');
    const r = await call('POST', '/api/v1/setup', {
      name: 'Owner',
      email: 'o@example.com',
      password: 'a-long-password',
      code: ctx.setupCode,
    });
    expect(r.status).toBe(200);
    expect(r.headers.get('set-cookie')).toContain('carrel_session=');
    expect(
      (
        await call('POST', '/api/v1/setup', {
          name: 'X',
          email: 'x@example.com',
          password: 'a-long-password',
        })
      ).status,
    ).toBe(409);
    const bad = await call('POST', '/api/v1/auth/login', {
      email: 'o@example.com',
      password: 'wrong-password',
    });
    expect(bad.status).toBe(401);
    const login = await call('POST', '/api/v1/auth/login', {
      email: 'O@example.com',
      password: 'a-long-password',
      kind: 'device',
      deviceName: 'test',
    });
    expect(login.status).toBe(200);
    token = login.json.token;
    expect((await call('GET', '/api/v1/me')).json.user.email).toBe('o@example.com');
  });

  it('imports the sources folder and links the ebook and audiobook into one book', async () => {
    const sources = await call('GET', '/api/v1/sources');
    expect(sources.json).toHaveLength(1); // added automatically at setup
    await runScan(system(ctx), null, sources.json[0].id);
    const home = await call('GET', '/api/v1/library/home');
    expect(home.json.total).toBe(1);
    expect(home.json.hasOtherPeople).toBe(false);
    const b = home.json.recentlyAdded[0];
    expect(b).toMatchObject({
      hasEbook: true,
      hasAudiobook: true,
      authors: [{ name: 'Herman Melville' }],
    });
    bookId = b.id;
    const d = await call('GET', `/api/v1/books/${bookId}`);
    expect(d.json.editions).toHaveLength(2);
    ebookId = d.json.editions.find((e: any) => e.kind === 'ebook').id;
    audioId = d.json.editions.find((e: any) => e.kind === 'audiobook').id;
    expect(d.json.deck.id).toBeTruthy();
    const needs = await call('GET', '/api/v1/needs-a-look');
    const kinds = needs.json.items.map((n: any) => n.kind).sort();
    expect(kinds).toEqual(['duplicate', 'unreadable']);
    expect(home.json.needsLookCount).toBe(2);
    // rescan is a no-op
    const again = await runScan(system(ctx), null, null);
    expect(again.imported).toBe(0);
  });

  it('searches titles and the text', async () => {
    const s = await call('GET', `/api/v1/search?q=${encodeURIComponent('rabbit-hole')}`);
    expect(s.json.passages.length).toBeGreaterThan(0);
    expect(s.json.passages[0].snippet).toContain('<mark>');
    expect(s.json.passages[0]).toMatchObject({
      bookId,
      editionId: ebookId,
      chapterLabel: 'Chapter 1. Loomings',
      para: 4,
    });
    const t = await call('GET', '/api/v1/search?q=moby');
    expect(t.json.books[0].id).toBe(bookId);
  });

  it('serves files with ranges and ETags', async () => {
    const ed = await call('GET', `/api/v1/editions/${ebookId}`);
    const fileUrl = ed.json.files[0].url;
    const saved = token;
    token = '';
    for (const url of [fileUrl, `${fileUrl}?t=${saved}`])
      expect((await call('GET', url)).status).toBe(401);
    token = saved;
    const part = await call('GET', fileUrl, undefined, {
      range: 'bytes=0-9',
      'accept-encoding': 'gzip',
    });
    expect(part.status).toBe(206);
    expect(part.headers.has('content-encoding')).toBe(false);
    expect(part.headers.get('content-range')).toMatch(/^bytes 0-9\/\d+$/);
    const etag = part.headers.get('etag')!;
    expect((await call('GET', fileUrl, undefined, { 'if-none-match': etag })).status).toBe(304);
    const audio = await call('GET', `/api/v1/editions/${audioId}/audio`);
    expect(audio.json.tracks).toHaveLength(2);
    expect(audio.json.chapters[1]).toMatchObject({ title: 'Chapter 2: The Carpet-Bag' });
    expect(audio.json.tracks[1].startMs).toBeGreaterThan(1500);
    expect((await call('GET', `/api/v1/editions/${ebookId}/toc`)).json.items[0].label).toBe(
      'Chapter 1. Loomings',
    );

    const [book] = await db.sql<
      { folder: string }[]
    >`select folder from books where id = ${bookId}`;
    if (!book) throw new Error('Test book was not imported');
    // SVG is a text format. The cover still uses byte ranges and the original representation.
    const cover =
      '<svg xmlns="http://www.w3.org/2000/svg">' +
      '<rect width="20" height="20"/>'.repeat(120) +
      '</svg>';
    writeFileSync(path.join(ctx.config.libraryDir, book.folder, 'test-cover.svg'), cover);
    await db.sql`update books set cover_path = 'test-cover.svg' where id = ${bookId}`;
    for (const url of [fileUrl, audio.json.tracks[0].url, `/api/v1/books/${bookId}/cover`]) {
      const identity = await app.request(url, { headers: { authorization: `Bearer ${token}` } });
      const body = Buffer.from(await identity.arrayBuffer());
      const headers = { authorization: `Bearer ${token}`, 'accept-encoding': 'gzip' };
      const whole = await app.request(url, { headers });
      expect(whole.status).toBe(200);
      expect(whole.headers.has('content-encoding')).toBe(false);
      expect(whole.headers.get('etag')).toBe(identity.headers.get('etag'));
      expect(Buffer.from(await whole.arrayBuffer())).toEqual(body);
      const range = await app.request(url, { headers: { ...headers, range: 'bytes=1-10' } });
      expect(range.status).toBe(206);
      expect(range.headers.has('content-encoding')).toBe(false);
      expect(Buffer.from(await range.arrayBuffer())).toEqual(body.subarray(1, 11));
      const unchanged = await app.request(url, {
        headers: { ...headers, 'if-none-match': whole.headers.get('etag')! },
      });
      expect(unchanged.status).toBe(304);
      expect(unchanged.body).toBeNull();
    }
  });

  it('compresses JSON and web assets and keeps conditional and byte-range requests working', async () => {
    const headers = { authorization: `Bearer ${token}`, 'accept-encoding': 'gzip' };
    for (const url of ['/api/v1/library/home', '/', '/assets/app.js']) {
      const identity = await app.request(url, {
        headers: { ...headers, 'accept-encoding': 'gzip;q=0' },
      });
      const body = Buffer.from(await identity.arrayBuffer());
      const compressed = await app.request(url, { headers });
      expect(compressed.status).toBe(200);
      expect(compressed.headers.get('content-encoding')).toBe('gzip');
      expect(compressed.headers.get('vary')).toContain('Accept-Encoding');
      expect(identity.headers.get('vary')).toContain('Accept-Encoding');
      expect(compressed.headers.has('content-length')).toBe(false);
      expect(gunzipSync(Buffer.from(await compressed.arrayBuffer()))).toEqual(body);

      const etag = compressed.headers.get('etag');
      if (!etag) continue;
      expect(etag).toBe(identity.headers.get('etag'));
      const unchanged = await app.request(url, { headers: { ...headers, 'if-none-match': etag } });
      expect(unchanged.status).toBe(304);
      expect(unchanged.headers.get('vary')).toContain('Accept-Encoding');
      expect(unchanged.headers.get('etag')).toBe(etag);
      expect(unchanged.body).toBeNull();
      const range = await app.request(url, { headers: { ...headers, range: 'bytes=0-9' } });
      expect(range.status).toBe(206);
      expect(range.headers.has('content-encoding')).toBe(false);
      expect(Buffer.from(await range.arrayBuffer())).toEqual(body.subarray(0, 10));
    }
  });

  it('sends the first library event immediately with compression offered', async () => {
    const response = await app.request('/api/v1/events', {
      headers: { authorization: `Bearer ${token}`, 'accept-encoding': 'gzip' },
    });
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    expect(response.headers.has('content-encoding')).toBe(false);
    const reader = response.body!.getReader();
    try {
      const { value } = await reader.read();
      expect(new TextDecoder().decode(value)).toContain('event: hello');
    } finally {
      await reader.cancel();
    }
  });

  it('keeps reading and listening places with last-writer-wins and a jump hint', async () => {
    const put = (id: string, fraction: number, at: string, extra = {}) =>
      call('PUT', `/api/v1/progress/${id}`, {
        locator: { editionId: id, fraction, ...extra },
        fraction,
        label: 'Chapter 1',
        clientUpdatedAt: at,
      });
    const start = { href: 'OEBPS/c1.xhtml', para: 1 };
    expect((await put(ebookId, 0.2, '2026-01-01T10:00:00Z', start)).json.fraction).toBe(0.2);
    expect((await put(ebookId, 0.1, '2026-01-01T09:00:00Z')).json.fraction).toBe(0.2); // stale write ignored
    expect((await call('GET', `/api/v1/progress/${ebookId}`)).json.fraction).toBe(0.2);
    expect((await call('GET', `/api/v1/progress/${audioId}`)).json).toBeNull();
    // Hold the first insert open while an earlier place also tries to insert.
    let earlier!: ReturnType<typeof put>;
    await ctx.sql.begin(async (tx) => {
      await tx`insert into progress (user_id, edition_id, locator, fraction, label, updated_at)
        values ((select id from users where role = 'owner'), ${audioId}::uuid,
          ${tx.json({ editionId: audioId, audioMs: 3200 })}, 0.8, 'Chapter 1',
          '2026-01-01T10:05:00Z')`;
      earlier = put(audioId, 0.25, '2026-01-01T10:02:00Z', { audioMs: 1000 });
      await vi.waitFor(
        async () => {
          expect(
            await tx`select 1 from pg_stat_activity a where pg_backend_pid() = any(pg_blocking_pids(a.pid))`,
          ).toHaveLength(1);
        },
        { timeout: 10_000 },
      );
    });
    expect((await earlier).json).toMatchObject({ fraction: 0.8, locator: { audioMs: 3200 } });
    const d = await call('GET', `/api/v1/books/${bookId}`);
    expect(d.json.reading.fraction).toBe(0.2);
    expect(d.json.listening.fraction).toBe(0.8);
    expect(d.json.jump).toMatchObject({
      from: 'audiobook',
      to: 'ebook',
      locator: { editionId: ebookId, fraction: 0.8 },
      // (“Whenever I find myself growing grim”; the heading counts as one.)
      place: { editionId: ebookId, href: 'OEBPS/c1.xhtml', para: 3 },
    });
    // Older apps open `locator`, and with a file they would open the chapter's start.
    expect(d.json.jump.locator).not.toHaveProperty('href');
    expect(d.json.progress.kind).toBe('audiobook');
  });

  it('takes a place by when they moved there, whoever’s clock is wrong, and only for them', async () => {
    const clean = () => ctx.sql`delete from progress where edition_id = ${ebookId}::uuid`;
    const before = await ctx.sql`select * from progress where edition_id = ${ebookId}::uuid`;
    const ago = (seconds: number, clock = 0) =>
      new Date(Date.now() + (clock - seconds) * 1000).toISOString();
    const put = (fraction: number, extra: object) =>
      call('PUT', `/api/v1/progress/${ebookId}`, {
        locator: { editionId: ebookId, fraction },
        fraction,
        label: '',
        ...extra,
      });
    await clean();
    // Every answer tells the time, for places that are sent later and for wrong clocks.
    const { headers } = await put(0.3, { clientUpdatedAt: ago(30) });
    expect(Math.abs(Number(headers.get('Carrel-Time')) - Date.now())).toBeLessThan(5000);
    expect((await put(0.4, { clientUpdatedAt: ago(20) })).json.fraction).toBe(0.4);
    // Reached before that, and sent only now.
    expect((await put(0.2, { clientUpdatedAt: ago(25) })).json.fraction).toBe(0.4);
    // An app with a fast clock that doesn't know can't be ahead of everyone for an hour.
    expect((await put(0.5, { clientUpdatedAt: ago(0, 3600) })).json.fraction).toBe(0.5);
    expect((await put(0.6, { clientUpdatedAt: ago(0) })).json.fraction).toBe(0.6);
    // Nor can a place from before the server looked at that.
    await ctx.sql`update progress set updated_at = now() + interval '1 day', server_updated_at = now() - interval '1 minute' where edition_id = ${ebookId}::uuid`;
    expect((await put(0.7, { clientUpdatedAt: ago(1) })).json.fraction).toBe(0.7);

    const theirs = await put(0.9, {
      clientUpdatedAt: ago(0),
      userId: '00000000-0000-4000-8000-000000000000',
    });
    expect([theirs.status, theirs.json.error.code]).toEqual([409, 'other_person']);
    const [me] = await ctx.sql<{ id: string }[]>`select id from users where role = 'owner'`;
    expect((await put(0.8, { clientUpdatedAt: ago(0), userId: me!.id })).json.fraction).toBe(0.8);
    await clean();
    for (const row of before) await ctx.sql`insert into progress ${ctx.sql(row)}`;
  });

  it('lists the books opened last first', async () => {
    const [o] = await ctx.sql<{ id: string }[]>`
      insert into books (owner_id, title, sort_title, norm_title, folder, cover_color)
      values ((select id from users where role = 'owner'), 'Newer, never opened', 'Newer, never opened', 'newer never opened', 'x', '#123456') returning id`;
    const ids = async (sort: string) =>
      (await call('GET', `/api/v1/books?sort=${sort}`)).json.items.map((b: any) => b.id);
    expect((await ids('added'))[0]).toBe(o!.id);
    expect((await ids('opened'))[0]).toBe(bookId);
    await ctx.sql`delete from books where id = ${o!.id}::uuid`;
  });

  it('makes cards, reviews with FSRS (Again = 10 min) and undoes', async () => {
    const c = await call('POST', '/api/v1/cards', {
      bookId,
      question: 'Who narrates?',
      answer: 'Ishmael',
    });
    expect(c.status).toBe(200);
    cardId = c.json.id;
    const next = await call('GET', '/api/v1/review/next');
    expect(next.json.item.card.id).toBe(cardId);
    expect(next.json.item.intervals.again).toBe('10 min');
    const r = await call('POST', `/api/v1/review/${cardId}`, { rating: 'again', durationMs: 1200 });
    expect(r.json).toEqual({ next: null, remaining: 0, review: expect.any(Object) });
    expect(r.json.review).toMatchObject({ id: expect.any(String), undone: false });
    const deck = await call('GET', `/api/v1/decks/${c.json.deckId}`);
    const card = deck.json.cards[0];
    expect(card.state).toBe('learning');
    expect(new Date(card.due).getTime() - new Date(card.lastReview).getTime()).toBe(10 * 60_000);
    const summary = await call('GET', '/api/v1/study/summary');
    expect(summary.json.soon).toMatchObject({ count: 1, inLabel: '10 minutes' });
    const done = await call('GET', '/api/v1/review/next');
    expect(done.json.done).toEqual({ firstTry: 0, total: 1, again: 1 });
    // edit survives undo
    await call('PATCH', `/api/v1/cards/${cardId}`, { answer: 'Ishmael (the narrator)' });
    const undo = await call('POST', '/api/v1/review/undo', { reviewId: r.json.review.id, cardId });
    expect(undo.json.card).toMatchObject({
      id: cardId,
      state: 'new',
      answer: 'Ishmael (the narrator)',
    });
    expect((await call('GET', '/api/v1/review/next')).json.remaining).toBe(1);
    const stats = await call('GET', '/api/v1/study/stats');
    expect(stats.json.forecast).toHaveLength(14);
    expect(stats.json.reviewsToday).toBe(0);
    expect(stats.json).toMatchObject({ retention30d: 0, retentionSamples: 0 });
  });

  it('respects the new-cards-a-day limit and settings rules', async () => {
    const s = await call('PATCH', '/api/v1/settings', { newCardsPerDay: 10 });
    expect(s.json).toEqual({ newCardsPerDay: 10, theme: 'system' });
    for (let i = 0; i < 12; i++)
      await call('POST', '/api/v1/cards', { bookId, question: `Q${i}`, answer: `A${i}` });
    expect((await call('GET', '/api/v1/review/next')).json.remaining).toBe(10);
  });

  it('serves the OpenAPI document and shelves', async () => {
    const o = await call('GET', '/api/openapi.json');
    expect(Object.keys(o.json.paths)).toContain('/api/v1/review/{cardId}');
    const shelf = await call('POST', '/api/v1/shelves', { name: 'Sea stories' });
    await call('POST', `/api/v1/shelves/${shelf.json.id}/books`, { bookId });
    expect((await call('GET', `/api/v1/books?shelf=${shelf.json.id}`)).json.total).toBe(1);
    expect((await call('GET', '/')).status).toBe(200); // web not built: placeholder page, no crash
  });

  it('backs up the database on request and serves the file', async () => {
    const queued = await call('POST', '/api/v1/backups');
    expect(queued.json).toMatchObject({ kind: 'manual', status: 'queued', uploaded: false });
    // A second request while one is waiting returns the same backup.
    expect((await call('POST', '/api/v1/backups')).json.id).toBe(queued.json.id);
    const done = await runBackup(system(ctx), queued.json.id);
    expect(done).toMatchObject({ status: 'done', uploaded: false });
    expect(done.sizeBytes).toBeGreaterThan(1000);
    const list = await call('GET', '/api/v1/backups');
    expect(list.json).toMatchObject({
      schedule: '0 3 * * *',
      offsite: false,
      keepDaily: 7,
      keepWeekly: 4,
    });
    expect(list.json.items[0].downloadUrl).toBe(`/api/v1/backups/${done.id}/download`);
    const file = await call('GET', list.json.items[0].downloadUrl);
    expect(file.status).toBe(200);
    expect(file.headers.get('content-disposition')).toContain('.dump');
    expect(file.text.startsWith('PGDMP')).toBe(true);
    expect((await call('GET', `/api/v1/backups/${crypto.randomUUID()}/download`)).status).toBe(404);
  });

  it('moves a book to the trash and restores it with its places, cards and shelves', async () => {
    const before = await call('GET', `/api/v1/books/${bookId}`);
    expect(before.json.shelves).toHaveLength(1);
    expect(before.json.deck.total).toBeGreaterThan(0);
    expect(before.json.reading).toBeTruthy();
    const dueBefore = (await call('GET', '/api/v1/review/next')).json.remaining;
    expect(dueBefore).toBeGreaterThan(0);

    expect((await call('DELETE', `/api/v1/books/${bookId}`)).json).toEqual({ ok: true });
    const home = await call('GET', '/api/v1/library/home');
    expect(home.json).toMatchObject({ total: 0, trashCount: 1, needsLookCount: 1 });
    expect((await call('GET', '/api/v1/books')).json.total).toBe(0);
    expect((await call('GET', `/api/v1/books/${bookId}`)).status).toBe(404);
    expect((await call('PATCH', `/api/v1/books/${bookId}`, { title: 'X' })).status).toBe(404);
    const found = await call('GET', `/api/v1/search?q=${encodeURIComponent('rabbit-hole')}`);
    expect(found.json).toMatchObject({ books: [], passages: [] });
    expect((await call('GET', '/api/v1/shelves')).json.items[0].bookCount).toBe(0);
    expect((await call('GET', '/api/v1/authors')).json.items).toEqual([]);
    expect((await call('GET', '/api/v1/decks')).json.items).toEqual([]);
    expect((await call('GET', '/api/v1/review/next')).json.remaining).toBe(0);
    // The scan neither imports it again nor flags its source files.
    expect((await runScan(system(ctx), null, null)).imported).toBe(0);

    const trash = await call('GET', '/api/v1/trash');
    expect(trash.json.days).toBe(30);
    expect(trash.json.items).toHaveLength(1);
    const item = trash.json.items[0];
    expect(item).toMatchObject({ id: bookId, title: before.json.title });
    expect(Date.parse(item.deleteAfter) - Date.parse(item.trashedAt)).toBe(30 * 86_400_000);

    expect((await call('POST', `/api/v1/trash/${bookId}/restore`)).json).toEqual({ ok: true });
    expect((await call('POST', `/api/v1/trash/${bookId}/restore`)).status).toBe(404);
    const back = await call('GET', `/api/v1/books/${bookId}`);
    expect(back.json.shelves).toEqual(before.json.shelves);
    expect(back.json.deck).toEqual(before.json.deck);
    expect(back.json.reading).toEqual(before.json.reading);
    expect(back.json.editions).toHaveLength(2);
    expect((await call('GET', '/api/v1/library/home')).json).toMatchObject({
      total: 1,
      trashCount: 0,
    });
    expect((await call('GET', '/api/v1/review/next')).json.remaining).toBe(dueBefore);
  });

  it('tells its API level, and stops only apps that say they are too old', async () => {
    const get = (url: string, level?: string) =>
      app.request(url, {
        headers: { Authorization: `Bearer ${token}`, ...(level && { 'Carrel-Api-Level': level }) },
      });
    const status = await get('/api/v1/status', '0');
    expect(await status.json()).toMatchObject({
      apiLevel: API_LEVEL,
      minAppApiLevel: MIN_APP_API_LEVEL,
    });
    for (const level of ['1', String(MIN_APP_API_LEVEL - 1)]) {
      const old = await get('/api/v1/settings', level);
      expect([old.status, ((await old.json()) as any).error.code]).toEqual([426, 'app_too_old']);
    }
    // The oldest app it takes, today's, a newer one, scripts and links without a level, and nonsense all get through.
    const taken = [MIN_APP_API_LEVEL, API_LEVEL, API_LEVEL + 5].map(String);
    for (const level of [...taken, undefined, 'x']) {
      const r = await get('/api/v1/settings', level);
      expect([level, r.status, r.headers.get('Carrel-Api-Level')]).toEqual([
        level,
        200,
        String(API_LEVEL),
      ]);
    }
    expect((await get('/api/v1/nope')).headers.get('Carrel-Api-Level')).toBe(String(API_LEVEL));
    // Also when it refuses a request before anything else has looked at it.
    const large = await app.request('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Length': '20000' },
      body: 'x'.repeat(20_000),
    });
    expect([large.status, large.headers.get('Carrel-Api-Level')]).toEqual([413, String(API_LEVEL)]);
  });

  it('stops an addition that hasn’t started, and nothing else', async () => {
    const add = async (kind: string, status: string) =>
      (
        await ctx.sql<{ id: string }[]>`
          insert into jobs (kind, status, label) values (${kind}, ${status}, 'x') returning id`
      )[0]!.id;
    const cancel = async (id: string) => call('POST', `/api/v1/jobs/${id}/cancel`);
    const ids = [
      await add('import', 'queued'),
      await add('import', 'running'),
      await add('scan', 'running'),
    ];
    expect((await cancel(ids[0]!)).json.status).toBe('cancelled');
    expect((await cancel(ids[1]!)).status).toBe(409);
    expect((await cancel(ids[2]!)).status).toBe(400);
    await ctx.sql`delete from jobs where id = any(${ids}::uuid[])`;
  });

  it('refuses to trash a book with a job in progress', async () => {
    const [job] = await ctx.sql<{ id: string }[]>`
      insert into jobs (kind, status, label, book_id) values ('import', 'running', 'Adding files', ${bookId}::uuid)
      returning id`;
    const r = await call('DELETE', `/api/v1/books/${bookId}`);
    expect(r.status).toBe(409);
    expect(r.json.error.code).toBe('job_in_progress');
    await ctx.sql`delete from jobs where id = ${job!.id}::uuid`;
  });

  it('deletes a book in the trash for good without re-importing it', async () => {
    const [b] = await ctx.sql<
      { folder: string }[]
    >`select folder from books where id = ${bookId}::uuid`;
    const folder = path.join(ctx.config.libraryDir, b!.folder);
    expect(existsSync(folder)).toBe(true);
    expect((await call('DELETE', `/api/v1/trash/${bookId}`)).status).toBe(404); // not in the trash
    await call('DELETE', `/api/v1/books/${bookId}`);
    expect((await call('DELETE', `/api/v1/trash/${bookId}`)).json).toEqual({ ok: true });
    expect(existsSync(folder)).toBe(false);
    expect((await call('GET', '/api/v1/trash')).json.items).toEqual([]);
    await runScan(system(ctx), null, null);
    expect((await call('GET', '/api/v1/library/home')).json).toMatchObject({
      total: 0,
      trashCount: 0,
    });
  });

  it('empties books that have been in the trash too long', async () => {
    // A book of its own, trashed 31 days ago, and one trashed today.
    const mk = async (title: string, daysAgo: number) => {
      const [row] = await ctx.sql<{ id: string }[]>`
        insert into books (owner_id, title, sort_title, norm_title, folder, cover_color, deleted_at)
        values ((select id from users where role = 'owner'), ${title}, ${title}, ${title.toLowerCase()}, ${'Test/' + title}, '#333',
          now() - make_interval(days => ${daysAgo})) returning id`;
      return row!.id;
    };
    const old = await mk('Old', 31);
    const recent = await mk('Recent', 1);
    expect(await emptyOldTrash(system(ctx))).toBe(1);
    const ids = (await call('GET', '/api/v1/trash')).json.items.map((i: any) => i.id);
    expect(ids).toEqual([recent]);
    expect(ids).not.toContain(old);
    expect((await call('DELETE', '/api/v1/trash')).json).toEqual({ ok: true, deleted: 1 });
  });

  it('pages passage books and keeps exact counts for every matching book', async () => {
    await ctx.sql`
      with made as (
        insert into books (owner_id, title, sort_title, norm_title, folder, cover_color)
        select (select id from users where role = 'owner'), 'Fixture ' || i, 'Fixture ' || i,
               'fixture ' || i, 'Test/Fixture/' || i, '#333'
        from generate_series(1, 23) i returning id, title
      ), ebooks as (
        insert into editions (book_id, kind, format, title, content_hash)
        select id, 'ebook', 'epub', title, id::text from made returning id, title
      )
      insert into text_segments (edition_id, spine_index, spine_href, para, chapter_label, text)
      select e.id, 0, 'chapter.xhtml', p, 'Chapter', 'A spectroscope in an invented story.'
      from ebooks e, generate_series(1, 100 + substring(e.title from '[0-9]+$')::int) p`;
    const url = '/api/v1/search?q=spectroscope&limit=4';
    const legacy = SearchResult.parse((await call('GET', url)).json);
    const first = SearchResult.parse((await call('GET', url + '&passageBooksOffset=0')).json);
    const next = SearchResult.parse(
      (await call('GET', url + `&passageBooksOffset=${PASSAGE_BOOK_PAGE_SIZE}`)).json,
    );
    expect(legacy.passageBooks).toBeUndefined();
    expect(first.passages).toEqual(legacy.passages);
    expect(next.passages).toEqual(legacy.passages);
    expect(first.passageTotalsByBook).toEqual(legacy.passageTotalsByBook);
    expect(next.passageTotalsByBook).toEqual(legacy.passageTotalsByBook);
    expect(first.passageTotalsByBook.reduce((sum, book) => sum + book.total, 0)).toBe(2576);
    expect(first.passageBooks).toHaveLength(PASSAGE_BOOK_PAGE_SIZE);
    expect(first.passageBooks?.[0]?.id).toBe(first.passages[0]?.bookId);
    expect(next.passageBooks).toHaveLength(3);
    expect(new Set([...first.passageBooks!, ...next.passageBooks!].map((b) => b.id))).toEqual(
      new Set(legacy.passageTotalsByBook.map((b) => b.bookId)),
    );
  });

  it('lists every book matching a search once, including title matches past the preview', async () => {
    await ctx.sql`
      with made as (
        insert into books (owner_id, title, sort_title, norm_title, folder, cover_color)
        select (select id from users where role = 'owner'), title, title, lower(title), 'Test/' || title, '#333'
        from (
          select 'Seaglass ' || i as title from generate_series(1, 35) i
          union all select 'Coastlines'
        ) b returning id, title
      ), editions_added as (
        insert into editions (book_id, kind, format, title, content_hash)
        select id, 'ebook', 'epub', title, id::text from made where title in ('Coastlines', 'Seaglass 5')
        returning id
      )
      insert into text_segments (edition_id, spine_index, spine_href, para, chapter_label, text)
      select id, 0, 'chapter.xhtml', 1, 'Chapter', 'The seaglass stood out.'
      from editions_added`;
    const query = '/api/v1/library/search-books?q=seaglass&limit=24';
    const first = (await call('GET', query)).json;
    const next = (await call('GET', `${query}&offset=24`)).json;
    const preview = (await call('GET', '/api/v1/search?q=seaglass')).json;
    expect(preview.books).toHaveLength(20);
    expect(first.total).toBe(36);
    expect(first.items[0].title).toBe('Coastlines');
    expect(first.items).toHaveLength(24);
    expect(next.items).toHaveLength(12);
    expect(new Set([...first.items, ...next.items].map((book) => book.id)).size).toBe(36);
  });

  it('indexes letters at the same offsets as the sorted, filtered book list', async () => {
    await ctx.sql`
      with made as (
        insert into books (owner_id, title, sort_title, norm_title, folder, cover_color)
        select (select id from users where role = 'owner'), title || ' Letter fixture', title,
               lower(title), 'Test/Letters/' || title, '#333'
        from (values ('The Épaves'), ('23 Windows'), ('A Window'), ('Ápples')) b(title)
        returning id, sort_title
      ), named as (
        insert into authors (name, sort_name, norm_name)
        values ('Tess Sparrow', 'Sparrow, Tess', 'test sparrow'),
               ('Pat Öak', 'Oak, Pat', 'test oak'),
               ('N. Åström', 'Astrom, N.', 'test astrom')
        returning id, name
      )
      insert into book_authors (book_id, author_id)
      select made.id, named.id from made join named on named.name = case made.sort_title
        when 'Ápples' then 'Pat Öak' when 'The Épaves' then 'Tess Sparrow' when 'A Window' then 'N. Åström' end`;

    for (const sort of ['title', 'author', 'added', 'opened'] as const) {
      const params = new URLSearchParams({ q: 'Letter fixture', sort, whose: 'mine' }).toString();
      const match = BooksResponse.parse((await call('GET', `/api/v1/books?${params}`)).json);
      const index = BookLettersResponse.parse(
        (await call('GET', `/api/v1/library/letters?${params}`)).json,
      );
      expect(index.total).toBe(4);
      expect(index.hasSharedBy).toBe(false);
      if (sort !== 'author' && sort !== 'title') {
        expect(index.letters).toEqual([]);
        continue;
      }
      const letters = match.items.map((b) => bookListLetter(sort, b.sortTitle, b.authors[0]?.name));
      expect(index.letters.map((l) => l.letter)).toEqual([...new Set(letters)]);
      for (const { letter, offset, count } of index.letters) {
        expect(offset).toBe(letters.indexOf(letter));
        expect(count).toBe(letters.filter((l) => l === letter).length);
        const page = BooksResponse.parse(
          (await call('GET', `/api/v1/books?${params}&limit=1&offset=${offset}`)).json,
        );
        expect(page.items[0]?.id).toBe(match.items[offset]?.id);
      }
    }
  });
});
