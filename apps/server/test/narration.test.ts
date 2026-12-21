/**
 * Narration end to end against a mocked OpenRouter (no paid calls): key + settings, voices, preview,
 * estimate, ElevenLabs (phrase) and Microsoft (paragraph) narrations into M4B editions with alignment
 * spans, pausing at the ceiling, Stop, and resuming after a worker restart.
 */
import { execFileSync, spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
  readFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vite-plus/test';
import { strToU8, zipSync } from 'fflate';
import postgres from 'postgres';
import { loadConfig } from '../src/config.js';
import { connect, runMigrations, type Database } from '../src/db/index.js';
import { createApp } from '../src/api/app.js';
import type { Ctx } from '../src/services/context.js';
import { runScan } from '../src/worker/index.js';
import { closeNarrationCheckpointer, runNarrationJob } from '../src/worker/narration.js';
import { flushCostLookups } from '../src/services/ai/spending.js';
import { clearVoiceCache } from '../src/services/ai/voices.js';
import { ffprobe } from '../src/worker/media-tools.js';
import { splitLongNarrations } from '../src/worker/audiobook-parts.js';

const KEY = 'sk-or-v1-test-0123456789abcdef0123';
const PRICES: Record<string, number> = {
  'elevenlabs/eleven-v4-turbo': 0.00004,
  'elevenlabs/eleven-v4': 0.00008,
  'microsoft/mai-voice-2.1-flash': 0.000015,
  'microsoft/mai-voice-2.1': 0.000022,
  'fish-audio/s3-pro': 0.000015,
};

// ------------------------------------------------------------------------------------ mock OpenRouter

interface SpeechCall {
  model: string;
  voice: string;
  input: string;
  timestamps: boolean;
}
const calls: SpeechCall[] = [];
const generations = new Map<string, number>();
let mock: Server;
let mockUrl = '';
/** When set, the next speech requests answer 402 (out of credit) while this returns true. */
let outOfCredit: (() => boolean) | null = null;

function mp3Of(seconds: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const p = spawn('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      `sine=frequency=330:duration=${seconds.toFixed(3)}`,
      '-ac',
      '1',
      '-ar',
      '44100',
      '-b:a',
      '64k',
      '-f',
      'mp3',
      'pipe:1',
    ]);
    const out: Buffer[] = [];
    p.stdout.on('data', (d: Buffer) => out.push(d));
    p.on('close', (code) =>
      code === 0 ? resolve(Buffer.concat(out)) : reject(new Error('ffmpeg failed')),
    );
  });
}

function startMock(): Promise<void> {
  mock = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === '/audio/speech/models') {
      const speech = (voices: string[], ts: boolean) => [
        {
          type: 'speech',
          supported_parameters: {
            voice: { type: 'enum', values: voices },
            ...(ts ? { timestamp_granularities: { values: ['word', 'character'] } } : {}),
          },
        },
      ];
      return send(200, {
        data: [
          {
            id: 'elevenlabs/eleven-v4-turbo',
            output_modalities: speech(['george', 'sarah', 'mystery'], true),
          },
          { id: 'elevenlabs/eleven-v4', output_modalities: speech(['george', 'sarah'], true) },
          {
            id: 'microsoft/mai-voice-2.1-flash',
            output_modalities: speech(
              [
                'en-US-Harper:MAI-Voice-2.1-Flash',
                'en-GB-Harry:MAI-Voice-2.1-Flash',
                'de-DE-Klaus:MAI-Voice-2.1-Flash',
              ],
              false,
            ),
          },
          {
            id: 'microsoft/mai-voice-2.1',
            output_modalities: speech(
              ['en-US-Harper:MAI-Voice-2.1', 'en-GB-Harry:MAI-Voice-2.1'],
              false,
            ),
          },
        ],
      });
    }
    if (url.pathname === '/models') {
      return send(200, {
        data: Object.entries(PRICES).map(([id, p]) => ({
          id,
          pricing: { prompt: String(p), completion: '0' },
        })),
      });
    }
    if (req.headers.authorization !== `Bearer ${KEY}`)
      return send(401, { error: { message: 'No auth credentials found' } });
    if (url.pathname === '/key')
      return send(200, { data: { label: 'sk-or-v1-tes...123', usage: 0, limit: null } });
    if (url.pathname === '/generation') {
      const cost = generations.get(url.searchParams.get('id') ?? '');
      return cost === undefined
        ? send(404, { error: { message: 'not found' } })
        : send(200, { data: { total_cost: cost } });
    }
    if (url.pathname === '/audio/speech' && req.method === 'POST') {
      let raw = '';
      for await (const c of req) raw += c;
      const body = JSON.parse(raw) as {
        model: string;
        voice: string;
        input: string;
        timestamp_granularities?: string[];
      };
      if (outOfCredit?.()) {
        res.writeHead(402, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 402, message: 'Insufficient credits' } }));
        return;
      }
      const timestamps = !!body.timestamp_granularities?.includes('word');
      calls.push({ model: body.model, voice: body.voice, input: body.input, timestamps });
      const id = `gen-tts-test-${calls.length}`;
      generations.set(id, body.input.length * (PRICES[body.model] ?? 0));
      const tokens = body.input.match(/\S+/g) ?? [];
      const seconds = Math.max(0.4, tokens.length * 0.12);
      const audio = await mp3Of(seconds);
      if (timestamps) {
        const per = seconds / Math.max(1, tokens.length);
        const words = tokens.map((t, i) => ({
          text: t,
          start: +(i * per).toFixed(3),
          end: +((i + 0.8) * per).toFixed(3),
        }));
        return send(
          200,
          { audio: audio.toString('base64'), media_type: 'audio/mpeg', words },
          { 'x-generation-id': id },
        );
      }
      res.writeHead(200, { 'content-type': 'audio/mpeg', 'x-generation-id': id });
      return res.end(audio);
    }
    send(404, { error: { message: 'no such route' } });
  });
  return new Promise((resolve) =>
    mock.listen(0, '127.0.0.1', () => {
      const a = mock.address() as { port: number };
      mockUrl = `http://127.0.0.1:${a.port}`;
      resolve();
    }),
  );
}

// ------------------------------------------------------------------------------------ fixtures

function makeEpub(file: string, cover: Buffer) {
  const xhtml = (bodyType: string, inner: string) => `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>x</title></head>
<body epub:type="${bodyType}">${inner}</body></html>`;
  const para = (i: number, n: number) =>
    `Paragraph ${n} of chapter ${i}: the rabbit ran on, and Alice followed it, because she was curious, as she always was; and she wondered what would happen next.`;
  const chapter = (i: number, roman: string, title: string, paras: number) =>
    xhtml(
      'bodymatter z3998:fiction',
      `
<section id="chapter-${i}" epub:type="chapter">
<hgroup><h2 epub:type="ordinal z3998:roman">${roman}</h2><p epub:type="title">${title}</p></hgroup>
${Array.from({ length: paras }, (_, n) => `<p>${para(i, n + 1)}${n === 0 ? `<a href="endnotes.xhtml#note-${i}" id="noteref-${i}" epub:type="noteref">${i}</a>` : ''}</p>`).join('\n')}
</section>`,
    );
  const files: Record<string, Uint8Array | [Uint8Array, { level: 0 }]> = {
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8(
      '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="epub/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
    ),
    'epub/content.opf': strToU8(`<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="id">urn:uuid:5e1b2f3a-aaaa-bbbb-cccc-0123456789ab</dc:identifier>
<dc:title>A Short Wonderland</dc:title><dc:creator id="a1">Lewis Carroll</dc:creator>
<meta refines="#a1" property="role" scheme="marc:relators">aut</meta><dc:language>en</dc:language>
</metadata>
<manifest>
<item id="nav" href="toc.xhtml" media-type="application/xhtml+xml" properties="nav"/>
<item id="cover" href="images/cover.jpg" media-type="image/jpeg" properties="cover-image"/>
<item id="titlepage" href="text/titlepage.xhtml" media-type="application/xhtml+xml"/>
<item id="c1" href="text/chapter-1.xhtml" media-type="application/xhtml+xml"/>
<item id="c2" href="text/chapter-2.xhtml" media-type="application/xhtml+xml"/>
<item id="endnotes" href="text/endnotes.xhtml" media-type="application/xhtml+xml"/>
</manifest>
<spine><itemref idref="titlepage"/><itemref idref="c1"/><itemref idref="c2"/><itemref idref="endnotes"/></spine>
</package>`),
    'epub/toc.xhtml':
      strToU8(`<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body>
<nav epub:type="toc"><ol><li><a href="text/chapter-1.xhtml">I: Down the Hole</a></li><li><a href="text/chapter-2.xhtml">II: The Pool</a></li><li><a href="text/endnotes.xhtml">Endnotes</a></li></ol></nav></body></html>`),
    'epub/images/cover.jpg': new Uint8Array(cover),
    'epub/text/titlepage.xhtml': strToU8(
      xhtml(
        'frontmatter',
        '<section epub:type="titlepage"><h1 epub:type="fulltitle">A Short Wonderland</h1><p>By Lewis Carroll.</p></section>',
      ),
    ),
    'epub/text/chapter-1.xhtml': strToU8(chapter(1, 'I', 'Down the Hole', 6)),
    'epub/text/chapter-2.xhtml': strToU8(chapter(2, 'II', 'The Pool', 5)),
    'epub/text/endnotes.xhtml': strToU8(
      xhtml(
        'backmatter',
        '<section epub:type="endnotes"><h2>Endnotes</h2><ol><li id="note-1"><p>A note.</p></li><li id="note-2"><p>Another note.</p></li></ol></section>',
      ),
    ),
  };
  writeFileSync(file, zipSync(files as never));
}

// ------------------------------------------------------------------------------------ harness

let admin: postgres.Sql;
let dbName = '';
let db: Database;
let app: ReturnType<typeof createApp>;
let ctx: Ctx;
let root = '';
let token = '';
const enqueued: { name: string; data: Record<string, unknown> }[] = [];

async function call(method: string, url: string, body?: unknown) {
  const res = await app.request(url, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const buf = Buffer.from(await res.arrayBuffer());
  let json: any;
  try {
    json = JSON.parse(buf.toString('utf8'));
  } catch {
    /* binary */
  }
  return { status: res.status, json, buf, headers: res.headers };
}

beforeAll(async () => {
  const base = inject('dbUrl');
  dbName = `carrel_narration_${process.pid}`;
  admin = postgres(base, { max: 1, onnotice: () => {} });
  await admin.unsafe(`drop database if exists ${dbName}`);
  await admin.unsafe(`create database ${dbName}`);
  const dbUrl = base.replace(/\/[^/?]+(\?|$)/, `/${dbName}$1`);
  await startMock();

  root = mkdtempSync(path.join(tmpdir(), 'carrel-narration-'));
  const sources = path.join(root, 'sources');
  mkdirSync(sources, { recursive: true });
  const coverFile = path.join(root, 'cover.jpg');
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=c=0x336655:s=200x300',
    '-frames:v',
    '1',
    coverFile,
  ]);
  makeEpub(path.join(sources, 'wonderland.epub'), readFileSync(coverFile));

  const config = {
    ...loadConfig({}),
    databaseUrl: dbUrl,
    libraryDir: path.join(root, 'library'),
    sourcesDir: sources,
    workDir: path.join(root, 'work'),
    webDir: path.join(root, 'no-web'),
    readerDir: path.join(root, 'no-reader'),
    openrouterBaseUrl: mockUrl,
    sessionSecret: 'test-secret-for-narration',
  };
  await runMigrations(dbUrl, config.migrationsDir);
  db = connect(dbUrl, { max: 6 });
  ctx = {
    sql: db.sql,
    config,
    enqueue: async (name, data) => {
      enqueued.push({ name, data: data as Record<string, unknown> });
      return 'queued';
    },
  };
  app = createApp(ctx);
  clearVoiceCache();
  const r = await call('POST', '/api/v1/setup', {
    name: 'Owner',
    email: 'o@example.com',
    password: 'a-long-password',
  });
  token = r.json.token;
  await runScan(ctx, null, null);
});

afterAll(async () => {
  await flushCostLookups();
  await closeNarrationCheckpointer();
  await db?.close();
  mock?.close();
  if (admin) {
    await admin.unsafe(`drop database if exists ${dbName} with (force)`).catch(() => {});
    await admin.end();
  }
  if (root) rmSync(root, { recursive: true, force: true });
});

// ------------------------------------------------------------------------------------ tests

describe('narration', () => {
  let bookId = '';
  let ebookId = '';

  async function startJob(model: string, voice: string): Promise<{ jobId: string; estimate: any }> {
    const est = await call('POST', `/api/v1/books/${bookId}/narration/estimate`, {
      ebookEditionId: ebookId,
      model,
      voice,
    });
    expect(est.status).toBe(200);
    const job = await call('POST', '/api/v1/jobs/narration', { estimateId: est.json.estimateId });
    expect(job.status).toBe(200);
    return { jobId: job.json.id, estimate: est.json };
  }

  it('imported the book', async () => {
    const books = await call('GET', '/api/v1/books');
    expect(books.json.total).toBe(1);
    bookId = books.json.items[0].id;
    const detail = await call('GET', `/api/v1/books/${bookId}`);
    ebookId = detail.json.editions[0].id;
    expect(detail.json.jobs).toEqual([]);
    expect(detail.json.readAlong).toBeNull();
  });

  it('stores the key encrypted and only turns AI on with a key', async () => {
    expect((await call('PATCH', '/api/v1/settings', { aiEnabled: true })).json.error.code).toBe(
      'no_key',
    );
    expect((await call('PUT', '/api/v1/ai/key', { key: KEY })).json).toEqual({ ok: true });
    const s = await call('GET', '/api/v1/settings');
    expect(s.json).toMatchObject({
      aiEnabled: false,
      openrouterKeySet: true,
      monthlyLimitUsd: 10,
      openrouterKeyHint: 'sk-or-…0123',
    });
    expect(JSON.stringify(s.json)).not.toContain(KEY);
    const [row] = await ctx.sql<
      { value: unknown }[]
    >`select value from settings where key = 'openrouterKey'`;
    expect(JSON.stringify(row!.value)).not.toContain(KEY.slice(8));
    expect((await call('POST', '/api/v1/ai/key/test')).json).toEqual({
      ok: true,
      label: 'sk-or-v1-tes...123',
    });
    expect(
      (await call('PATCH', '/api/v1/settings', { aiEnabled: true, monthlyLimitUsd: 12 })).json,
    ).toMatchObject({ aiEnabled: true, monthlyLimitUsd: 12 });
  });

  it('lists English voices with prices', async () => {
    const v = await call('GET', '/api/v1/ai/voices');
    expect(v.status).toBe(200);
    const [el, fish, ms] = v.json.groups;
    expect(el).toMatchObject({
      provider: 'elevenlabs',
      label: 'ElevenLabs · follows each phrase',
      sync: 'phrase',
      pricePer1kUsd: 0.04,
    });
    expect(el.voices.map((x: any) => x.id)).toEqual([
      'elevenlabs/eleven-v4-turbo:george',
      'elevenlabs/eleven-v4-turbo:sarah',
    ]);
    expect(el.voices[0]).toMatchObject({ name: 'George', accent: 'British' });
    expect(fish).toMatchObject({ provider: 'fish', sync: 'phrase', pricePer1kUsd: 0.015 });
    expect(fish.voices[0]).toMatchObject({
      id: 'fish-audio/s3-pro:bf322df2096a46f18c579d0baa36f41d',
      name: 'Adrian',
    });
    expect(ms).toMatchObject({ provider: 'microsoft', sync: 'paragraph', pricePer1kUsd: 0.015 });
    expect(ms.voices.map((x: any) => x.name)).toEqual(['Harper', 'Harry']);
    expect(ms.models.map((m: any) => m.model)).toEqual([
      'microsoft/mai-voice-2.1-flash',
      'microsoft/mai-voice-2.1',
    ]);
  });

  it('previews a voice, counts it toward spending and caches repeats', async () => {
    const p = await call('POST', '/api/v1/ai/voices/preview', {
      model: 'elevenlabs/eleven-v4-turbo',
      voice: 'sarah',
    });
    expect(p.status).toBe(200);
    expect(p.headers.get('content-type')).toBe('audio/mpeg');
    expect(p.buf.length).toBeGreaterThan(1000);
    const again = await call('POST', '/api/v1/ai/voices/preview', {
      model: 'elevenlabs/eleven-v4-turbo',
      voice: 'sarah',
    });
    expect(again.buf.equals(p.buf)).toBe(true);
    expect(calls.length).toBe(1);
    await flushCostLookups();
    const s = await call('GET', '/api/v1/ai/spending');
    expect(s.json.monthUsd).toBeCloseTo(calls[0]!.input.length * 0.00004, 6);
    expect(s.json).toMatchObject({ limitUsd: 12, running: [] });
    const [u] = await ctx.sql<
      { cost_source: string }[]
    >`select cost_source from ai_usage where kind = 'preview'`;
    expect(u!.cost_source).toBe('reported');
    expect(
      (
        await call('POST', '/api/v1/ai/voices/preview', {
          model: 'elevenlabs/eleven-v4-turbo',
          voice: 'nobody',
        })
      ).status,
    ).toBe(400);
  });

  it('estimates without spending, skipping front and back matter', async () => {
    const before = calls.length;
    const est = await call('POST', `/api/v1/books/${bookId}/narration/estimate`, {
      ebookEditionId: ebookId,
      model: 'elevenlabs/eleven-v4-turbo',
      voice: 'sarah',
    });
    expect(est.status).toBe(200);
    expect(est.json.chapters).toBe(2);
    expect(est.json.costUsd).toBeCloseTo(est.json.characters * 0.00004, 6);
    expect(est.json.ceilingUsd).toBe(1);
    expect(est.json.overLimit).toBe(false);
    expect(est.json.minutes).toBeGreaterThanOrEqual(1);
    expect(calls.length).toBe(before);
    const ranged = await call('POST', `/api/v1/books/${bookId}/narration/estimate`, {
      ebookEditionId: ebookId,
      model: 'elevenlabs/eleven-v4-turbo',
      voice: 'sarah',
      chapterRange: { from: 1, to: 1 },
    });
    expect(ranged.json.chapters).toBe(1);
    expect(ranged.json.characters).toBeLessThan(est.json.characters);
  });

  it('narrates with ElevenLabs into an M4B with chapters, cover and phrase spans', async () => {
    const { jobId } = await startJob('elevenlabs/eleven-v4-turbo', 'sarah');
    expect(enqueued.at(-1)).toEqual({ name: 'narration', data: { jobId } });
    // two at a time: a second starts, a third is refused
    const estimate = async () =>
      (
        await call('POST', `/api/v1/books/${bookId}/narration/estimate`, {
          ebookEditionId: ebookId,
          model: 'elevenlabs/eleven-v4-turbo',
          voice: 'george',
        })
      ).json.estimateId;
    const second = await call('POST', '/api/v1/jobs/narration', { estimateId: await estimate() });
    expect(second.status).toBe(200);
    expect(
      (await call('POST', '/api/v1/jobs/narration', { estimateId: await estimate() })).json.error
        .code,
    ).toBe('narration_running');
    await call('POST', `/api/v1/jobs/${second.json.id}/cancel`);
    const running = await call('GET', `/api/v1/books/${bookId}`);
    expect(running.json.jobs).toMatchObject([
      { id: jobId, kind: 'narration', status: 'queued', ceilingUsd: 1, spentUsd: 0 },
    ]);

    const first = calls.length;
    expect(await runNarrationJob(ctx, jobId)).toBe('done');
    const sent = calls.slice(first);
    expect(sent.every((c) => c.timestamps && c.voice === 'sarah')).toBe(true);
    expect(
      sent.some((c) => c.input.includes('Endnotes') || c.input.includes('By Lewis Carroll')),
    ).toBe(false);
    expect(
      sent[0]!.input.startsWith('Chapter 1.\n\nDown the Hole.\n\nParagraph 1 of chapter 1'),
    ).toBe(true);
    expect(sent[0]!.input).not.toMatch(/next\.1/); // footnote marker left unread

    const detail = await call('GET', `/api/v1/books/${bookId}`);
    expect(detail.json.jobs).toEqual([]);
    const audio = detail.json.editions.find((e: any) => e.kind === 'audiobook');
    expect(audio).toMatchObject({
      format: 'm4b',
      title: 'AI narration · Sarah',
      narrators: ['Sarah'],
      narration: {
        provider: 'elevenlabs',
        model: 'elevenlabs/eleven-v4-turbo',
        voice: 'sarah',
        voiceName: 'Sarah',
      },
    });
    expect(detail.json.readAlong).toMatchObject({
      audioEditionId: audio.id,
      ebookEditionId: ebookId,
      granularity: 'phrase',
    });
    expect(detail.json.readAlong.coverage).toBeGreaterThan(0.9);

    const tracks = await call('GET', `/api/v1/editions/${audio.id}/audio`);
    expect(tracks.json.chapters.map((c: any) => c.title)).toEqual([
      'I: Down the Hole',
      'II: The Pool',
    ]);
    const [f] = await ctx.sql<{ rel_path: string; folder: string }[]>`
      select f.rel_path, b.folder from files f join editions e on e.id = f.edition_id join books b on b.id = e.book_id where e.id = ${audio.id}::uuid`;
    const probe = await ffprobe(path.join(ctx.config.libraryDir, f!.folder, f!.rel_path));
    expect(probe.chapters).toHaveLength(2);
    expect(probe.hasCover).toBe(true);
    expect(Math.abs(probe.durationMs - audio.durationMs)).toBeLessThan(50);
    expect(probe.chapters[1]!.startMs).toBe(tracks.json.chapters[1].startMs);

    const al = await call('GET', `/api/v1/editions/${audio.id}/alignment?ebook=${ebookId}`);
    expect(al.status).toBe(200);
    expect(al.json.granularity).toBe('phrase');
    const spans = al.json.spans as {
      href: string;
      para: number;
      start: number;
      end: number;
      startMs: number;
      endMs: number;
    }[];
    expect(spans.length).toBeGreaterThan(20);
    const segs = await ctx.sql<{ spine_href: string; para: number; text: string }[]>`
      select spine_href, para, text from text_segments where edition_id = ${ebookId}::uuid`;
    const textOf = new Map(segs.map((s) => [`${s.spine_href}#${s.para}`, s.text]));
    for (let i = 0; i < spans.length; i++) {
      const s = spans[i]!;
      expect(s.endMs).toBeGreaterThanOrEqual(s.startMs);
      if (i) expect(s.startMs).toBeGreaterThanOrEqual(spans[i - 1]!.endMs);
      const text = textOf.get(`${s.href}#${s.para}`)!;
      expect(text).toBeDefined();
      expect(s.end).toBeLessThanOrEqual(text.length);
    }
    expect(spans.at(-1)!.endMs).toBeLessThanOrEqual(audio.durationMs);
    // every narrated paragraph has spans; chapter 2 starts at its chapter marker
    const covered = new Set(spans.map((s) => `${s.href}#${s.para}`));
    expect(covered.size).toBe(2 * 2 + 6 + 5);
    const ch2 = spans.find((s) => s.href.endsWith('chapter-2.xhtml'))!;
    expect(ch2.startMs).toBeGreaterThanOrEqual(tracks.json.chapters[1].startMs);
    expect(ch2.startMs - tracks.json.chapters[1].startMs).toBeLessThan(200);
    // a phrase of a long sentence, cut at a pause, with offsets into the displayed text
    const p1 = spans.filter((s) => s.href.endsWith('chapter-1.xhtml') && s.para === 2);
    expect(p1.length).toBeGreaterThan(1);
    expect(textOf.get(`${p1[0]!.href}#2`)!.slice(p1[0]!.start, p1[0]!.end)).toBe(
      'Paragraph 1 of chapter 1:',
    );
    expect(p1.map((s) => textOf.get(`${s.href}#2`)!.slice(s.start, s.end)).join(' ')).toBe(
      textOf.get(`${p1[0]!.href}#2`),
    ); // the phrases cover the paragraph

    await flushCostLookups();
    const [j] = await ctx.sql<
      { spent_usd: number; status: string }[]
    >`select spent_usd, status from jobs where id = ${jobId}::uuid`;
    const [sum] = await ctx.sql<
      { n: number }[]
    >`select sum(cost_usd)::float8 as n from ai_usage where job_id = ${jobId}::uuid`;
    expect(j!.status).toBe('done');
    expect(j!.spent_usd).toBeCloseTo(sum!.n, 9);
    expect(sum!.n).toBeCloseTo(
      sent.reduce((n, c) => n + c.input.length * 0.00004, 0),
      9,
    );
    expect(existsSync(path.join(ctx.config.workDir, 'narration', jobId))).toBe(false);
    const [cp] = await ctx.sql<
      { n: number }[]
    >`select count(*)::int as n from langgraph.checkpoints where thread_id = ${jobId}`;
    expect(cp!.n).toBe(0);
  });

  it('narrates with Microsoft one paragraph per request into paragraph spans', async () => {
    const { jobId } = await startJob('microsoft/mai-voice-2.1-flash', 'en-US-Harper');
    const first = calls.length;
    expect(await runNarrationJob(ctx, jobId)).toBe('done');
    const sent = calls.slice(first);
    expect(sent).toHaveLength(2 * 2 + 6 + 5);
    expect(sent.every((c) => !c.timestamps && c.voice === 'en-US-Harper:MAI-Voice-2.1-Flash')).toBe(
      true,
    );
    const detail = await call('GET', `/api/v1/books/${bookId}`);
    const audios = detail.json.editions.filter((e: any) => e.kind === 'audiobook');
    expect(audios).toHaveLength(2); // both narrations stay
    const ms = audios.find((e: any) => e.narration.provider === 'microsoft');
    expect(ms.title).toBe('AI narration · Harper');
    expect(detail.json.readAlong).toMatchObject({
      audioEditionId: ms.id,
      granularity: 'paragraph',
    });
    const al = await call('GET', `/api/v1/editions/${ms.id}/alignment`);
    expect(al.json.granularity).toBe('paragraph');
    expect(al.json.spans).toHaveLength(sent.length);
    for (let i = 0; i < al.json.spans.length; i++) {
      const s = al.json.spans[i];
      expect(s.start).toBeUndefined();
      const prev = al.json.spans[i - 1];
      if (prev?.href === s.href) expect(s.startMs).toBe(prev.endMs); // contiguous inside a chapter
      else if (prev) expect(s.startMs).toBeGreaterThan(prev.endMs);
    }
  });

  it('narrates with Fish Audio into phrase spans', async () => {
    const { jobId } = await startJob('fish-audio/s3-pro', 'bf322df2096a46f18c579d0baa36f41d');
    const first = calls.length;
    expect(await runNarrationJob(ctx, jobId)).toBe('done');
    const sent = calls.slice(first);
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.every((c) => c.model === 'fish-audio/s3-pro' && c.timestamps)).toBe(true);
    expect(sent[0]!.voice).toBe('bf322df2096a46f18c579d0baa36f41d');
    const detail = (await call('GET', `/api/v1/books/${bookId}`)).json;
    const ed = detail.editions.find((e: any) => /Adrian/.test(e.title ?? ''));
    expect(ed).toBeTruthy();
    const al = await call('GET', `/api/v1/editions/${ed.id}/alignment`);
    expect(al.json.spans.length).toBeGreaterThan(15); // phrases, not just paragraphs
  });

  /** An edition's files on disk, in track order, with what the audio API says about them. */
  async function partsOf(editionId: string) {
    const rows = await ctx.sql<
      { rel_path: string; folder: string; start_ms: number; duration_ms: number }[]
    >`
      select f.rel_path, b.folder, f.start_ms, f.duration_ms from files f join editions e on e.id = f.edition_id
      join books b on b.id = e.book_id where e.id = ${editionId}::uuid order by f.track_index`;
    return rows.map((r) => ({ ...r, abs: path.join(ctx.config.libraryDir, r.folder, r.rel_path) }));
  }

  async function expectPlaysAsParts(editionId: string, before: { spans: number }) {
    const audio = (await call('GET', `/api/v1/editions/${editionId}/audio`)).json;
    expect(audio.chapters).toHaveLength(2);
    expect(audio.tracks).toHaveLength(2);
    // Each part starts at its chapter, in whole-book time, so chapters and read-along still line up.
    expect(audio.tracks.map((t: any) => t.startMs)).toEqual(
      audio.chapters.map((c: any) => c.startMs),
    );
    expect(audio.tracks.map((t: any) => t.title)).toEqual(['Part 1 of 2', 'Part 2 of 2']);
    const parts = await partsOf(editionId);
    for (const [k, p] of parts.entries()) {
      expect(p.rel_path).toMatch(new RegExp(`Part ${k + 1} of 2\\.m4b$`));
      const probe = await ffprobe(p.abs);
      expect(probe.chapters).toHaveLength(1);
      expect(probe.chapters[0]!.title).toBe(audio.chapters[k].title);
      expect(probe.hasCover).toBe(true);
      expect(Math.abs(probe.durationMs - Number(p.duration_ms))).toBeLessThan(50);
    }
    const total = parts.reduce((n, p) => n + Number(p.duration_ms), 0);
    expect(Math.abs(total - audio.durationMs)).toBeLessThan(100);
    const al = await call('GET', `/api/v1/editions/${editionId}/alignment`);
    expect(al.json.spans).toHaveLength(before.spans);
  }

  it('stores a long narration as parts, one track per part in whole-book time', async () => {
    ctx.config.audiobookMaxPartMs = 1; // every chapter "too long" for one file
    try {
      const { jobId } = await startJob('fish-audio/s3-pro', 'bf322df2096a46f18c579d0baa36f41d');
      expect(await runNarrationJob(ctx, jobId)).toBe('done');
      const [job] = await ctx.sql<{ edition_id: string }[]>`
        select payload->>'editionId' as edition_id from jobs where id = ${jobId}::uuid`;
      const spans = (await call('GET', `/api/v1/editions/${job!.edition_id}/alignment`)).json.spans;
      await expectPlaysAsParts(job!.edition_id, { spans: spans.length });
    } finally {
      delete ctx.config.audiobookMaxPartMs;
    }
  });

  it('splits a narration saved earlier as one long file, and only once', async () => {
    const detail = (await call('GET', `/api/v1/books/${bookId}`)).json;
    const sarah = detail.editions.find((e: any) => e.title === 'AI narration · Sarah');
    const [single] = await partsOf(sarah.id);
    expect(await partsOf(sarah.id)).toHaveLength(1);
    const spans = (await call('GET', `/api/v1/editions/${sarah.id}/alignment`)).json.spans;
    const before = (await call('GET', `/api/v1/books/${bookId}`)).json.editions.length;

    expect(await splitLongNarrations(ctx, 1)).toBeGreaterThanOrEqual(1);
    await expectPlaysAsParts(sarah.id, { spans: spans.length });
    expect(existsSync(single!.abs)).toBe(false); // the old single file is gone
    const after = (await call('GET', `/api/v1/books/${bookId}`)).json;
    expect(after.editions).toHaveLength(before);
    expect(after.readAlong.audioEditionId).toBeTruthy();
    expect(await splitLongNarrations(ctx, 1)).toBe(0);
  });

  it('pauses at the ceiling and resumes after a new ceiling is approved', async () => {
    const { jobId } = await startJob('microsoft/mai-voice-2.1-flash', 'en-GB-Harry');
    await ctx.sql`update jobs set ceiling_usd = 0.006 where id = ${jobId}::uuid`; // a few paragraphs' worth
    const first = calls.length;
    expect(await runNarrationJob(ctx, jobId)).toBe('paused');
    const paused = (await call('GET', `/api/v1/books/${bookId}`)).json.jobs[0];
    expect(paused).toMatchObject({
      id: jobId,
      status: 'paused',
      pauseReason: 'ceiling',
      ceilingUsd: 0.006,
    });
    expect(paused.spentUsd).toBeLessThanOrEqual(0.006);
    expect(paused.suggestedCeilingUsd).toBe(1);
    const done1 = calls.length - first;
    expect(done1).toBeGreaterThan(0);
    expect(done1).toBeLessThan(15);
    // nothing happens without approval
    expect(await runNarrationJob(ctx, jobId)).toBe('skipped');
    expect(
      (await call('POST', `/api/v1/jobs/${jobId}/approve-ceiling`, { ceilingUsd: 0.001 })).json
        .error.code,
    ).toBe('ceiling_too_low');
    const ok = await call('POST', `/api/v1/jobs/${jobId}/approve-ceiling`, { ceilingUsd: 1 });
    expect(ok.json).toMatchObject({ status: 'queued', ceilingUsd: 1 });
    expect(enqueued.at(-1)).toEqual({
      name: 'narration',
      data: { jobId, resume: { ceilingUsd: 1 } },
    });
    expect(await runNarrationJob(ctx, jobId, { resume: { ceilingUsd: 1 } })).toBe('done');
    expect(calls.length - first).toBe(15); // no paragraph paid twice
  });

  it('pauses and keeps the audio when OpenRouter runs out of credit, then resumes', async () => {
    const { jobId } = await startJob('microsoft/mai-voice-2.1-flash', 'en-US-Harper');
    const first = calls.length;
    outOfCredit = () => calls.length - first >= 5;
    try {
      expect(await runNarrationJob(ctx, jobId)).toBe('paused');
    } finally {
      outOfCredit = null;
    }
    const paused = (await call('GET', `/api/v1/books/${bookId}`)).json.jobs[0];
    expect(paused).toMatchObject({ id: jobId, status: 'paused', pauseReason: 'credits' });
    expect(paused.error).toMatch(/credit/i);
    expect(paused.spentUsd).toBeGreaterThan(0);
    const [rows] = await ctx.sql<
      { n: number }[]
    >`select count(*)::int as n from narration_chunks where job_id = ${jobId}::uuid`;
    expect(rows!.n).toBe(5); // the audio made so far is kept
    // resume with the same ceiling once there's credit again
    const ok = await call('POST', `/api/v1/jobs/${jobId}/approve-ceiling`, {
      ceilingUsd: paused.ceilingUsd,
    });
    expect(ok.json.status).toBe('queued');
    expect(ok.json.error).toBeUndefined();
    expect(await runNarrationJob(ctx, jobId, { resume: { ceilingUsd: paused.ceilingUsd } })).toBe(
      'done',
    );
    expect(calls.length - first).toBe(15); // no paragraph paid twice
  });

  it('never runs the same job twice at once', async () => {
    const { jobId } = await startJob('microsoft/mai-voice-2.1-flash', 'en-US-Harper');
    const first = calls.length;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let started = false;
    const a = runNarrationJob(
      ctx,
      jobId,
      {},
      {
        afterChunk: ({ chapter, chunk }) => {
          if (chapter === 0 && chunk === 0) {
            started = true;
            return gate;
          }
        },
      },
    );
    for (let i = 0; i < 400 && !started; i++) await new Promise((r) => setTimeout(r, 25));
    expect(started).toBe(true);
    expect(await runNarrationJob(ctx, jobId)).toBe('skipped');
    release();
    expect(await a).toBe('done');
    expect(calls.length - first).toBe(15);
  });

  it('Stop discards the partial audio and keeps what was spent', async () => {
    const { jobId } = await startJob('microsoft/mai-voice-2.1-flash', 'en-US-Harper');
    const editionsBefore = (await call('GET', `/api/v1/books/${bookId}`)).json.editions.length;
    const first = calls.length;
    let stopped: any;
    const outcome = await runNarrationJob(
      ctx,
      jobId,
      {},
      {
        afterChunk: async ({ chunk }) => {
          if (chunk === 2 && !stopped)
            stopped = (await call('POST', `/api/v1/jobs/${jobId}/cancel`)).json;
        },
      },
    );
    expect(outcome).toBe('cancelled');
    expect(stopped.status).toBe('running'); // stops at the next chunk
    expect(calls.length - first).toBe(3);
    const [j] = await ctx.sql<
      { status: string; spent_usd: number }[]
    >`select status, spent_usd from jobs where id = ${jobId}::uuid`;
    expect(j!.status).toBe('cancelled');
    expect(j!.spent_usd).toBeGreaterThan(0);
    const [u] = await ctx.sql<
      { n: number }[]
    >`select count(*)::int as n from ai_usage where job_id = ${jobId}::uuid`;
    expect(u!.n).toBe(3);
    expect(existsSync(path.join(ctx.config.workDir, 'narration', jobId))).toBe(false);
    const [rows] = await ctx.sql<
      { n: number }[]
    >`select count(*)::int as n from narration_chunks where job_id = ${jobId}::uuid`;
    expect(rows!.n).toBe(0);
    const detail = (await call('GET', `/api/v1/books/${bookId}`)).json;
    expect(detail.editions.length).toBe(editionsBefore);
    expect(detail.jobs).toEqual([]);
    // a paused or queued job stops right away
    const q = await startJob('microsoft/mai-voice-2.1-flash', 'en-US-Harper');
    expect((await call('POST', `/api/v1/jobs/${q.jobId}/cancel`)).json.status).toBe('cancelled');
  });

  it('resumes after a restart from the last checkpoint without paying twice', async () => {
    const { jobId } = await startJob('microsoft/mai-voice-2.1-flash', 'en-US-Harper');
    const first = calls.length;
    // "crash" in the second chapter: the first run never returns (as if the worker died)
    let hung = false;
    void runNarrationJob(
      ctx,
      jobId,
      {},
      {
        heartbeatMs: 3_600_000,
        noLock: true, // a dead worker's lock goes with its connection
        afterChunk: ({ chapter, chunk }) => {
          if (chapter === 1 && chunk === 1) {
            hung = true;
            return new Promise<void>(() => {});
          }
        },
      },
    );
    for (let i = 0; i < 400 && !hung; i++) await new Promise((r) => setTimeout(r, 50));
    expect(hung).toBe(true);
    const beforeRestart = calls.length - first;
    expect(beforeRestart).toBe(8 + 2); // chapter 1 (8 paragraphs) + 2 of chapter 2
    const files = readdirSync(path.join(ctx.config.workDir, 'narration', jobId));
    expect(files).toContain('ch0000.m4a'); // chapter 1 was finished and checkpointed

    // the restarted worker picks the job up again
    expect(await runNarrationJob(ctx, jobId)).toBe('done');
    expect(calls.length - first).toBe(15);
    const detail = (await call('GET', `/api/v1/books/${bookId}`)).json;
    expect(detail.jobs).toEqual([]);
    const al = await call('GET', `/api/v1/editions/${detail.readAlong.audioEditionId}/alignment`);
    expect(al.json.spans).toHaveLength(15);
  });
});
