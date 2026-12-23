/**
 * API smoke test against a real Postgres: setup, login, import (EPUB + MP3 folder, linked into one book),
 * library, search in text, file ranges, progress, cards, review (Again = 10 min) and undo.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vite-plus/test';
import { strToU8, zipSync } from 'fflate';
import { loadConfig } from '../src/config.js';
import { connect, runMigrations, type Database } from '../src/db/index.js';
import { createApp } from '../src/api/app.js';
import type { Ctx } from '../src/services/context.js';
import { runScan } from '../src/worker/index.js';
import { emptyOldTrash } from '../src/services/trash.js';
import { runBackup } from '../src/services/backups.js';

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
let ctx: Ctx;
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
  const dbUrl = inject('dbUrl');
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
    databaseUrl: dbUrl,
    libraryDir: path.join(root, 'library'),
    sourcesDir: sources,
    webDir: path.join(root, 'no-web'),
    readerDir: path.join(root, 'no-reader'),
    backupDir: path.join(root, 'backups'),
    autoSource: true,
  };
  await runMigrations(dbUrl, config.migrationsDir);
  db = connect(dbUrl, { max: 4 });
  ctx = { sql: db.sql, config };
  app = createApp(ctx);
});

afterAll(async () => {
  await db?.close();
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
    await runScan(ctx, null, sources.json[0].id);
    const home = await call('GET', '/api/v1/library/home');
    expect(home.json.total).toBe(1);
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
    const again = await runScan(ctx, null, null);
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

  it('serves files with ranges, ETags and ?t= tokens', async () => {
    const ed = await call('GET', `/api/v1/editions/${ebookId}`);
    const fileUrl = ed.json.files[0].url;
    const saved = token;
    token = '';
    expect((await call('GET', fileUrl)).status).toBe(401);
    const part = await call('GET', `${fileUrl}?t=${saved}`, undefined, { range: 'bytes=0-9' });
    token = saved;
    expect(part.status).toBe(206);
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
  });

  it('keeps reading and listening places with last-writer-wins and a jump hint', async () => {
    const put = (id: string, fraction: number, at: string, extra = {}) =>
      call('PUT', `/api/v1/progress/${id}`, {
        locator: { editionId: id, fraction, ...extra },
        fraction,
        label: 'Chapter 1',
        clientUpdatedAt: at,
      });
    expect((await put(ebookId, 0.2, '2026-01-01T10:00:00Z')).json.fraction).toBe(0.2);
    expect((await put(ebookId, 0.1, '2026-01-01T09:00:00Z')).json.fraction).toBe(0.2); // stale write ignored
    expect((await call('GET', `/api/v1/progress/${ebookId}`)).json.fraction).toBe(0.2);
    expect((await call('GET', `/api/v1/progress/${audioId}`)).json).toBeNull();
    await put(audioId, 0.8, '2026-01-01T10:05:00Z', { audioMs: 3200 });
    const d = await call('GET', `/api/v1/books/${bookId}`);
    expect(d.json.reading.fraction).toBe(0.2);
    expect(d.json.listening.fraction).toBe(0.8);
    expect(d.json.jump).toMatchObject({
      from: 'audiobook',
      to: 'ebook',
      locator: { editionId: ebookId, fraction: 0.8 },
    });
    expect(d.json.progress.kind).toBe('audiobook');
  });

  it('lists the books opened last first', async () => {
    const [o] = await ctx.sql<{ id: string }[]>`
      insert into books (title, sort_title, norm_title, folder, cover_color)
      values ('Newer, never opened', 'Newer, never opened', 'newer never opened', 'x', '#123456') returning id`;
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
    expect(r.json).toEqual({ next: null, remaining: 0 });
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
    const undo = await call('POST', '/api/v1/review/undo');
    expect(undo.json.card).toMatchObject({
      id: cardId,
      state: 'new',
      answer: 'Ishmael (the narrator)',
    });
    expect((await call('POST', '/api/v1/review/undo')).status).toBe(404);
    expect((await call('GET', '/api/v1/review/next')).json.remaining).toBe(1);
    const stats = await call('GET', '/api/v1/study/stats');
    expect(stats.json.forecast).toHaveLength(14);
    expect(stats.json.reviewsToday).toBe(0);
    expect(stats.json).toMatchObject({ retention30d: 0, retentionSamples: 0 });
  });

  it('respects the new-cards-a-day limit and settings rules', async () => {
    const s = await call('PATCH', '/api/v1/settings', {
      newCardsPerDay: 10,
      librarianName: 'Marian',
    });
    expect(s.json).toEqual({
      librarianName: 'Marian',
      aiEnabled: false,
      newCardsPerDay: 10,
      theme: 'system',
      monthlyLimitUsd: 10,
      openrouterKeySet: false,
      librarian: {
        available: false,
        on: false,
        keySet: false,
        model: 'anthropic/claude-sonnet-5.6',
        monthUsd: 0,
      },
    });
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
    const done = await runBackup(ctx, queued.json.id);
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
    expect((await runScan(ctx, null, null)).imported).toBe(0);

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

  it('answers the old narration endpoints of installed apps', async () => {
    await ctx.sql`insert into settings (key, value) values
      ('openrouterKey', ${ctx.sql.json({ box: {}, hint: 'sk-or-…0123' })}), ('aiEnabled', 'true'::jsonb)`;
    await ctx.sql`insert into ai_usage (kind, model, cost_usd) values ('narration', 'm', 1.5)`;
    const s = (await call('GET', '/api/v1/settings')).json;
    expect(s).toMatchObject({
      aiEnabled: false,
      openrouterKeySet: true,
      openrouterKeyHint: 'sk-or-…0123',
    });
    expect((await call('GET', '/api/v1/ai/spending')).json).toEqual({
      monthUsd: 1.5,
      limitUsd: 10,
      leftUsd: 8.5,
      running: [],
    });
    expect((await call('GET', '/api/v1/ai/voices')).json).toEqual({ groups: [] });
    expect((await call('POST', '/api/v1/ai/key/test')).json.ok).toBe(false);
    const id = crypto.randomUUID();
    for (const [method, url, body] of [
      ['PATCH', '/settings', { aiEnabled: true }],
      ['PUT', '/ai/key', { key: 'sk-or-v1-0123456789abcdef' }],
      ['POST', '/ai/voices/preview', { model: 'm', voice: 'v' }],
      [
        'POST',
        `/books/${bookId}/narration/estimate`,
        { ebookEditionId: id, model: 'm', voice: 'v' },
      ],
      ['POST', '/jobs/narration', { estimateId: id }],
      ['POST', `/jobs/${id}/approve-ceiling`, { ceilingUsd: 5 }],
    ] as const) {
      const r = await call(method, `/api/v1${url}`, body);
      expect([url, r.status, r.json.error.code]).toEqual([url, 410, 'narration_removed']);
    }
    expect((await call('DELETE', '/api/v1/ai/key')).status).toBe(200);
    expect((await call('GET', '/api/v1/settings')).json.openrouterKeySet).toBe(false);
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
      insert into jobs (kind, status, label, book_id) values ('narration', 'paused', 'Narrating', ${bookId}::uuid)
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
    await runScan(ctx, null, null);
    expect((await call('GET', '/api/v1/library/home')).json).toMatchObject({
      total: 0,
      trashCount: 0,
    });
  });

  it('empties books that have been in the trash too long', async () => {
    // A book of its own, trashed 31 days ago, and one trashed today.
    const mk = async (title: string, daysAgo: number) => {
      const [row] = await ctx.sql<{ id: string }[]>`
        insert into books (title, sort_title, norm_title, folder, cover_color, deleted_at)
        values (${title}, ${title}, ${title.toLowerCase()}, ${'Test/' + title}, '#333',
          now() - make_interval(days => ${daysAgo})) returning id`;
      return row!.id;
    };
    const old = await mk('Old', 31);
    const recent = await mk('Recent', 1);
    expect(await emptyOldTrash(ctx)).toBe(1);
    const ids = (await call('GET', '/api/v1/trash')).json.items.map((i: any) => i.id);
    expect(ids).toEqual([recent]);
    expect(ids).not.toContain(old);
    expect((await call('DELETE', '/api/v1/trash')).json).toEqual({ ok: true, deleted: 1 });
  });
});
