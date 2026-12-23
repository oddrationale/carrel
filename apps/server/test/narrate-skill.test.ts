/**
 * The narrate-book skill, end to end: its Python script runs against a real server and a stand-in
 * text-to-speech service, and the chapters it makes are added over the API. No paid calls.
 */
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { strToU8, zipSync } from 'fflate';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vite-plus/test';
import { loadConfig } from '../src/config.js';
import { connect, runMigrations, type Database } from '../src/db/index.js';
import { createApp } from '../src/api/app.js';
import type { AppCtx } from '../src/services/context.js';
import { system } from './people.js';
import { signLink } from '../src/services/tokens.js';
import { runScan } from '../src/worker/index.js';

const NARRATE = path.resolve(
  import.meta.dirname,
  '../../../skills/narrate-book/scripts/narrate.py',
);
const WORD_S = 0.3;

const PAGES: Record<string, string> = {
  'copyright.xhtml':
    '<body epub:type="copyright-page"><h2>Copyright</h2><p>All rights reserved.</p></body>',
  'c1.xhtml':
    '<body><h2>I</h2><p>Sir Walter Elliot 😀 of Kellynch Hall was a man who never took up any book.<a epub:type="noteref" href="#n1">1</a> He was vain [very vain].</p>' +
    '<ul><li>• First, his rank</li></ul><p>* * *</p><img src="a.jpg" alt="A portrait of Sir Walter"/><p>Anne was his second daughter.</p>' +
    '<table><tr><td>Born</td><td>1760</td></tr></table><aside epub:type="footnote" id="n1"><p>1. Nor any newspaper.</p></aside></body>',
  'c2.xhtml':
    '<body><h2>CHAPTER II. The Sea</h2><p>Captain Wentworth had been lucky in his profession.</p></body>',
  'c3.xhtml': '<body><h2>Chapter III</h2><p>They met again at Lyme.</p></body>',
};
const TOC = {
  'copyright.xhtml': 'Copyright',
  'c1.xhtml': 'I',
  'c2.xhtml': 'II. The Sea',
  'c3.xhtml': 'III',
};

function makeEpub(file: string) {
  const names = Object.keys(PAGES);
  const each = (f: (n: string, i: number) => string) => names.map(f).join('');
  const ns = 'xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"';
  writeFileSync(
    file,
    zipSync({
      mimetype: [strToU8('application/epub+zip'), { level: 0 }],
      'META-INF/container.xml': strToU8(
        '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
      ),
      'content.opf': strToU8(
        `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:7b3c8e0a-1111-2222-3333-444455556668</dc:identifier><dc:title>Persuasion</dc:title><dc:creator>Jane Austen</dc:creator><dc:language>en</dc:language></metadata><manifest><item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/>${each((n, i) => `<item id="i${i}" href="${n}" media-type="application/xhtml+xml"/>`)}</manifest><spine>${each((_, i) => `<itemref idref="i${i}"/>`)}</spine></package>`,
      ),
      'nav.xhtml': strToU8(
        `<html ${ns}><body><nav epub:type="toc"><ol>${Object.entries(TOC)
          .map(([h, t]) => `<li><a href="${h}">${t}</a></li>`)
          .join('')}</ol></nav></body></html>`,
      ),
      ...Object.fromEntries(
        Object.entries(PAGES).map(([n, b]) => [
          n,
          strToU8(`<?xml version="1.0"?><html ${ns}><head><title>c</title></head>${b}</html>`),
        ]),
      ),
    }),
  );
}

let root = '';
let admin: postgres.Sql;
let dbName = '';
let db: Database;
let ctx: AppCtx;
let server: ReturnType<typeof serve>;
let origin = '';
let session = '';
let tokenId = '';
let bookId = '';
let ebookId = '';
let work = '';
let ebook: any;

let speech: Server;
let speechUrl = '';
const sent: { path: string; body: any; auth: string }[] = [];
/** The next answers: a status, 'short' for a recording that stops early; 'ok' when it runs out. */
let next: (number | 'short' | 'ok')[] = [];

const tone = (s: number) =>
  execFileSync(
    'ffmpeg',
    `-v error -f lavfi -i sine=frequency=300:duration=${s} -ac 1 -b:a 32k -f mp3 -`.split(' '),
    { maxBuffer: 1e8 },
  );

async function call(method: string, url: string, body?: unknown) {
  const res = await fetch(`${origin}/api/v1${url}`, {
    method,
    headers: {
      ...(session ? { authorization: `Bearer ${session}` } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, json: (await res.json().catch(() => null)) as any };
}

const python = (args: string[], env: Record<string, string> = {}) =>
  new Promise<{ code: number; out: string }>((resolve) => {
    execFile(
      'python3',
      [NARRATE, ...args],
      { env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', ...env } },
      (e, stdout, stderr) =>
        resolve({ code: e ? Number(e.code) || 1 : 0, out: `${stdout}${stderr}` }),
    );
  });

const book = () => path.join(root, 'ebook.json');
const run = (args: string, dir = work) =>
  python(
    `run ${book()} --work ${dir} --service openrouter --model fish-audio/s3-pro --base-url ${speechUrl} ${args}`.split(
      ' ',
    ),
    { OPENROUTER_API_KEY: 'sk-test-key' },
  );
const readAlong = (dir = work) =>
  JSON.parse(readFileSync(path.join(dir, 'read-along.json'), 'utf8'));
/** The book's text under a span, counted as the reader does. */
const said = (s: any) =>
  ebook.paragraphs
    .find((p: any) => p.href === s.href && p.para === s.para)
    .text.slice(s.start, s.end);
const upload = async (args: string[] = []) => {
  const { key } = signLink(ctx, tokenId, 'upload', '*');
  const link = `${origin}/api/v1/uploads?k=${key}`;
  const r = await python(['upload', '--work', work, '--link', link, ...args]);
  expect(r.code, r.out).toBe(0);
  const lines = r.out.split('\n');
  const list = lines.find((l) => l.startsWith('['));
  return { out: r.out, chapters: list ? (JSON.parse(list) as any[]) : [] };
};

beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), 'carrel-narrate-'));
  const sources = path.join(root, 'sources');
  mkdirSync(sources);
  makeEpub(path.join(sources, 'persuasion.epub'));
  speech = createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on('data', (c: Buffer) => parts.push(c));
    req.on('end', () => {
      const send = (status: number, json: unknown) => {
        res.writeHead(status, {
          'content-type': 'application/json',
          'retry-after': '0',
          'x-generation-id': 'gen-1',
        });
        res.end(JSON.stringify(json));
      };
      if (req.url!.includes('/generation')) return send(200, { data: { total_cost: 0.002 } });
      const body = JSON.parse(Buffer.concat(parts).toString());
      const auth = String(req.headers.authorization ?? req.headers['xi-api-key'] ?? '');
      sent.push({ path: req.url!, body, auth });
      const what = next.shift() ?? 'ok';
      if (typeof what === 'number') return send(what, { error: { message: 'not now' } });
      const tokens = (body.input ?? body.text).split(/\s+/) as string[];
      const heard = what === 'short' ? tokens.slice(0, 3) : tokens;
      const audio = tone(heard.length * WORD_S).toString('base64');
      if (req.url!.includes('with-timestamps')) {
        const alignment: any = {
          characters: [],
          character_start_times_seconds: [],
          character_end_times_seconds: [],
        };
        for (const [i, w] of heard.entries())
          for (const ch of `${w} `) {
            alignment.characters.push(ch);
            alignment.character_start_times_seconds.push(i * WORD_S);
            alignment.character_end_times_seconds.push(i * WORD_S + 0.2);
          }
        return send(200, { audio_base64: audio, alignment });
      }
      if (!body.timestamp_granularities) {
        res.writeHead(200, { 'content-type': 'audio/mpeg' });
        return res.end(Buffer.from(audio, 'base64'));
      }
      const timed = heard.map((text, i) => ({ text, start: i * WORD_S, end: i * WORD_S + 0.2 }));
      return send(200, { audio, media_type: 'audio/mpeg', words: timed });
    });
  });
  await new Promise<void>((r) => speech.listen(0, '127.0.0.1', r));
  speechUrl = `http://127.0.0.1:${(speech.address() as AddressInfo).port}/api/v1`;

  const baseUrl = inject('dbUrl');
  dbName = `carrel_narrate_${process.pid}`;
  admin = postgres(baseUrl, { max: 1, onnotice: () => {} });
  await admin.unsafe(`drop database if exists ${dbName}`);
  await admin.unsafe(`create database ${dbName}`);
  const databaseUrl = baseUrl.replace(/\/[^/?]+(\?|$)/, `/${dbName}$1`);
  const config = {
    ...loadConfig({}),
    databaseUrl,
    libraryDir: path.join(root, 'library'),
    sourcesDir: sources,
    webDir: path.join(root, 'no-web'),
    readerDir: path.join(root, 'no-reader'),
    backupDir: path.join(root, 'backups'),
    uploadDir: path.join(root, 'uploads'),
    autoSource: true,
  };
  await runMigrations(databaseUrl, config.migrationsDir);
  db = connect(databaseUrl, { max: 4 });
  ctx = { sql: db.sql, config, enqueue: async () => 'id' };
  const app = createApp(ctx);
  await new Promise<void>((r) => {
    server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, () => r());
  });
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  config.publicUrl = origin;
  const owner = { email: 'o@example.com', password: 'a-long-password' };
  await call('POST', '/setup', { name: 'Owner', code: ctx.setupCode, ...owner });
  session = (await call('POST', '/auth/login', { ...owner, kind: 'device' })).json.token;
  await runScan(system(ctx), null, (await call('GET', '/sources')).json[0].id);
  bookId = (await call('GET', '/books')).json.items[0].id;
  ebookId = (await call('GET', `/books/${bookId}`)).json.editions[0].id;
  tokenId = (await call('POST', '/access-tokens', { name: 'Agent', scope: 'write' })).json.item.id;
  ebook = (await call('GET', `/editions/${ebookId}/work-file`)).json;
  writeFileSync(book(), JSON.stringify(ebook));
  work = path.join(root, 'work');
});

afterAll(async () => {
  server?.close();
  speech?.close();
  await db?.close();
  if (admin) {
    await admin.unsafe(`drop database if exists ${dbName} with (force)`).catch(() => {});
    await admin.end();
  }
  if (root) rmSync(root, { recursive: true, force: true });
});

beforeEach(() => {
  sent.length = 0;
  next = [];
});

describe('the work file', () => {
  it('says what isn’t ordinary text', () => {
    const c1 = ebook.paragraphs.filter((p: any) => p.href === 'c1.xhtml');
    expect(c1[0]).toMatchObject({ text: 'I', role: 'heading' });
    // The marker's place counts the emoji as two, as JavaScript does.
    const [[a, b]] = c1[1].noterefs;
    expect(c1[1].text.slice(a, b)).toBe('1');
    expect(c1[1].text.slice(0, a)).toMatch(/any book\.$/);
    expect(c1.filter((p: any) => p.role === 'table').map((p: any) => p.text)).toEqual([
      'Born',
      '1760',
    ]);
    expect(c1.at(-1)).toMatchObject({ role: 'note', text: '1. Nor any newspaper.' });
    expect(ebook.documents).toContainEqual({ href: 'copyright.xhtml', types: ['copyright-page'] });
    const [image] = ebook.images;
    expect(image.alt).toBe('A portrait of Sir Walter');
    expect(c1.find((p: any) => p.para === image.para).text).toBe('Anne was his second daughter.');
  });
});

describe('narrate.py', () => {
  it('plans without sending anything', async () => {
    const r = await python(['plan', book(), '--work', work]);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/^– 1\. Copyright/m);
    expect(r.out).toMatch(
      /^ {2}2\. I · .*tables left out.*footnotes left out.*1 image description/m,
    );
    expect(r.out).toContain('To read: 3 section(s)');
    expect(r.out).toContain('s3-pro:free: free, with a daily limit');
    expect(sent).toHaveLength(0);
  });

  it('won’t run without a key, a known voice or a limit, and stops at the limit', async () => {
    const base = `run ${book()} --work ${work} --service openrouter --base-url ${speechUrl}`.split(
      ' ',
    );
    const noKey = await python([...base, '--voice', 'Laura', '--max-cost', '1'], {
      OPENROUTER_API_KEY: '',
    });
    expect(noKey.out).toContain('Set OPENROUTER_API_KEY');
    expect((await python([...base, '--voice', 'Laura'])).out).toContain('--max-cost');
    expect((await run('--voice Nobody --max-cost 1')).out).toContain('no voice “Nobody”');
    const low = await run('--voice Laura --max-cost 0.0001');
    expect(low.code).toBe(1);
    expect(low.out).toContain('would go past --max-cost');
    expect(sent).toHaveLength(0);
  });

  it('records a chapter, reads it well, and never pays twice', async () => {
    writeFileSync(path.join(root, 'say.txt'), '# names\nKellynch => Kell-inch\n');
    next = [503, 'short'];
    const args = `--voice laura --chapters 2 --max-cost 1 --say ${path.join(root, 'say.txt')}`;
    const r = await run(args);
    expect(r.code, r.out).toBe(0);
    // Busy, then cut short and recorded again; the piece after the scene break is on its own.
    expect(sent).toHaveLength(4);
    expect(sent[0]!.auth).toBe('Bearer sk-test-key');
    expect(sent[2]!.body).toMatchObject({
      model: 'fish-audio/s3-pro',
      voice: 'e3cd384158934cc9a01029cd7d278634',
      timestamp_granularities: ['word'],
      input:
        'Chapter 1.\n\nSir Walter Elliot 😀 of Kell-inch Hall was a man who never took up any book. He was vain (very vain).\n\nFirst, his rank.',
    });
    expect(sent[3]!.body.input).toBe('Anne was his second daughter.');
    expect(r.out).toContain('Cost of these chapters: $0.0060');
    expect(r.out).not.toContain('look wrong');

    const { granularity, spans } = readAlong();
    expect(granularity).toBe('phrase');
    expect(spans.map(said)).toEqual([
      'I',
      'Sir Walter Elliot 😀 of Kellynch Hall was a man who never took up any book.1',
      'He was vain [very vain].',
      '• First, his rank',
      'Anne was his second daughter.',
    ]);
    const word = (i: number) => i * WORD_S * 1000;
    expect(Math.abs(spans[1].startMs - word(2))).toBeLessThan(60);
    expect(Math.abs(spans[3].startMs - word(23))).toBeLessThan(60);
    // After 26 words and the longer pause of a scene break.
    expect(Math.abs(spans[4].startMs - word(26) - 1200)).toBeLessThan(150);

    sent.length = 0;
    expect((await run(args)).code).toBe(0);
    expect(sent).toHaveLength(0);
    // Without the word list only the piece with the name is made again.
    expect((await run('--voice Laura --chapters 2 --max-cost 1')).code).toBe(0);
    expect(sent.map((s) => s.body.input.includes('Kellynch'))).toEqual([true]);
  });

  it('adds chapters to Carrel in order, and replaces one in another voice', async () => {
    expect((await run('--voice Laura --chapters 3 --max-cost 1')).code).toBe(0);
    rmSync(path.join(work, 'chapters/002.m4a'));
    rmSync(path.join(work, 'chapters/002.json'));
    const provenance = {
      madeBy: 'librarian',
      agent: 'Test',
      service: 'openrouter',
      model: 'fish-audio/s3-pro',
    };
    const first = await upload();
    expect(first.out).toContain('add_edition');
    expect(first.chapters.map((c) => c.title)).toEqual(['II. The Sea']);
    // Running it again before it's added gives the same upload.
    expect((await upload()).chapters).toEqual(first.chapters);
    const made = await call('POST', `/books/${bookId}/editions`, {
      files: first.chapters.map((c) => ({ upload: c.upload_id, title: c.title })),
      chapterAudio: true,
      sourceEditionId: ebookId,
      title: 'AI narration · Laura',
      narrators: ['Laura'],
      extent: 'excerpt',
      provenance,
    });
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    const id = made.json.id;
    expect((await python(['upload', '--work', work, '--added'])).code).toBe(0);
    expect((await upload()).out).toContain('already uploaded and added');

    const add = async (chapters: any[]) => {
      const r = await call('POST', `/editions/${id}/segments`, {
        segments: chapters.map((c) => ({
          upload: c.upload_id,
          title: c.title,
          provenance,
          ...(c.replace ? { replace: c.replace - 1 } : {}),
          ...(c.insert_before ? { at: c.insert_before - 1 } : {}),
        })),
      });
      expect(r.status, JSON.stringify(r.json)).toBe(200);
      await python(['upload', '--work', work, '--added']);
      return r.json.segments.map((s: any) => s.title);
    };
    expect((await run('--voice Laura --max-cost 1')).code).toBe(0);
    const more = await upload();
    expect(more.out).toContain('add_chapter_audio');
    expect(more.chapters).toMatchObject([{ title: 'I', insert_before: 1 }, { title: 'III' }]);
    expect(more.chapters[1].insert_before).toBeUndefined();
    expect(await add(more.chapters)).toEqual(['I', 'II. The Sea', 'III']);

    expect((await run('--voice Adrian --chapters 3 --max-cost 1')).code).toBe(0);
    const again = await upload();
    expect(again.chapters).toMatchObject([{ title: 'II. The Sea', replace: 2 }]);
    expect(await add(again.chapters)).toEqual(['I', 'II. The Sea', 'III']);

    // The read-along's times are those of the finished audiobook.
    const { segments, durationMs } = (await call('GET', `/editions/${id}`)).json;
    const sync = readAlong();
    const start = (href: string) => sync.spans.find((s: any) => s.href === href).startMs;
    for (const [i, href] of ['c1.xhtml', 'c2.xhtml', 'c3.xhtml'].entries())
      expect(Math.abs(start(href) - segments[i].startMs)).toBeLessThan(60);
    expect(sync.spans.at(-1).endMs).toBeLessThanOrEqual(durationMs);
    const added = await call('PUT', `/editions/${id}/alignment`, {
      ...sync,
      ebookEditionId: ebookId,
      provenance,
    });
    expect(added.status, JSON.stringify(added.json)).toBe(200);
  });

  it('works with ElevenLabs directly, and with a service that gives no times', async () => {
    const eleven = path.join(root, 'eleven');
    const args = (dir: string, service: string) =>
      `run ${book()} --work ${dir} --base-url ${speechUrl} --chapters 3 --max-cost 1 ${service}`.split(
        ' ',
      );
    const a = await python(args(eleven, '--service elevenlabs --voice abc123'), {
      ELEVENLABS_API_KEY: 'xi-test',
    });
    expect(a.code, a.out).toBe(0);
    expect(sent[0]).toMatchObject({ auth: 'xi-test', body: { model_id: 'eleven_v4_turbo' } });
    expect(sent[0]!.path).toContain('/text-to-speech/abc123/with-timestamps');
    expect(readAlong(eleven).granularity).toBe('phrase');
    expect(said(readAlong(eleven).spans.at(-1))).toBe(
      'Captain Wentworth had been lucky in his profession.',
    );

    sent.length = 0;
    const local = path.join(root, 'local');
    const b = await python(
      args(local, '--service custom --model kokoro --voice af_heart --price-per-1k 0'),
    );
    expect(b.code, b.out).toBe(0);
    expect(sent.map((s) => s.body.input)).toEqual([
      'Chapter 2. The Sea.',
      'Captain Wentworth had been lucky in his profession.',
    ]);
    const sync = readAlong(local);
    expect(sync.granularity).toBe('paragraph');
    expect(sync.spans).toHaveLength(2);
    expect(Math.abs(sync.spans[1].startMs - (4 * WORD_S * 1000 + 400))).toBeLessThan(100);
    expect(existsSync(path.join(local, 'chapters/003.m4a'))).toBe(true);
  });
});
