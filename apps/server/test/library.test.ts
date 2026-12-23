/**
 * The library model against a real Postgres: uploads, adding an edition and chapter audio, replacing
 * a chapter (read-along, transcript and place move to the new timeline), choosing the edition that
 * opens, derived content with versions, transcript search, and removing editions.
 */
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vite-plus/test';
import { strToU8, zipSync } from 'fflate';
import { editionName } from '@carrel/shared';
import { loadConfig } from '../src/config.js';
import { connect, runMigrations, type Database } from '../src/db/index.js';
import { createApp } from '../src/api/app.js';
import type { AppCtx } from '../src/services/context.js';
import { system } from './people.js';
import { runScan } from '../src/worker/index.js';
import { writeBookJson } from '../src/services/library.js';
import { cleanupUploads } from '../src/services/uploads.js';
import { splitLongNarrations } from '../src/worker/audiobook-parts.js';

function makeEpub(file: string, title: string, paragraphs: string[]) {
  const chapter = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>c1</title></head><body>
<h2 id="c1">Chapter 1</h2>
${paragraphs.map((p) => `<p>${p}</p>`).join('\n')}
</body></html>`;
  const opf = `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="id">urn:uuid:${title.length}b3c8e0a-1111-2222-3333-444455556666</dc:identifier>
<dc:title>${title}</dc:title><dc:creator>Jane Austen</dc:creator><dc:language>en</dc:language>
</metadata>
<manifest><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/></manifest>
<spine><itemref idref="c1"/></spine>
</package>`;
  writeFileSync(
    file,
    zipSync({
      mimetype: [strToU8('application/epub+zip'), { level: 0 }],
      'META-INF/container.xml': strToU8(
        '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
      ),
      'content.opf': strToU8(opf),
      'c1.xhtml': strToU8(chapter),
    }),
  );
}

function makeMp3(file: string, title: string, seconds = 2, freq = 440) {
  execFileSync('ffmpeg', [
    '-y',
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    `sine=frequency=${freq}:duration=${seconds}`,
    '-ac',
    '1',
    '-b:a',
    '32k',
    '-metadata',
    'album=Persuasion',
    '-metadata',
    'artist=Jane Austen',
    '-metadata',
    `title=${title}`,
    file,
  ]);
}

let admin: postgres.Sql;
let dbName = '';
let db: Database;
let app: ReturnType<typeof createApp>;
let ctx: AppCtx;
let root: string;
let token = '';

async function call(method: string, url: string, body?: unknown) {
  const res = await app.request(url, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { status: res.status, json, text, headers: res.headers };
}

async function upload(name: string, data: Buffer | string) {
  const res = await app.request(`/api/v1/uploads?name=${encodeURIComponent(name)}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/octet-stream' },
    body: typeof data === 'string' ? Buffer.from(data) : data,
  });
  return { status: res.status, json: (await res.json()) as any };
}

const mp3s: Record<string, Buffer> = {};

beforeAll(async () => {
  const base = inject('dbUrl');
  dbName = `carrel_library_${process.pid}`;
  admin = postgres(base, { max: 1, onnotice: () => {} });
  await admin.unsafe(`drop database if exists ${dbName}`);
  await admin.unsafe(`create database ${dbName}`);
  const dbUrl = base.replace(/\/[^/?]+(\?|$)/, `/${dbName}$1`);

  root = mkdtempSync(path.join(tmpdir(), 'carrel-library-'));
  const sources = path.join(root, 'sources');
  mkdirSync(path.join(sources, 'Persuasion'), { recursive: true });
  makeEpub(path.join(sources, 'persuasion.epub'), 'Persuasion', [
    'Sir Walter Elliot, of Kellynch Hall, in Somersetshire, was a man who never took up any book but the Baronetage.',
    'Anne Elliot had been the favourite of her mother.',
  ]);
  makeMp3(path.join(sources, 'Persuasion', '01.mp3'), 'Chapter 1');
  makeMp3(path.join(sources, 'Persuasion', '02.mp3'), 'Chapter 2');
  const gen = path.join(root, 'gen');
  mkdirSync(gen);
  for (const [name, secs, freq] of [
    ['ch1.mp3', 2, 300],
    ['ch2.mp3', 2, 350],
    ['ch3.mp3', 2, 400],
    ['ch2-new.mp3', 3, 500],
  ] as const) {
    makeMp3(path.join(gen, name), name, secs, freq);
    mp3s[name] = readFileSync(path.join(gen, name));
  }
  makeEpub(path.join(gen, 'clean.epub'), 'Persuasion', [
    'A cleaned-up text where Captain Wentworth appears in every line.',
  ]);
  mp3s['clean.epub'] = readFileSync(path.join(gen, 'clean.epub'));

  const config = {
    ...loadConfig({}),
    databaseUrl: dbUrl,
    libraryDir: path.join(root, 'library'),
    sourcesDir: sources,
    webDir: path.join(root, 'no-web'),
    readerDir: path.join(root, 'no-reader'),
    backupDir: path.join(root, 'backups'),
    uploadDir: path.join(root, 'uploads'),
    workDir: path.join(root, 'work'),
    maxUploadBytes: 5 * 1024 * 1024,
    autoSource: true,
  };
  await runMigrations(dbUrl, config.migrationsDir);
  db = connect(dbUrl, { max: 4 });
  ctx = { sql: db.sql, config };
  app = createApp(ctx);

  const setup = await call('POST', '/api/v1/setup', {
    name: 'Owner',
    email: 'o@example.com',
    password: 'a-long-password',
    code: ctx.setupCode,
  });
  expect(setup.status).toBe(200);
  const login = await call('POST', '/api/v1/auth/login', {
    email: 'o@example.com',
    password: 'a-long-password',
    kind: 'device',
    deviceName: 'test',
  });
  token = login.json.token;
  const src = await call('GET', '/api/v1/sources');
  await runScan(system(ctx), null, src.json[0].id);
});

afterAll(async () => {
  await db?.close();
  if (admin) {
    await admin.unsafe(`drop database if exists ${dbName}`).catch(() => {});
    await admin.end();
  }
  if (root) rmSync(root, { recursive: true, force: true });
});

describe('library model', () => {
  let bookId = '';
  let folder = '';
  let ebookId = '';
  let recordedId = '';
  let aiId = '';
  let summaryId = '';

  it('starts with one book: an imported EPUB and a recorded audiobook', async () => {
    const home = await call('GET', '/api/v1/library/home');
    expect(home.json.total).toBe(1);
    bookId = home.json.recentlyAdded[0].id;
    const b = (await call('GET', `/api/v1/books/${bookId}`)).json;
    ebookId = b.editions.find((e: any) => e.kind === 'ebook').id;
    recordedId = b.editions.find((e: any) => e.kind === 'audiobook').id;
    expect(b.editions.every((e: any) => e.provenance?.madeBy === 'import' && e.version === 1)).toBe(
      true,
    );
    expect(b.preferred).toEqual({ ebook: ebookId, audiobook: recordedId });
    expect(b.derived).toEqual([]);
    expect(b.readAlongs).toEqual([]);
    const [row] = await ctx.sql<
      { folder: string }[]
    >`select folder from books where id = ${bookId}::uuid`;
    folder = path.join(ctx.config.libraryDir, row!.folder);
  });

  it('takes uploads and refuses empty or oversized ones', async () => {
    const up = await upload('../sneaky/ch1.mp3', mp3s['ch1.mp3']!);
    expect(up.status).toBe(201);
    expect(up.json).toMatchObject({ name: 'ch1.mp3', sizeBytes: mp3s['ch1.mp3']!.length });
    expect(up.json.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(existsSync(path.join(ctx.config.uploadDir!, up.json.id))).toBe(true);
    expect((await upload('empty.mp3', '')).status).toBe(400);
    const big = await upload('big.mp3', Buffer.alloc(6 * 1024 * 1024));
    expect(big.status).toBe(413);
    expect(big.json.error.code).toBe('too_large');
    // Old uploads are cleaned up; fresh ones stay.
    expect(await cleanupUploads(system(ctx))).toBe(0);
    expect(await cleanupUploads(system(ctx), Date.now() + 2 * 86_400_000)).toBe(1);
  });

  it('adds an AI narration made of chapter audio, told apart by its voice', async () => {
    const ids = [];
    for (const n of ['ch1.mp3', 'ch2.mp3', 'ch3.mp3'])
      ids.push((await upload(n, mp3s[n]!)).json.id);
    const bad = await call('POST', `/api/v1/books/${bookId}/editions`, {
      files: [{ upload: (await upload('notes.txt', 'hello')).json.id }],
    });
    expect(bad.status).toBe(400);
    expect(bad.json.error.code).toBe('unsupported_format');

    const provenance = {
      madeBy: 'librarian',
      service: 'openrouter',
      provider: 'elevenlabs',
      model: 'elevenlabs/eleven-v4',
      voice: 'sarah',
      voiceName: 'Sarah',
      costUsd: 1.25,
    };
    const r = await call('POST', `/api/v1/books/${bookId}/editions`, {
      files: ids.map((upload, i) => ({ upload, title: `Chapter ${i + 1}` })),
      chapterAudio: true,
      provenance,
      sourceEditionId: ebookId,
    });
    expect(r.status).toBe(201);
    const e = r.json;
    aiId = e.id;
    expect(e).toMatchObject({
      kind: 'audiobook',
      format: 'mp3',
      title: 'Persuasion',
      provenance,
      sourceEditionId: ebookId,
      version: 1,
      // older apps label it from `narration`
      narration: { provider: 'elevenlabs', voiceName: 'Sarah', model: 'elevenlabs/eleven-v4' },
    });
    expect(e.segments.map((s: any) => [s.title, s.startMs > 0 || s.index === 0])).toEqual([
      ['Chapter 1', true],
      ['Chapter 2', true],
      ['Chapter 3', true],
    ]);
    expect(Math.abs(e.durationMs - 6000)).toBeLessThan(400);
    expect(editionName(e)).toBe('AI narration · Sarah');
    for (const f of e.files)
      expect(existsSync(path.join(folder, `audio-${aiId.slice(0, 8)}`, f.name))).toBe(true);
    // the uploads were moved, not copied
    for (const id of ids) expect(existsSync(path.join(ctx.config.uploadDir!, id))).toBe(false);

    const audio = (await call('GET', `/api/v1/editions/${aiId}/audio`)).json;
    expect(audio.tracks).toHaveLength(3);
    expect(audio.chapters.map((c: any) => c.title)).toEqual([
      'Chapter 1',
      'Chapter 2',
      'Chapter 3',
    ]);

    // The same files again are refused.
    const again = [];
    for (const n of ['ch1.mp3', 'ch2.mp3', 'ch3.mp3'])
      again.push((await upload(n, mp3s[n]!)).json.id);
    const dup = await call('POST', `/api/v1/books/${bookId}/editions`, {
      files: again.map((upload) => ({ upload })),
      chapterAudio: true,
    });
    expect(dup.status).toBe(409);
    expect(dup.json.error.code).toBe('duplicate');

    // The recorded audiobook still opens by default.
    const b = (await call('GET', `/api/v1/books/${bookId}`)).json;
    expect(b.preferred.audiobook).toBe(recordedId);
  });

  it('stores read-along for the pair and a searchable transcript, as derived content', async () => {
    const chapters = (await call('GET', `/api/v1/editions/${aiId}/audio`)).json.chapters;
    const at = (c: number, off: number) => chapters[c].startMs + off;
    const spans = [
      { href: 'c1.xhtml', para: 0, startMs: at(0, 100), endMs: at(0, 900) },
      { href: 'c1.xhtml', para: 1, start: 0, end: 10, startMs: at(1, 100), endMs: at(1, 900) },
      { href: 'c1.xhtml', para: 1, start: 11, end: 20, startMs: at(2, 100), endMs: at(2, 900) },
    ];
    const provenance = { madeBy: 'librarian', model: 'elevenlabs/eleven-v4', voiceName: 'Sarah' };
    const put = await call('PUT', `/api/v1/editions/${aiId}/alignment`, {
      ebookEditionId: ebookId,
      granularity: 'phrase',
      coverage: 0.9,
      spans: [...spans].reverse(),
      provenance,
    });
    expect(put.status).toBe(200);
    expect(put.json).toMatchObject({ kind: 'read_along', version: 1, sources: [aiId, ebookId] });
    const wrongPair = await call('PUT', `/api/v1/editions/${aiId}/alignment`, {
      ebookEditionId: recordedId,
      granularity: 'phrase',
      coverage: 1,
      spans,
      provenance,
    });
    expect(wrongPair.status).toBe(400);
    const al = (await call('GET', `/api/v1/editions/${aiId}/alignment?ebook=${ebookId}`)).json;
    expect(al.spans).toEqual(spans); // sorted by time
    expect(al).toMatchObject({ granularity: 'phrase', coverage: 0.9, audioEditionId: aiId });
    const v2 = await call('PUT', `/api/v1/editions/${aiId}/alignment`, {
      ebookEditionId: ebookId,
      granularity: 'phrase',
      coverage: 0.95,
      spans,
      provenance,
    });
    expect(v2.json).toMatchObject({ id: put.json.id, version: 2, versions: 2 });

    const tr = await call('PUT', `/api/v1/editions/${aiId}/transcript`, {
      language: 'en',
      provenance: { madeBy: 'librarian', model: 'whisper-1' },
      segments: [
        { startMs: at(0, 0), endMs: at(0, 1500), text: 'Sir Walter Elliot of Kellynch Hall.' },
        { startMs: at(1, 0), endMs: at(1, 1500), text: 'The baronetage was his favourite book.' },
        { startMs: at(2, 200), endMs: at(2, 1500), text: 'Captain Frederick Wentworth arrives.' },
      ],
    });
    expect(tr.status).toBe(200);
    const got = (await call('GET', `/api/v1/editions/${aiId}/transcript`)).json;
    expect(got.segments).toHaveLength(3);
    expect(got.language).toBe('en');

    const plain = (await call('GET', '/api/v1/search?q=Frederick')).json;
    expect(plain.passages).toHaveLength(0); // older apps never see transcript hits
    const hits = (await call('GET', '/api/v1/search?q=Frederick&transcripts=true')).json;
    expect(hits.passages).toHaveLength(1);
    expect(hits.passages[0]).toMatchObject({
      editionId: aiId,
      audioMs: at(2, 200),
      chapterLabel: 'Chapter 3',
    });

    const b = (await call('GET', `/api/v1/books/${bookId}`)).json;
    expect(b.readAlongs).toHaveLength(1);
    expect(b.readAlong).toMatchObject({
      id: put.json.id,
      audioEditionId: aiId,
      ebookEditionId: ebookId,
      coverage: 0.95,
    });
    expect(b.editions.find((e: any) => e.id === aiId).hasTranscript).toBe(true);
    expect(b.derived.map((d: any) => d.kind).sort()).toEqual(['read_along', 'transcript']);
  });

  it('replaces one chapter as a new version and moves read-along, transcript and place', async () => {
    const before = (await call('GET', `/api/v1/editions/${aiId}/audio`)).json.chapters;
    const ch3 = before[2].startMs;
    await call('PUT', `/api/v1/progress/${aiId}`, {
      locator: { editionId: aiId, audioMs: ch3 + 500 },
      fraction: 0.8,
      label: 'Chapter 3',
      clientUpdatedAt: new Date().toISOString(),
    });

    // A bad index fails cleanly and leaves no file behind.
    const badUp = (await upload('ch2-new.mp3', mp3s['ch2-new.mp3']!)).json.id;
    const bad = await call('POST', `/api/v1/editions/${aiId}/segments`, {
      segments: [{ upload: badUp, replace: 7 }],
    });
    expect(bad.status).toBe(400);
    expect(bad.json.error.code).toBe('bad_index');

    const r = await call('POST', `/api/v1/editions/${aiId}/segments`, {
      segments: [
        {
          upload: badUp,
          replace: 1,
          title: 'Chapter 2',
          provenance: {
            madeBy: 'librarian',
            provider: 'elevenlabs',
            model: 'elevenlabs/eleven-v4',
            voiceName: 'George',
          },
        },
      ],
    });
    expect(r.status).toBe(200);
    const e = r.json;
    expect(e.version).toBe(2);
    expect(e.replacedFiles).toHaveLength(1);
    expect(e.segments.map((s: any) => s.provenance?.voiceName)).toEqual([
      'Sarah',
      'George',
      'Sarah',
    ]);
    expect(editionName(e)).toBe('AI narration · Sarah, George');
    const after = (await call('GET', `/api/v1/editions/${aiId}/audio`)).json;
    expect(after.tracks).toHaveLength(3); // the replaced audio isn't played
    const shift = after.chapters[2].startMs - ch3;
    expect(Math.abs(shift - 1000)).toBeLessThan(400);

    const al = (await call('GET', `/api/v1/editions/${aiId}/alignment`)).json;
    expect(al.spans).toHaveLength(2); // the span in the replaced chapter is dropped
    expect(al.spans[1].startMs).toBe(ch3 + 100 + shift);
    const tr = (await call('GET', `/api/v1/editions/${aiId}/transcript`)).json;
    expect(tr.segments.map((s: any) => s.text)).toEqual([
      'Sir Walter Elliot of Kellynch Hall.',
      'Captain Frederick Wentworth arrives.',
    ]);
    expect(tr.version).toBe(2);
    const hits = (await call('GET', '/api/v1/search?q=Frederick&transcripts=true')).json;
    expect(hits.passages[0].audioMs).toBe(ch3 + 200 + shift);
    expect(
      (await call('GET', '/api/v1/search?q=baronetage&transcripts=true')).json.passages.every(
        (p: any) => p.audioMs === undefined,
      ),
    ).toBe(true);
    const place = (await call('GET', `/api/v1/progress/${aiId}`)).json;
    expect(place.locator.audioMs).toBe(ch3 + 500 + shift);

    // Removing the replaced audio frees the space.
    const old = e.replacedFiles[0].name;
    const cleared = (await call('DELETE', `/api/v1/editions/${aiId}/replaced`)).json;
    expect(cleared.replacedFiles).toBeUndefined();
    expect(existsSync(path.join(folder, `audio-${aiId.slice(0, 8)}`, old))).toBe(false);
  });

  it('chooses which audiobook and ebook open, and read-along follows the pair', async () => {
    await call('PUT', `/api/v1/progress/${recordedId}`, {
      locator: { editionId: recordedId, audioMs: 1000 },
      fraction: 0.25,
      label: 'Chapter 1',
      clientUpdatedAt: new Date(Date.now() - 60_000).toISOString(),
    });
    let b = (await call('GET', `/api/v1/books/${bookId}`)).json;
    // no pick yet: the audiobook with the most recent place
    expect(b.preferred.audiobook).toBe(aiId);
    const p = await call('PATCH', `/api/v1/editions/${recordedId}`, { preferred: true });
    expect(p.json.preferred).toBe(true);
    b = (await call('GET', `/api/v1/books/${bookId}`)).json;
    expect(b.preferred.audiobook).toBe(recordedId);
    expect(b.listening.editionId).toBe(recordedId);
    expect(b.furthest).toBeCloseTo(0.8, 1);
    await call('PATCH', `/api/v1/editions/${recordedId}`, { preferred: false });
    b = (await call('GET', `/api/v1/books/${bookId}`)).json;
    expect(b.preferred.audiobook).toBe(aiId);

    // A second ebook, uploaded and chosen.
    const up = (await upload('Persuasion (clean).epub', mp3s['clean.epub']!)).json.id;
    const r = await call('POST', `/api/v1/books/${bookId}/editions`, {
      files: [{ upload: up }],
      preferred: true,
      sourceEditionId: ebookId,
    });
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({
      kind: 'ebook',
      format: 'epub',
      preferred: true,
      provenance: { madeBy: 'owner' },
    });
    b = (await call('GET', `/api/v1/books/${bookId}`)).json;
    expect(b.preferred.ebook).toBe(r.json.id);
    // read-along still finds the synced pair for the chosen audiobook
    expect(b.readAlong.ebookEditionId).toBe(ebookId);
    const s = (await call('GET', `/api/v1/search?q=Wentworth&bookId=${bookId}`)).json;
    expect(s.passages[0].editionId).toBe(r.json.id);
    const ren = await call('PATCH', `/api/v1/editions/${r.json.id}`, {
      title: 'Persuasion, cleaned up',
    });
    expect(ren.json.title).toBe('Persuasion, cleaned up');
  });

  it('keeps summaries and notes with versions, scope, spoiler position and provenance', async () => {
    const md = '# Persuasion\n\nAnne Elliot meets **Wentworth** again.';
    const c = await call('POST', `/api/v1/books/${bookId}/derived`, {
      kind: 'summary',
      title: 'Summary up to chapter 3',
      scope: { chapter: 'Chapter 3' },
      sources: [ebookId],
      reaches: 0.5,
      format: 'markdown',
      body: md,
      provenance: { madeBy: 'librarian', model: 'anthropic/claude', costUsd: 0.02 },
    });
    expect(c.status).toBe(201);
    summaryId = c.json.id;
    expect(c.json).toMatchObject({
      kind: 'summary',
      version: 1,
      versions: 1,
      reaches: 0.5,
      body: md,
      shown: 1,
    });
    expect(
      (
        await call('POST', `/api/v1/books/${bookId}/derived`, {
          kind: 'read_along',
          title: 'x',
          format: 'json',
          body: '{}',
          provenance: { madeBy: 'owner' },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call('POST', `/api/v1/books/${bookId}/derived`, {
          kind: 'summary',
          title: 'x',
          format: 'markdown',
          body: 'x',
          sources: [crypto.randomUUID()],
          provenance: { madeBy: 'owner' },
        })
      ).json.error.code,
    ).toBe('bad_source');

    const v2 = await call('POST', `/api/v1/derived/${summaryId}/versions`, {
      format: 'markdown',
      body: 'A shorter summary.',
      provenance: { madeBy: 'librarian', model: 'anthropic/claude' },
    });
    expect(v2.json).toMatchObject({ version: 2, versions: 2, body: 'A shorter summary.' });
    expect((await call('GET', `/api/v1/derived/${summaryId}?version=1`)).json.body).toBe(md);
    const raw = await call('GET', `/api/v1/derived/${summaryId}/content`);
    expect(raw.headers.get('content-type')).toContain('text/markdown');
    expect(raw.text).toBe('A shorter summary.');
    expect((await call('GET', `/api/v1/derived/${summaryId}/content?version=1`)).text).toBe(md);
    const del = await call('DELETE', `/api/v1/derived/${summaryId}/versions/2`);
    expect(del.json).toMatchObject({ version: 1, versions: 1, body: md });
    expect((await call('DELETE', `/api/v1/derived/${summaryId}/versions/1`)).json.error.code).toBe(
      'only_version',
    );
    const patched = await call('PATCH', `/api/v1/derived/${summaryId}`, {
      title: 'Summary',
      reaches: null,
    });
    expect(patched.json.title).toBe('Summary');
    expect(patched.json.reaches).toBeUndefined();

    // Content as a file in the library.
    const up = (await upload('characters.json', '{"people":["Anne"]}')).json.id;
    const f = await call('POST', `/api/v1/books/${bookId}/derived`, {
      kind: 'character_list',
      title: 'Characters',
      format: 'json',
      upload: up,
      provenance: { madeBy: 'librarian', model: 'x' },
    });
    expect(f.status).toBe(201);
    expect(f.json.body).toBeUndefined();
    const fc = await call('GET', `/api/v1/derived/${f.json.id}/content`);
    expect(fc.json).toEqual({ people: ['Anne'] });
    const file = path.join(folder, 'derived', `${f.json.id}-v1.json`);
    expect(existsSync(file)).toBe(true);
    expect((await call('DELETE', `/api/v1/derived/${f.json.id}`)).status).toBe(200);
    expect(existsSync(file)).toBe(false);

    const list = (await call('GET', `/api/v1/books/${bookId}/derived?kind=summary`)).json.items;
    expect(list.map((d: any) => d.id)).toEqual([summaryId]);
    const bj = JSON.parse(readFileSync(path.join(folder, 'book.json'), 'utf8'));
    expect(bj.derived.map((d: any) => d.kind)).toContain('summary');
  });

  it('keeps book.json whole and current while it is rewritten many times', async () => {
    const file = path.join(folder, 'book.json');
    const { json: before } = await call('GET', `/api/v1/books/${bookId}`);
    let busy = true;
    const writes = Promise.all(
      Array.from({ length: 30 }, async (_, i) => {
        await ctx.sql`update books set description = ${`Take ${i}`} where id = ${bookId}::uuid`;
        await writeBookJson(ctx, bookId);
      }),
    ).finally(() => (busy = false));
    while (busy) {
      expect(JSON.parse(readFileSync(file, 'utf8')).id).toBe(bookId);
      await new Promise((r) => setTimeout(r, 1));
    }
    await writes;
    const [row] = await ctx.sql<{ description: string }[]>`
      select description from books where id = ${bookId}::uuid`;
    expect(JSON.parse(readFileSync(file, 'utf8')).description).toBe(row!.description);
    expect(readdirSync(folder).filter((n) => n.startsWith('.book'))).toEqual([]);
    await ctx.sql`update books set description = ${before.description ?? null} where id = ${bookId}::uuid`;
  });

  it('splits a narration saved earlier as one long file, and only once', async () => {
    const meta = path.join(root, 'chapters.txt');
    writeFileSync(
      meta,
      ';FFMETADATA1\n' +
        [0, 1, 2]
          .map(
            (i) =>
              `[CHAPTER]\nTIMEBASE=1/1000\nSTART=${i * 1000}\nEND=${(i + 1) * 1000}\ntitle=Chapter ${i + 1}\n`,
          )
          .join(''),
    );
    const m4b = path.join(root, 'long.m4b');
    const input = ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', '-i', meta];
    execFileSync('ffmpeg', [
      '-y',
      '-v',
      'error',
      ...input,
      '-map',
      '0:a',
      '-map_metadata',
      '1',
      '-c:a',
      'aac',
      '-f',
      'mp4',
      m4b,
    ]);
    const up = (await upload('long.m4b', readFileSync(m4b))).json.id;
    const e = (await call('POST', `/api/v1/books/${bookId}/editions`, { files: [{ upload: up }] }))
      .json;
    // Only audiobooks Carrel narrated itself are split.
    expect(await splitLongNarrations(system(ctx), 1)).toBe(0);
    await ctx.sql`update editions set provenance = ${ctx.sql.json({
      madeBy: 'librarian',
      provider: 'elevenlabs',
      model: 'm',
      voice: 'v',
      voiceName: 'V',
    })} where id = ${e.id}::uuid`;
    const single = path.join(folder, e.files[0].name);
    expect(existsSync(single)).toBe(true);
    // When the book goes elsewhere meanwhile, the file stays as it was.
    const moving = new Proxy(ctx.sql, {
      get: (target, key) =>
        key !== 'begin'
          ? Reflect.get(target, key)
          : async (work: any) => {
              await target`update books set folder = folder || '-moved' where id = ${bookId}::uuid`;
              return target.begin(work);
            },
    });
    const names = readdirSync(folder).sort();
    expect(await splitLongNarrations({ ...system(ctx), sql: moving }, 1)).toBe(0);
    expect(readdirSync(folder).sort()).toEqual(names);
    expect(await ctx.sql`select 1 from files where edition_id = ${e.id}::uuid`).toHaveLength(1);
    await ctx.sql`update books set folder = replace(folder, '-moved', '') where id = ${bookId}::uuid`;
    expect(await splitLongNarrations(system(ctx), 1)).toBe(1);
    expect(existsSync(single)).toBe(false);
    const after = (await call('GET', `/api/v1/editions/${e.id}`)).json;
    expect(after.files).toHaveLength(3);
    const parts = await ctx.sql<{ title: string; start_ms: number }[]>`
      select title, start_ms from files where edition_id = ${e.id}::uuid order by track_index`;
    expect(parts.map((f) => [f.title, Number(f.start_ms)])).toEqual([
      ['Part 1 of 3', 0],
      ['Part 2 of 3', 1000],
      ['Part 3 of 3', 2000],
    ]);
    expect(await splitLongNarrations(system(ctx), 1)).toBe(0);
    expect((await call('DELETE', `/api/v1/editions/${e.id}`)).status).toBe(200);
  });

  it('removes an edition with its read-along and transcript, never the book’s last one', async () => {
    await ctx.sql`insert into jobs (kind, status, label, book_id) values ('import', 'running', 'x', ${bookId}::uuid)`;
    expect((await call('DELETE', `/api/v1/editions/${aiId}`)).json.error.code).toBe(
      'job_in_progress',
    );
    await ctx.sql`delete from jobs where book_id = ${bookId}::uuid`;

    const files = (await call('GET', `/api/v1/editions/${aiId}`)).json.files.map(
      (f: any) => f.name,
    );
    const r = await call('DELETE', `/api/v1/editions/${aiId}`);
    expect(r.status).toBe(200);
    expect((await call('GET', `/api/v1/editions/${aiId}`)).status).toBe(404);
    for (const n of files)
      expect(existsSync(path.join(folder, `audio-${aiId.slice(0, 8)}`, n))).toBe(false);
    const b = (await call('GET', `/api/v1/books/${bookId}`)).json;
    expect(b.derived.map((d: any) => d.kind)).toEqual(['summary']);
    expect(b.derived[0].sources).toEqual([ebookId]);
    expect(b.readAlong).toBeNull();
    expect(
      (await call('GET', '/api/v1/search?q=Frederick&transcripts=true')).json.passages,
    ).toHaveLength(0);

    // An imported edition: the library copy goes, the source stays and isn't imported again.
    expect((await call('DELETE', `/api/v1/editions/${recordedId}`)).status).toBe(200);
    expect(existsSync(path.join(ctx.config.sourcesDir, 'Persuasion', '01.mp3'))).toBe(true);
    const src = await call('GET', '/api/v1/sources');
    await runScan(system(ctx), null, src.json[0].id);
    const after = (await call('GET', `/api/v1/books/${bookId}`)).json;
    expect(after.editions.map((e: any) => e.kind)).toEqual(['ebook', 'ebook']);
    expect(after.preferred.audiobook).toBeUndefined();

    const other = after.editions.find((e: any) => e.id !== ebookId).id;
    expect((await call('DELETE', `/api/v1/editions/${other}`)).status).toBe(200);
    const last = await call('DELETE', `/api/v1/editions/${ebookId}`);
    expect(last.status).toBe(409);
    expect(last.json.error.code).toBe('last_edition');
  });
});
