/**
 * The narrate-book skill, end to end: its Python script runs against a real server and a stand-in
 * text-to-speech service, and the chapters it makes are added over the API. No paid calls.
 */
import { execFile, execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  statSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vite-plus/test';
import type { AppCtx } from '../src/services/context.js';
import { ownDatabase } from './database.js';
import { PaidGate } from './paid-gate.js';
import { startSkillServer } from './skill-server.js';
import { signLink } from '../src/services/tokens.js';

const own = ownDatabase('narrate');
let gate: PaidGate;
/** How long the service takes */
let slowMs = 0;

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
let ctx: AppCtx;
let skill: Awaited<ReturnType<typeof startSkillServer>>;
let call: (typeof skill)['call'];
let origin = '';
let tokenId = '';
let bookId = '';
let ebookId = '';
let work = '';
let ebook: any;

let speech: Server;
let speechUrl = '';
const sent: { path: string; body: any; auth: string }[] = [];
/** The next answers: a status, 'short' for a recording that stops early, 'garbled' for word times that
 * aren't of the text; 'ok' when it runs out. */
let next: (number | 'short' | 'garbled' | 'ok')[] = [];

const tone = (s: number) =>
  execFileSync(
    'ffmpeg',
    `-v error -f lavfi -i sine=frequency=300:duration=${s} -ac 1 -b:a 32k -f mp3 -`.split(' '),
    { maxBuffer: 1e8 },
  );

/** The words as a service times them: not quite as they were written. Apostrophes come back straight,
 * a closing quote is a word of its own, dashes end a word, a year is read out, and Japanese, with no spaces, comes a few letters at a time. */
const wordsOf = (text: string): string[] =>
  text
    .replaceAll('.’', ". '")
    .replaceAll('’', "'")
    .replaceAll('1984', 'nineteen eighty four')
    .match(/[぀-鿿。]{1,3}|[^\s—぀-鿿。]+/g)!;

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
    req.on('end', async () => {
      if (!(await gate.lets(req, Buffer.concat(parts), res))) return;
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
      if (slowMs) await new Promise((r) => setTimeout(r, slowMs));
      if (typeof what === 'number') return send(what, { error: { message: 'not now' } });
      const tokens = wordsOf(body.input ?? body.text);
      const heard =
        what === 'short'
          ? tokens.slice(0, 3)
          : what === 'garbled'
            ? tokens.map(() => 'zzz')
            : tokens;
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

  skill = await startSkillServer(own, root);
  ({ ctx, origin, call } = skill);
  gate = new PaidGate(ctx);
  bookId = (await call('GET', '/books')).json.items[0].id;
  ebookId = (await call('GET', `/books/${bookId}`)).json.editions[0].id;
  tokenId = (await call('POST', '/access-tokens', { name: 'Agent', scope: 'write' })).json.item.id;
  ebook = (await call('GET', `/editions/${ebookId}/work-file`)).json;
  writeFileSync(book(), JSON.stringify(ebook));
  work = path.join(root, 'work');
});

afterAll(async () => {
  speech?.close();
  await skill?.close();
});

beforeEach(() => {
  slowMs = 0;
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
    const unnamed =
      `run ${book()} --work ${work} --service openrouter --base-url ${speechUrl}`.split(' ');
    // No model is picked for anyone: the free one's provider may keep the text.
    expect((await python([...unnamed, '--voice', 'Laura', '--max-cost', '1'])).out).toContain(
      'required: --model',
    );
    const base = [...unnamed, '--model', 'fish-audio/s3-pro'];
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
    expect(r.out).toContain('Reported cost of these chapters: $0.0060');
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
    expect(first.out).toContain('add_book as files');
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
    const a = await python(
      args(eleven, '--service elevenlabs --model eleven_v4_turbo --voice abc123'),
      {
        ELEVENLABS_API_KEY: 'xi-test',
      },
    );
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

/** Books that are only a work file, which is all the script reads. */
describe('narrate.py, with what real books do', () => {
  type Line = [href: string, chapter: string, text: string, role?: 'heading' | 'table'];
  const workFile = (name: string, lines: Line[]) => {
    const dir = path.join(root, name);
    mkdirSync(dir);
    const file = path.join(dir, 'ebook.json');
    const paragraphs = lines.map(([href, chapter, text, role], para) => ({
      href,
      para,
      chapter,
      text,
      ...(role ? { role } : {}),
    }));
    writeFileSync(
      file,
      JSON.stringify({ kind: 'ebook', bookTitle: 'Made up', authors: ['Nobody'], paragraphs }),
    );
    const args = (command: string, more = '') =>
      `${command} ${file} --work ${dir} ${more}`.trim().split(' ');
    return {
      dir,
      plan: (more = '') => python(args('plan', more)),
      record: (more = '') =>
        python(
          args(
            'run',
            `--service openrouter --model fish-audio/s3-pro --base-url ${speechUrl} --voice Laura --max-cost 1 ${more}`,
          ),
          { OPENROUTER_API_KEY: 'sk-test-key' },
        ),
      /** [text under the highlight, when it starts] */
      spans: () =>
        readAlong(dir).spans.map((x: any) => [
          paragraphs[x.para]!.text.slice(x.start, x.end),
          x.startMs,
        ]),
    };
  };
  const at = (word: number) => word * WORD_S * 1000;
  const near = (spans: [string, number][], expected: [string, number][]) => {
    expect(spans.map((x) => x[0])).toEqual(expected.map((x) => x[0]));
    for (const [i, [text, ms]] of expected.entries())
      expect(Math.abs(spans[i]![1] - ms), `${text} starts at ${spans[i]![1]}`).toBeLessThan(60);
  };

  it('keeps the highlight with the voice when the words come back written differently', async () => {
    const book = workFile('drift', [
      [
        'a.xhtml',
        'One',
        "It’s the first thing they notice. It's the second thing they forget. It’s the third thing they ask about. " +
          "It's the last thing they say. They left in 1984—alone. Nobody minded at all, and the evening went on. " +
          'Someone said ‘not today.’ Then they all went home.',
      ],
    ]);
    const r = await book.record();
    expect(r.code, r.out).toBe(0);
    expect(r.out).not.toContain('look wrong');
    near(book.spans(), [
      ['It’s the first thing they notice.', at(0)],
      ["It's the second thing they forget.", at(6)],
      ['It’s the third thing they ask about.', at(12)],
      ["It's the last thing they say.", at(19)],
      ['They left in 1984—alone.', at(25)],
      // “1984” was said as three words and the dash ended one: seven in all.
      ['Nobody minded at all, and the evening went on.', at(32)],
      ['Someone said ‘not today.’', at(41)],
      // After the closing quote, which was timed on its own.
      ['Then they all went home.', at(46)],
    ]);
  });

  it('places words in writing without spaces', async () => {
    const lines = ['彼は家に帰った。', '彼女はずっと待っていた。', '雨が降った。'];
    const book = workFile(
      'japanese',
      lines.map((text): Line => ['a.xhtml', '一', text]),
    );
    const r = await book.record();
    expect(r.code, r.out).toBe(0);
    near(
      book.spans(),
      lines.map((text, i) => [text, at([0, 3, 7][i]!)]),
    );
  });

  it('says when the timed words aren’t of the text', async () => {
    const book = workFile('garbled', [
      [
        'a.xhtml',
        'One',
        'The quiet harbour waited for the morning tide to come in. '.repeat(3).trim(),
      ],
    ]);
    next = ['garbled'];
    const r = await book.record();
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/look wrong\. Listen to them:\n.*match only 0% of the text/);
    expect(sent).toHaveLength(1);
  });

  it('reads a chapter number set as a drop cap, sending only that again', async () => {
    const chapter: Line[] = [
      ['a.xhtml', 'One', 'A start', 'heading'],
      ['a.xhtml', 'One', 'The morning was grey and nothing much happened.'],
      ['b.xhtml', 'Two', '2', 'table'],
      ['b.xhtml', 'Two', 'Apples', 'table'],
      ['b.xhtml', 'Two', 'The afternoon was no different.'],
    ];
    // As it was recorded before, when the number was left out as a table.
    const before = workFile('before', chapter);
    expect((await before.record()).code).toBe(0);
    const [heading] = sent.map((x) => x.body.input);
    sent.length = 0;

    const book = workFile('dropcap', [
      ['a.xhtml', 'One', 'Chapter', 'table'],
      ['a.xhtml', 'One', 'I', 'table'],
      ...chapter,
    ]);
    // The same folder, with the chapter as the work file has it.
    writeFileSync(
      path.join(before.dir, 'ebook.json'),
      readFileSync(path.join(book.dir, 'ebook.json')),
    );
    const r = await before.record();
    expect(r.code, r.out).toBe(0);
    expect(sent.map((x) => x.body.input)).toEqual(['Chapter 1.']);
    expect(heading).toContain('A start.');
    const spans = readAlong(before.dir).spans;
    expect(spans[0]).toMatchObject({ para: 1, start: 0, end: 1, startMs: 0 });
    // A number that begins a real table is still part of it.
    const planned = await before.plan();
    expect(planned.out).toMatch(/2\. Two .*7 characters in tables left out/);
    expect(planned.out).not.toMatch(/1\. One .*tables/);
  });

  it('leaves out the paragraphs asked for, and remembers them', async () => {
    const book = workFile('leave-out', [
      ['title.xhtml', 'Section 1', 'A Made Up Book'],
      ['toc.xhtml', 'Section 1', 'Contents', 'heading'],
      ['toc.xhtml', 'Section 1', 'One. Two. Three.'],
      ['toc.xhtml', 'Section 1', 'Foreword', 'heading'],
      ['toc.xhtml', 'Section 1', 'A friend wrote this part.'],
      ['a.xhtml', 'One', 'The morning was grey.'],
      ['index.xhtml', 'One', 'apples, 3, 9, 27'],
    ]);
    const first = await book.plan();
    expect(first.out).toContain('¶1-1 A Made Up Book');
    expect(first.out).toContain('¶2-3 Contents');
    expect(first.out).toContain('¶4-5 Foreword');
    expect(first.out).toContain('¶7-7 apples');

    const planned = await book.plan('--leave-out 2-3,7');
    expect(planned.out).toContain('– ¶2-3 Contents');
    expect(planned.out).toContain('characters left out with --leave-out');
    // Neither needs it said again.
    const r = await book.record();
    expect(r.code, r.out).toBe(0);
    expect(sent.map((x) => x.body.input).join(' ')).toBe(
      'A Made Up Book\n\nForeword.\n\nA friend wrote this part. The morning was grey.',
    );
    expect(r.out).toContain('Left out on purpose: paragraphs 2-3,7.');
    const read = 'A Made Up BookForewordA friend wrote this part.The morning was grey.'.length;
    const all = read + 'ContentsOne. Two. Three.apples, 3, 9, 27'.length;
    expect(r.out).toContain(`covers ${((100 * read) / all).toFixed(1)}% of the whole ebook`);
    expect((await book.plan()).out).toContain('Leaving out paragraphs 2-3,7');

    expect((await book.plan('--leave-out=')).out).not.toContain('Leaving out');
    expect((await book.plan('--leave-out two')).out).toContain('--leave-out takes numbers');
  });

  it('drops a chapter made earlier and now left out whole, unless Carrel has it', async () => {
    const book = workFile('dropped', [
      ['a.xhtml', 'One', 'The morning was grey.'],
      ['b.xhtml', 'Two', 'The afternoon was no different.'],
    ]);
    expect((await book.record()).code).toBe(0);
    const recordings = () => readdirSync(path.join(book.dir, 'recordings')).length;
    const paid = recordings();
    const covered = () => readAlong(book.dir).spans.map((x: any) => x.para);
    sent.length = 0;

    // In Carrel already: it stays, so that the read-along still fits the audiobook there.
    const uploaded = path.join(book.dir, 'uploaded.json');
    writeFileSync(uploaded, JSON.stringify({ 1: { added: true } }));
    const held = await book.record('--leave-out 1');
    expect(held.out).toContain('1. One is left out now, but it');
    expect(covered()).toEqual([0, 1]);

    rmSync(uploaded);
    expect((await book.record()).code).toBe(0);
    expect(covered()).toEqual([1]);
    expect(existsSync(path.join(book.dir, 'chapters/001.m4a'))).toBe(true);
    expect(recordings()).toBe(paid);
    expect(sent).toHaveLength(0);
  });

  it('Ask Carrel spends what was agreed to and no more, and goes on after the next yes', async () => {
    const dir = path.join(root, 'ask');
    const record = () =>
      python(
        `run ${book()} --work ${dir} --ask-carrel --base-url ${speechUrl} --voice Laura --max-cost 5`.split(
          ' ',
        ),
        { OPENROUTER_API_KEY: '' },
      );
    const none = await record();
    expect(none.code).toBe(1);
    expect(none.out).toContain('Tell the user to try again later. (It never does without a yes');
    expect(sent).toHaveLength(0);

    await gate.agree('narrate', 0.003);
    const some = await record();
    expect(some.code).toBe(1);
    expect(some.out).toContain('Call ask_about_cost for the rest');
    expect(sent.length).toBeGreaterThan(0);
    expect(await gate.spent()).toBeLessThanOrEqual(0.003);

    await gate.agree('narrate', 1);
    const rest = await record();
    expect(rest.code, rest.out).toBe(0);
    expect(rest.out).toContain('3 chapter(s) in');
    // Each piece once, although it was stopped, and the real cost is what the service said.
    const inputs = sent.map((x) => x.body.input);
    expect(new Set(inputs).size).toBe(inputs.length);
    expect(rest.out).toContain(
      `Reported cost of these chapters: $${(0.002 * inputs.length).toFixed(4)}`,
    );
    const bytes = inputs.reduce((n, text) => n + Buffer.byteLength(text), 0);
    expect(await gate.spent()).toBeCloseTo((0.015 * bytes) / 1000, 6);
  });

  it('Ask Carrel stops in time, and goes on without paying or building twice', async () => {
    const dir = path.join(root, 'long');
    const record = (minutes = '') =>
      python(
        `run ${book()} --work ${dir} --ask-carrel ${minutes} --base-url ${speechUrl} --voice Laura --max-cost 5`
          .split(' ')
          .filter(Boolean),
      );
    await gate.agree('narrate', 1);
    slowMs = 1500;
    const first = await record('0.02');
    slowMs = 0;
    expect(first.code, first.out).toBe(0);
    expect(first.out).toMatch(/1 of 4 pieces recorded, 0 of 3 chapters ready\.\nNot done yet\./);
    const second = await record();
    expect(second.code, second.out).toBe(0);
    expect(second.out).toContain('3 chapter(s) in');
    expect(sent).toHaveLength(4);
    const chapters = path.join(dir, 'chapters');
    const made = () => readdirSync(chapters).map((f) => statSync(path.join(chapters, f)).mtimeMs);
    const before = made();
    expect((await record()).code).toBe(0);
    expect(made()).toEqual(before);
    expect(sent).toHaveLength(4);
  });

  it('waits for the work folder and resumes saved pieces after SIGKILL', async () => {
    const dir = path.join(root, 'killed');
    const args = [
      'run',
      book(),
      '--work',
      dir,
      '--base-url',
      speechUrl,
      '--voice',
      'Laura',
      '--max-cost',
      '5',
    ];
    await gate.agree('narrate', 1);
    slowMs = 1500;
    expect((await python([...args, '--ask-carrel', '0.02'])).out).toContain(
      '1 of 4 pieces recorded',
    );
    const saved = sent[0]!.body.input;

    const child = execFile('python3', [NARRATE, ...args, '--ask-carrel']);
    const exited = new Promise((resolve) => child.once('exit', resolve));
    let repeat!: Promise<{ code: number; out: string }>;
    try {
      await expect.poll(() => sent.length).toBeGreaterThan(1);
      let output = '';
      repeat = new Promise((resolve) => {
        const waiting = execFile(
          'python3',
          [NARRATE, ...args, '--ask-carrel'],
          (e, stdout, stderr) => resolve({ code: e ? 1 : 0, out: stdout + stderr }),
        );
        waiting.stdout!.on('data', (chunk) => (output += chunk));
      });
      await expect.poll(() => output).toContain('Waiting for the earlier run…');
    } finally {
      child.kill('SIGKILL');
      await exited;
      slowMs = 0;
    }

    const resumed = await repeat;
    expect(resumed.code, resumed.out).toBe(0);
    expect(resumed.out).toContain('Reported cost of these chapters: $0.0080.');
    expect(sent.filter((request) => request.body.input === saved)).toHaveLength(1);
  });

  it('waits for an overlapping run and reuses all its pieces', async () => {
    const dir = path.join(root, 'overlap');
    const args =
      `run ${book()} --work ${dir} --ask-carrel --base-url ${speechUrl} --voice Laura --max-cost 5`.split(
        ' ',
      );
    await gate.agree('narrate', 1);
    slowMs = 1500;
    const first = python(args);
    await expect.poll(() => sent.length).toBeGreaterThan(0);
    const repeat = await python(args);
    expect((await first).code).toBe(0);
    expect(repeat.code, repeat.out).toBe(0);
    expect(repeat.out).toContain('Waiting for the earlier run…');
    expect(sent).toHaveLength(4);
    expect(new Set(sent.map((request) => request.body.input)).size).toBe(4);
  });

  describe('Ask Carrel', () => {
    const run = (dir: string, more = '') =>
      python(
        `run ${book()} --work ${path.join(root, dir)} --base-url ${speechUrl} --voice Laura --max-cost 5 --ask-carrel ${more}`
          .split(' ')
          .filter(Boolean),
      );
    const chapter = (dir: string, n: number) =>
      JSON.parse(readFileSync(path.join(root, dir, `chapters/00${n}.json`), 'utf8'));
    beforeEach(() => gate.agree('narrate', 1));
    afterEach(() => {
      slowMs = 0;
      gate.down = 0;
    });

    it('asks for more money only when it is used up, not when Carrel is down', async () => {
      gate.down = 2;
      const short = await run('down', '--chapters 3');
      expect(short.code, short.out).toBe(0);
      gate.down = 1000;
      const long = await run('down', '--chapters 4');
      expect(long.code).toBe(1);
      expect(long.out).toContain('try again later');
      expect(long.out).not.toContain('used up');
    });

    it('sends every speed in the one way that Carrel lets out', async () => {
      for (const speed of ['1', '2', '1.10']) {
        const { code, out } = await run(`speed${speed}`, `--chapters 3 --speed ${speed}`);
        expect(code, out).toBe(0);
        expect(sent.at(-1)!.body.speed).toBe(Number(speed));
      }
    });

    it('puts a chapter together only after a second try', async () => {
      next = ['short'];
      slowMs = 1500;
      const { code, out } = await run('second', '--chapters 2');
      expect(code, out).toBe(0);
      expect(out).not.toContain('look wrong');
      expect(chapter('second', 2).costUsd).toBeCloseTo(0.002 * sent.length);
      expect(new Set(sent.map((x) => x.body.input)).size).toBe(sent.length - 1);
    });

    it('starts nothing when the time is up, and tries again in the next run', async () => {
      next = ['short'];
      slowMs = 1500;
      const first = await run('late', '0.02 --chapters 2');
      expect(first.code, first.out).toBe(0);
      expect(first.out).toMatch(/^0 of \d pieces recorded.*\nNot done yet\./m);
      expect(sent).toHaveLength(1);
      // Busy, and no time left to wait for it
      next = [503];
      expect((await run('late', '0.02 --chapters 2')).out).toContain('Not done yet.');
      expect(sent).toHaveLength(2);
      slowMs = 0;
      const last = await run('late', '--chapters 2');
      expect(last.code, last.out).toBe(0);
      expect(last.out).not.toContain('look wrong');
      expect(sent[2]!.body.input).toBe(sent[0]!.body.input);
      // Both tries were paid for.
      expect(chapter('late', 2).costUsd).toBeCloseTo(0.002 * (sent.length - 1));
    });
  });
});
