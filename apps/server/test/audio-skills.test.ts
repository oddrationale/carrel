/**
 * The transcribe-audiobook and read-along skills, end to end: their Python scripts run against a real
 * server and a stand-in speech service, and what they make is added over the API. No paid calls.
 */
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vite-plus/test';
import type { AppCtx } from '../src/services/context.js';
import { ownDatabase } from './database.js';
import { PaidGate } from './paid-gate.js';
import { startSkillServer } from './skill-server.js';
import { signLink } from '../src/services/tokens.js';

const own = ownDatabase('audio_skills');

const SKILLS = path.resolve(import.meta.dirname, '../../../skills');
const TRANSCRIBE = path.join(SKILLS, 'transcribe-audiobook/scripts/transcribe.py');
const NARRATE = path.join(SKILLS, 'narrate-book/scripts/narrate.py');
const SYNC = path.join(SKILLS, 'read-along/scripts/sync.py');

/** What the book says, and what the narrator is heard to say (each chapter is one track). */
const CHAPTERS = [
  {
    text: [
      'Sir Walter Elliot, of Kellynch Hall, in Somersetshire, was a man who, for his own amusement, never took up any book but the Baronetage.',
      'He found occupation 😀 for an idle hour there; he had been born in 1760. Mr. Shepherd, a civil, cautious lawyer, was his agent.',
    ],
    heard:
      'This is a recording. Chapter one. Sir Walter Elliot, of Kellinch Hall, in Somersetshire, was a man who, for his own amusement, never took up any book but the Baronetage. He found occupation for an idle hour there; he had been born in seventeen sixty. Mister Shepherd, a civil, cautious lawyer, was his agent.',
  },
  {
    text: [
      'Captain Frederick Wentworth had no fortune. He had been lucky in his profession; but spending freely, what had come freely, had realized nothing.',
      'Anne Elliot was nineteen that summer.',
    ],
    heard:
      'Chapter two. Captain Frederick Wentworth had no fortune. He had been lucky in his profession; but spending freely, what had come freely, had realised nothing. Anne Elliot was 19 that summer.',
  },
];
const WORD_S = 0.4;
const words = (s: string) => s.split(' ');
/** Seconds of audio per chapter: its words, evenly spaced. */
const seconds = (i: number) => words(CHAPTERS[i]!.heard).length * WORD_S;

function makeEpub(file: string) {
  const page = (n: number, paras: string[]) =>
    strToU8(
      `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>c</title></head><body><h2>Chapter ${n}</h2>${paras.map((p) => `<p>${p}</p>`).join('')}</body></html>`,
    );
  const each = (f: (n: number) => string) => CHAPTERS.map((_, i) => f(i + 1)).join('');
  writeFileSync(
    file,
    zipSync({
      mimetype: [strToU8('application/epub+zip'), { level: 0 }],
      'META-INF/container.xml': strToU8(
        '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
      ),
      'content.opf': strToU8(
        `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:7b3c8e0a-1111-2222-3333-444455556667</dc:identifier><dc:title>Persuasion</dc:title><dc:creator>Jane Austen</dc:creator><dc:language>en</dc:language></metadata><manifest><item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/>${each((n) => `<item id="c${n}" href="c${n}.xhtml" media-type="application/xhtml+xml"/>`)}</manifest><spine>${each((n) => `<itemref idref="c${n}"/>`)}</spine></package>`,
      ),
      'nav.xhtml': strToU8(
        `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol>${each((n) => `<li><a href="c${n}.xhtml">Chapter ${n}</a></li>`)}</ol></nav></body></html>`,
      ),
      ...Object.fromEntries(CHAPTERS.map((c, i) => [`c${i + 1}.xhtml`, page(i + 1, c.text)])),
    }),
  );
}

let root = '';
let gate: PaidGate;
let ctx: AppCtx;
let skill: Awaited<ReturnType<typeof startSkillServer>>;
let call: (typeof skill)['call'];
let origin = '';
let tokenId = '';
let ebookId = '';
let audioId = '';
let work = '';

// ---- the stand-in speech service
let speech: Server;
let speechUrl = '';
const sent: { path: string; auth: string; type: string; body: Buffer }[] = [];
/** Answers for the next requests, in order; 'ok' when it runs out. */
let next: (number | 'ok' | 'no-times')[] = [];
let cost: number | undefined = 0.001;

async function bodyOf(req: IncomingMessage) {
  const parts: Buffer[] = [];
  for await (const c of req) parts.push(c as Buffer);
  return Buffer.concat(parts);
}

/** Which chapter a piece of audio is, by its length. */
function chapterOf(audio: Buffer): number {
  const f = path.join(root, `heard-${sent.length}`);
  writeFileSync(f, audio);
  const args = '-v error -show_entries format=duration -of csv=p=0'.split(' ');
  const s = Number(execFileSync('ffprobe', [...args, f], { encoding: 'utf8' }));
  return CHAPTERS.map((_, i) => i).sort(
    (a, b) => Math.abs(seconds(a) - s) - Math.abs(seconds(b) - s),
  )[0]!;
}

const python = (script: string, args: string[], env: Record<string, string> = {}) =>
  new Promise<{ code: number; out: string }>((resolve) => {
    execFile(
      'python3',
      [script, ...args],
      { env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', ...env } },
      (e, stdout, stderr) =>
        resolve({ code: e ? Number(e.code) || 1 : 0, out: `${stdout}${stderr}` }),
    );
  });

/** Save an edition's work file through its link, as an agent does with curl. */
async function workFile(id: string, name: string) {
  const { key } = signLink(ctx, tokenId, 'work', id);
  const res = await fetch(`${origin}/api/v1/editions/${id}/work-file?k=${key}`);
  expect(res.status).toBe(200);
  const file = path.join(work, name);
  const text = await res.text();
  writeFileSync(file, text);
  return { file, json: JSON.parse(text) as any };
}

const run = (book: string, args: string[] = []) =>
  python(
    TRANSCRIBE,
    `run ${book} --work ${work} --service openrouter --base-url ${speechUrl} --max-cost 1`
      .split(' ')
      .concat(args),
    { OPENROUTER_API_KEY: 'sk-test-key' },
  );

beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), 'carrel-skills-'));
  const sources = path.join(root, 'sources');
  const album = path.join(sources, 'Persuasion');
  mkdirSync(album, { recursive: true });
  makeEpub(path.join(sources, 'persuasion.epub'));
  CHAPTERS.forEach((_, i) => {
    const tone = `sine=frequency=${300 + i * 100}:duration=${seconds(i)}`;
    const args = `-y -v error -f lavfi -i ${tone} -ac 1 -b:a 32k`.split(' ');
    const tags = [`title=Chapter ${i + 1}`, 'album=Persuasion', 'artist=Jane Austen'];
    const meta = tags.flatMap((t) => ['-metadata', t]);
    execFileSync('ffmpeg', [...args, ...meta, path.join(album, `0${i + 1}.mp3`)]);
  });

  speech = createServer((req, res) => {
    void (async () => {
      const body = await bodyOf(req);
      if (!(await gate.lets(req, body, res))) return;
      if (req.method === 'GET') return void res.writeHead(404).end();
      const type = req.headers['content-type'] ?? '';
      const auth = String(req.headers.authorization ?? req.headers['xi-api-key'] ?? '');
      sent.push({ path: req.url!, auth, type, body });
      const what = next.shift() ?? 'ok';
      const answer = (status: number, json: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json', 'retry-after': '0' });
        res.end(JSON.stringify(json));
      };
      if (typeof what === 'number') return answer(what, { error: { message: 'not now' } });
      let audio: Buffer;
      if (type.includes('json')) {
        audio = Buffer.from(JSON.parse(body.toString()).input_audio.data, 'base64');
      } else {
        const from = body.indexOf('\r\n\r\n', body.indexOf('filename=')) + 4;
        audio = body.subarray(from, body.lastIndexOf('\r\n--'));
      }
      const said = CHAPTERS[chapterOf(audio)]!.heard;
      // As many services do: words without punctuation, and things that aren't speech.
      const timed = words(said).map((w, i) => ({
        word: w.replace(/[^\w]/g, ''),
        start: i * WORD_S,
        end: i * WORD_S + 0.3,
      }));
      answer(200, {
        text: `<|speaker:0|> (soft music) ${said}`,
        language: 'english',
        ...(what === 'ok' ? { words: timed } : {}),
        ...(cost !== undefined ? { usage: { cost } } : {}),
      });
    })();
  });
  await new Promise<void>((r) => speech.listen(0, '127.0.0.1', r));
  speechUrl = `http://127.0.0.1:${(speech.address() as AddressInfo).port}/api/v1`;

  skill = await startSkillServer(own, root);
  ({ ctx, origin, call } = skill);
  gate = new PaidGate(ctx);
  const books = (await call('GET', '/books')).json.items;
  expect(books).toHaveLength(1);
  const { editions } = (await call('GET', `/books/${books[0].id}`)).json;
  ebookId = editions.find((e: any) => e.kind === 'ebook').id;
  audioId = editions.find((e: any) => e.kind === 'audiobook').id;
  tokenId = (await call('POST', '/access-tokens', { name: 'Agent', scope: 'write' })).json.item.id;
  work = path.join(root, 'work');
  mkdirSync(work);
});

afterAll(async () => {
  speech?.close();
  await skill?.close();
});

beforeEach(() => {
  sent.length = 0;
  next = [];
  cost = 0.001;
});

describe('the work file', () => {
  it('has the ebook’s paragraphs and the audiobook’s tracks, through a link', async () => {
    const ebook = (await workFile(ebookId, 'ebook.json')).json;
    expect(ebook).toMatchObject({ kind: 'ebook', authors: ['Jane Austen'], language: 'en' });
    expect(ebook.paragraphs[1]).toEqual({
      href: 'c1.xhtml',
      para: 1,
      chapter: 'Chapter 1',
      text: CHAPTERS[0]!.text[0],
    });
    const audio = (await workFile(audioId, 'audiobook.json')).json;
    expect(audio.tracks).toHaveLength(2);
    expect(audio.tracks[1].startMs).toBe(audio.tracks[0].durationMs);
    expect(audio.transcript).toBeUndefined();
    // Its track links work without a token; the work link opens nothing else.
    const track = await fetch(audio.tracks[0].url);
    expect((await track.arrayBuffer()).byteLength).toBe(audio.tracks[0].sizeBytes);
    const { key } = signLink(ctx, tokenId, 'work', audioId);
    for (const p of [`editions/${ebookId}/work-file`, `editions/${audioId}`, 'books'])
      expect((await fetch(`${origin}/api/v1/${p}?k=${key}`)).status, p).toBe(401);
  });
});

describe('transcribe.py', () => {
  const book = () => path.join(work, 'audiobook.json');

  it('plans without sending anything', async () => {
    const r = await python(TRANSCRIBE, ['plan', book(), '--work', work]);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('2. Chapter 2');
    expect(r.out).toContain('elevenlabs/scribe-v3: about $');
    expect(r.out).toContain('transcribe-2-pro:free: free, with a daily limit');
    expect(sent).toHaveLength(0);
  });

  it('won’t run without a key or a limit, and stops at the limit', async () => {
    const args = ['run', book(), '--work', work, '--service', 'openrouter'];
    const noLimit = await python(TRANSCRIBE, args, { OPENROUTER_API_KEY: 'k' });
    expect(noLimit.out).toContain('--max-cost');
    const noKey = await python(TRANSCRIBE, [...args, '--max-cost', '1'], {
      OPENROUTER_API_KEY: '',
    });
    expect(noKey.out).toContain('Set OPENROUTER_API_KEY');
    const tooMuch = await run(book(), ['--max-cost', '0.0000001']);
    expect(tooMuch.code).toBe(1);
    expect(tooMuch.out).toContain('would go past --max-cost');
    expect(sent).toHaveLength(0);
  });

  it('stops at once when the key is refused or there are no times', async () => {
    next = [401];
    const refused = await run(book());
    expect(refused.out).toContain('refused the key');
    expect(refused.out).not.toContain('sk-test-key');
    expect(sent).toHaveLength(1);
    next = ['no-times'];
    const untimed = await run(book(), ['--model', 'some/model', '--price-per-hour', '0.1']);
    expect(untimed.code).toBe(1);
    expect(untimed.out).toContain('gives no times');
    expect(sent).toHaveLength(2); // the second chapter wasn't paid for
  });

  it('keeps what’s done when it fails half way, and only sends the rest', async () => {
    next = [503, 'ok', 402];
    const first = await run(book());
    expect(first.code).toBe(1);
    expect(first.out).toContain('out of credit');
    expect(sent).toHaveLength(3);
    const request = JSON.parse(sent[0]!.body.toString());
    expect(request).toMatchObject({
      model: 'elevenlabs/scribe-v3',
      response_format: 'verbose_json',
      timestamp_granularities: ['word', 'segment'],
      input_audio: { format: 'mp3' },
    });
    expect(sent[0]!.auth).toBe('Bearer sk-test-key');

    const second = await run(book());
    expect(second.code, second.out).toBe(0);
    expect(sent).toHaveLength(4);
    expect(second.out).toContain('Reported cost of this transcript: $0.0020');
    expect(second.out).toContain('Spent in this run: $0.0010');
    const again = await run(book());
    expect(again.code, again.out).toBe(0);
    expect(sent).toHaveLength(4);

    const t = JSON.parse(readFileSync(path.join(work, 'transcript.json'), 'utf8'));
    expect(t.language).toBe('en');
    // Punctuation from the text, times from the words, on the whole book's timeline.
    const second1 = t.segments.find((s: any) => s.text.startsWith('Chapter two.'));
    const track2 = Math.round(seconds(0) * 1000);
    expect(Math.abs(second1.startMs - track2)).toBeLessThan(150);
    expect(second1.wordsMs.slice(0, 3)).toEqual([0, 400, 800]);
    const all = t.segments.map((s: any) => s.text).join(' ');
    expect(all).toBe(CHAPTERS.map((c) => c.heard).join(' '));
    for (const s of t.segments) expect(s.wordsMs).toHaveLength(words(s.text).length);
  });

  it('Ask Carrel transcribes what was agreed to, and goes on after a stop', async () => {
    const { file } = await workFile(audioId, 'ask.json');
    const dir = path.join(root, 'ask');
    const record = (minutes = '') =>
      python(
        TRANSCRIBE,
        `run ${file} --work ${dir} --ask-carrel ${minutes} --base-url ${speechUrl} --max-cost 1`
          .split(' ')
          .filter(Boolean),
        { OPENROUTER_API_KEY: '' },
      );
    const none = await record();
    expect(none.code).toBe(1);
    expect(none.out).toContain('Tell the user to try again later. (It never does without a yes');
    expect(sent).toHaveLength(0);
    await gate.agree('transcribe', 0.000001);
    expect((await record()).out).toContain('used up');
    await gate.agree('transcribe', 1);
    gate.down = 2;
    const first = await record('0.00001');
    expect(first.code, first.out).toBe(0);
    expect(first.out).toContain('Not done yet. Run the same command again.');
    expect(sent).toHaveLength(0);
    const rest = await record();
    expect(rest.code, rest.out).toBe(0);
    expect(rest.out).toContain('2 of 2 chapters');
    expect(rest.out).toContain('Reported cost of this transcript: $0.0020 (cost_usd).');
    expect(sent).toHaveLength(2);
    // As long as the audio is, a little rounded up
    const listed = ((seconds(0) + seconds(1)) / 3600) * 0.2;
    expect((await gate.spent()) / listed).toBeGreaterThan(0.99);
    expect((await gate.spent()) / listed).toBeLessThan(1.05);
  });

  it('defaults Ask Carrel to two minutes for both scripts', () => {
    const code = `
import importlib.util, sys
spec = importlib.util.spec_from_file_location("script", sys.argv[1])
script = importlib.util.module_from_spec(spec)
spec.loader.exec_module(script)
script.run = lambda args: print(args.ask_carrel)
sys.argv = [sys.argv[1], "run", "book.json", "--work", ".", "--max-cost", "1", "--ask-carrel"]
if "narrate" in sys.argv[0]:
    sys.argv.extend(["--voice", "Laura"])
script.main()`;
    for (const script of [TRANSCRIBE, NARRATE]) {
      expect(execFileSync('python3', ['-c', code, script], { encoding: 'utf8' }).trim()).toBe('2');
    }
  });

  it('gives up on an answer that is still coming in when the time is up', () => {
    for (const script of [TRANSCRIBE, NARRATE]) {
      const code = `
import importlib.util, io, sys, time
spec = importlib.util.spec_from_file_location("script", sys.argv[1])
script = importlib.util.module_from_spec(spec)
spec.loader.exec_module(script)
class Slow(io.BytesIO):
    def read1(self, n):
        time.sleep(0.2)
        return super().read1(10)
print(script.read_by(Slow(b"x" * 15), time.monotonic() + 9).decode())
try:
    script.read_by(Slow(b"x" * 1000), time.monotonic() + 0.5)
except OSError as e:
    print(e)`;
      const said = execFileSync('python3', ['-c', code, script], { encoding: 'utf8' });
      expect(said).toBe(`${'x'.repeat(15)}\ntoo slow\n`);
    }
  });

  it('cuts pieces for Ask Carrel that Carrel sees whole, wherever the pauses are', async () => {
    const file = path.join(root, 'long.wav');
    // 700 seconds, so 5 pieces, with pauses as far apart as they can be: 121 and 299 seconds in
    const quiet = "volume=0:enable='between(t,120.5,121.5)+between(t,298.5,299.5)'";
    const tone = 'sine=frequency=440:sample_rate=8000:duration=700';
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', tone, '-af', quiet, file]);
    const track = { index: 0, fileId: 'a', startMs: 0, durationMs: 700_000 };
    const code = [
      'import base64, json, sys, pathlib',
      `sys.path.insert(0, ${JSON.stringify(path.dirname(TRANSCRIBE))})`,
      'import transcribe as t',
      `work = pathlib.Path(${JSON.stringify(mkdtempSync(path.join(root, 'cut-')))})`,
      `file, book = ${JSON.stringify(file)}, {'tracks': [${JSON.stringify(track)}], 'title': 'x', 'durationMs': 700000}`,
      'ticks = iter([0, 2])',
      't.time.monotonic = lambda: next(ticks)',
      'try: t.cut_up(book, [file], work, t.ASK_CARREL_PIECE_MS, until=1)',
      'except t.Later: pass',
      'else: raise AssertionError("Expected cutting to pause")',
      'assert len(json.loads((work / "pauses.json").read_text())["pauses"]) == 1',
      't.time.monotonic = lambda: 0',
      'pause_near = t.pause_near',
      'def remaining_pause(file, at, reach, length):',
      '    assert at != 140',
      '    return pause_near(file, at, reach, length)',
      't.pause_near = remaining_pause',
      'pieces = t.cut_up(book, [file], work, t.ASK_CARREL_PIECE_MS, until=1)',
      'assert not (work / "pauses.json").exists()',
      "print(max(p['to'] - p['from'] for p in pieces))",
    ].join('\n');
    const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1' };
    const said = execFileSync('python3', ['-c', code], { env }).toString();
    const longest = Number(said.trim().split('\n').at(-1));
    expect(longest).toBeCloseTo(178, 0);
    // 32 kbit/s in base64, and 1,000 names to listen for
    expect(((longest * 32_000) / 8) * (4 / 3) + 1000 * 53).toBeLessThan(1024 * 1024);
  });

  it('does chosen chapters, with ElevenLabs or a service like OpenAI’s', async () => {
    cost = undefined;
    const base = `run ${book()} --work ${work} --max-cost 1 --chapters 2 --base-url ${speechUrl}`;
    const keyFile = path.join(root, 'key');
    writeFileSync(keyFile, 'el-key\n');
    const names = path.join(root, 'names');
    writeFileSync(names, 'Wentworth\nKellynch\n');
    const el = await python(
      TRANSCRIBE,
      `${base} --service elevenlabs --key-file ${keyFile} --keyterms ${names}`.split(' '),
    );
    expect(el.code, el.out).toBe(0);
    expect(el.out).toContain('1 of 2 chapters');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ path: '/api/v1/speech-to-text', auth: 'el-key' });
    const form = sent[0]!.body.toString('latin1');
    expect(form).toMatch(/name="model_id"\r\n\r\nscribe_v3/);
    expect(form).toMatch(/name="keyterms"\r\n\r\nWentworth/);

    const own = `${base} --service custom --model whisper --price-per-hour 0`.split(' ');
    const local = await python(TRANSCRIBE, own);
    expect(local.code, local.out).toBe(0);
    expect(sent[1]).toMatchObject({ path: '/api/v1/audio/transcriptions', auth: '' });
    expect(sent[1]!.body.toString('latin1')).toContain('timestamp_granularities[]');
    expect(local.out).toContain('Reported cost of this transcript: $0.0000');
  });
});

describe('sync.py', () => {
  it('makes read-along the reader can use', async () => {
    const book = path.join(work, 'audiobook.json');
    const done = await run(book); // everything is saved already: nothing is sent
    expect(done.code, done.out).toBe(0);
    expect(sent).toHaveLength(0);
    const transcript = JSON.parse(readFileSync(path.join(work, 'transcript.json'), 'utf8'));
    const provenance = { madeBy: 'librarian', service: 'openrouter', costUsd: 0.002 };

    const short = structuredClone(transcript);
    short.segments[0].wordsMs.pop();
    const bad = await call('PUT', `/editions/${audioId}/transcript`, {
      ...short,
      provenance,
    });
    expect(bad.status).toBe(400);
    expect(bad.json.error.message).toContain('one time per word');

    const put = await call('PUT', `/editions/${audioId}/transcript`, {
      ...transcript,
      provenance,
    });
    expect(put.status, JSON.stringify(put.json)).toBe(200);
    // The apps don't get the word times; scripts do.
    const shown = (await call('GET', `/editions/${audioId}/transcript`)).json;
    expect(shown.segments[0].wordsMs).toBeUndefined();
    const audio = await workFile(audioId, 'audiobook.json');
    expect(audio.json.transcript.segments).toEqual(transcript.segments);
    const ebook = await workFile(ebookId, 'ebook.json');

    const out = path.join(work, 'read-along.json');
    const r = await python(SYNC, [ebook.file, audio.file, '--out', out]);
    expect(r.code, r.out).toBe(0);
    const sync = JSON.parse(readFileSync(out, 'utf8'));
    expect(sync.granularity).toBe('phrase');
    expect(sync.coverage).toBeGreaterThan(0.95);
    const said = (s: any) =>
      ebook.json.paragraphs
        .find((p: any) => p.href === s.href && p.para === s.para)
        .text.slice(s.start, s.end);
    const at = (text: string) => {
      const s = sync.spans.find((x: any) => said(x) === text);
      expect(s, `no span for “${text}”: ${sync.spans.map(said).join(' | ')}`).toBeDefined();
      return s;
    };
    // Each phrase starts when its first word is heard, misheard names and numbers or not.
    const heardAt = (chapter: number, first: string) =>
      (chapter ? seconds(0) * 1000 : 0) +
      words(CHAPTERS[chapter]!.heard).indexOf(first) * WORD_S * 1000;
    expect(
      Math.abs(at('of Kellynch Hall, in Somersetshire,').startMs - heardAt(0, 'of')),
    ).toBeLessThan(150);
    // After an emoji, which JavaScript counts as two characters.
    expect(Math.abs(at('he had been born in 1760.').startMs - heardAt(0, 'he'))).toBeLessThan(150);
    expect(
      Math.abs(at('Anne Elliot was nineteen that summer.').startMs - heardAt(1, 'Anne')),
    ).toBeLessThan(150);
    for (const [i, s] of sync.spans.entries()) {
      expect(s.endMs).toBeGreaterThanOrEqual(s.startMs);
      if (i) expect(s.startMs).toBeGreaterThanOrEqual(sync.spans[i - 1].endMs);
    }

    const added = await call('PUT', `/editions/${audioId}/alignment`, {
      ...sync,
      ebookEditionId: ebookId,
      provenance,
    });
    expect(added.status, JSON.stringify(added.json)).toBe(200);
  });

  it('puts a repeated heading where it is read, and leaves out a title named in the credits', async () => {
    const start = 'It was a cold morning, and nobody in the village had slept well that week.';
    const texts = [
      ['front.xhtml', 'Part 1 – The Long Road'],
      ['front.xhtml', 'Chapter 1 The Cold Morning tells how everything began.'],
      ['front.xhtml', 'These notes are for teachers. '.repeat(12)],
      ['part.xhtml', 'Part 1 The Long Road'],
      ['one.xhtml', '1. The Cold Morning'],
      ['one.xhtml', start],
      ['next.xhtml', 'Notes on the writing of this book. '.repeat(10)],
      ['next.xhtml', 'When The Cold Morning came out, few people read it.'],
    ] as const;
    const book = path.join(work, 'contents.json');
    const heard = path.join(work, 'contents-heard.json');
    const out = path.join(work, 'contents-sync.json');
    const paragraphs = texts.map(([href, text], i) => {
      const para = texts.slice(0, i).filter((t) => t[0] === href).length;
      return { href, para, text, chapter: href };
    });
    writeFileSync(
      book,
      JSON.stringify({
        ...JSON.parse(readFileSync(path.join(work, 'ebook.json'), 'utf8')),
        paragraphs,
      }),
    );
    const text = `Part one, the long road. Chapter one, the cold morning. ${start} You have been listening to a reading of The Cold Morning, made for this test.`;
    const segments = [{ startMs: 0, endMs: 12_000, text }];
    writeFileSync(heard, JSON.stringify({ segments }));
    const files = [book, path.join(work, 'audiobook.json'), '--transcript', heard, '--out', out];
    const r = await python(SYNC, files);
    expect(r.code, r.out).toBe(0);
    const { spans } = JSON.parse(readFileSync(out, 'utf8'));
    expect([...new Set(spans.map((x: any) => x.href))]).toEqual(['part.xhtml', 'one.xhtml']);
  });

  it('says so when the audiobook reads something else', async () => {
    const other = path.join(work, 'other.json');
    const text =
      'Call me Ishmael. Some years ago, never mind how long precisely, having little or no money in my purse, and nothing particular to interest me on shore, I thought I would sail about a little and see the watery part of the world.';
    writeFileSync(other, JSON.stringify({ segments: [{ startMs: 0, endMs: 15_000, text }] }));
    const out = path.join(work, 'none.json');
    const files = [path.join(work, 'ebook.json'), path.join(work, 'audiobook.json')];
    const r = await python(SYNC, [...files, '--transcript', other, '--out', out]);
    expect(r.code).toBe(1);
    expect(r.out).toContain('Nothing matched');
    expect(existsSync(out)).toBe(false);
  });
});
