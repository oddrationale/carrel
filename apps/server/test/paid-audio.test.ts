/**
 * What Ask Carrel can spend on audio: LangSmith's proxy asks Carrel before each request of the chat's computer goes out.
 * Without the person's yes, or past what they agreed to, the key stays here.
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vite-plus/test';
import { createApp } from '../src/api/app.js';
import { mp3Seconds } from '../src/lib/mp3.js';
import {
  agreedInChat,
  askedFor,
  checkRequest,
  audioProgress,
  openAllowance,
  proofFor,
  type AudioWork,
} from '../src/services/paid-audio.js';
import { removePerson, setAskCarrelAccess } from '../src/services/people.js';
import { seenEvents } from '../src/services/own-agent-answers.js';
import { createAccessToken } from '../src/services/tokens.js';
import {
  connectAs,
  ctx,
  library,
  other,
  owner,
  reset,
  startWorld,
  stopWorld,
} from './access-world.js';

const SECRET = 'fake-ingress-secret';
const KEY = 'sk-or-fake-key-0123456789';
const AT = 'https://openrouter.ai/api/v1';
const VOICE = 'e3cd384158934cc9a01029cd7d278634';
let app: ReturnType<typeof createApp>;
let token: string;
let chat: string;
let audio: Buffer;

beforeAll(async () => {
  await startWorld('paid_audio');
  const agent = { url: 'http://x', api: 'http://x', secret: SECRET, key: 'k', workspace: 'w' };
  app = createApp({ ...ctx, config: { ...ctx.config, agent } });
  const file = path.join(ctx.config.workDir, 'said.mp3');
  const tone = 'sine=frequency=440:duration=36';
  const plain = '-ac 1 -ar 16000 -c:a libmp3lame -b:a 32k -id3v2_version 0 -write_xing 0'.split(
    ' ',
  );
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', tone, ...plain, file]);
  audio = readFileSync(file);
});
afterAll(stopWorld);
beforeEach(async () => {
  await reset();
  await ctx.sql`delete from access_tokens where own_agent`;
  const scope = { name: 'Ask Carrel', scope: 'write' } as const;
  await createAccessToken(owner.ctx, scope, { ownAgent: true });
  [{ id: token }] = (await ctx.sql`select id from access_tokens where own_agent`) as any;
  chat = randomUUID();
});

/** Asked, a yes in the chat, and the agent went on */
async function agree(usd: number, work: AudioWork = 'narrate', where = chat) {
  const mark = randomUUID();
  const edition = work === 'narrate' ? library.ebook : library.audiobook;
  await askedFor(owner.ctx, token, { edition, work, usd, mark });
  await agreedInChat(owner.ctx, where, [mark]);
  expect(await openAllowance(owner.ctx, token, mark)).toBe(true);
}
const speech = (input: string, more: object = {}) => ({
  model: 'fish-audio/s3-pro',
  voice: VOICE,
  input,
  response_format: 'mp3',
  timestamp_granularities: ['word'],
  ...more,
});
const transcript = (data: Buffer, more: object = {}) => ({
  model: 'elevenlabs/scribe-v3',
  input_audio: { data: data.toString('base64'), format: 'mp3' },
  response_format: 'verbose_json',
  timestamp_granularities: ['word', 'segment'],
  language: 'en',
  provider: { options: { elevenlabs: { tag_audio_events: false } } },
  ...more,
});
/** As LangSmith's proxy sends it */
const asked = (body: object | string, url = `${AT}/audio/speech`, more: object = {}) => ({
  host: 'openrouter.ai',
  port: 443,
  identity: { sandbox_id: 'x' },
  request: {
    method: 'POST',
    url,
    scheme: 'https',
    host: 'openrouter.ai',
    path: new URL(url).pathname,
    headers: {
      'Accept-Encoding': ['identity'],
      Authorization: ['Bearer ask-carrel'],
      'Content-Length': ['1'],
      'Content-Type': ['application/json'],
      Host: ['openrouter.ai'],
      'User-Agent': ['Python-urllib/3.14'],
    },
    body_base64: Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)).toString(
      'base64',
    ),
    body_truncated: false,
    ...more,
  },
});
const LISTEN = `${AT}/audio/transcriptions`;
async function gate(body: object | string, headers: Record<string, string> = {}) {
  const res = await app.request('/agent/audio', {
    method: 'POST',
    headers: {
      'x-carrel-chat': chat,
      'x-carrel-proof': proofFor(SECRET, headers['x-carrel-chat'] ?? chat),
      'x-carrel-audio-key': KEY,
      ...headers,
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { status: res.status, body: await res.text() };
}
const OPEN = { status: 200, body: JSON.stringify({ headers: { Authorization: `Bearer ${KEY}` } }) };
const SHUT = { status: 403, body: '{"error":"refused"}' };
const spent = async () => {
  const [a] = await ctx.sql`select coalesce(sum(spent), 0)::int as spent from audio_allowances`;
  return a!.spent as number;
};

it.each(['revoke', 'remove'])(
  'refuses member audio even with an allowance and clears it on %s',
  async (action) => {
    const agent = {
      url: 'http://x',
      api: 'http://x',
      secret: SECRET,
      key: 'k',
      workspace: 'w',
      members: true,
    };
    const config = { ...ctx.config, agent };
    const admin = { ...owner.ctx, config };
    const member = { ...other.ctx, config };
    await setAskCarrelAccess(admin, other.id, true);
    const { item, token } = await createAccessToken(
      member,
      { name: 'Ask Carrel', scope: 'write' },
      { ownAgent: true },
    );
    const client = await connectAs(token, undefined, '?audio=1', createApp({ ...ctx, config }));
    const tools = (await client.listTools()).tools.map((tool) => tool.name);
    expect(tools).not.toContain('ask_about_cost');

    // Even if an earlier version issued an allowance, it must not authorize a request.
    const mark = randomUUID();
    await askedFor(member, item.id, { edition: library.ebook, work: 'narrate', usd: 1, mark });
    await agreedInChat(member, chat, [mark]);
    expect(await openAllowance(member, item.id, mark)).toBe(true);

    const pay = asked(speech('Hello.'));
    const receipt = asked({}, `${AT}/generation?id=example`, { method: 'GET' });
    for (const request of [pay, receipt])
      expect(await checkRequest(member, chat, JSON.stringify(request))).toBe(false);
    expect(await spent()).toBe(0);
    if (action === 'remove') await removePerson(admin, other.id);
    else await setAskCarrelAccess(admin, other.id, false);
    expect(await checkRequest(member, chat, JSON.stringify(pay))).toBe(false);
    expect(
      await ctx.sql`select 1 from audio_allowances where token_id = ${item.id}::uuid`,
    ).toHaveLength(0);
  },
);

it('nothing goes out without a yes', async () => {
  expect(await gate(asked(speech('Hello.')))).toEqual(SHUT);
  // Only asked
  const q = { edition: library.ebook, work: 'narrate', usd: 1, mark: 'm1' } as const;
  await askedFor(owner.ctx, token, q);
  expect(await openAllowance(owner.ctx, token, 'm1')).toBe(false);
  expect(await gate(asked(speech('Hello.')))).toEqual(SHUT);
  // Somebody else's yes
  await agreedInChat(other.ctx, chat, ['m1']);
  expect(await openAllowance(owner.ctx, token, 'm1')).toBe(false);
  // Theirs, before the agent went on, and after
  await agreedInChat(owner.ctx, chat, ['m1']);
  expect(await gate(asked(speech('Hello.')))).toEqual(SHUT);
  expect(await openAllowance(owner.ctx, token, 'm1')).toBe(true);
  expect(await gate(asked(speech('Hello.')))).toEqual(OPEN);
  // The same yes counts once.
  expect(await openAllowance(owner.ctx, token, 'm1')).toBe(false);
});

it('takes the price off, and stops at what was agreed, also for many at once', async () => {
  await agree(0.01);
  // (Bytes count: “é” is two.)
  expect(await gate(asked(speech('é'.repeat(50))))).toEqual(OPEN);
  expect(await spent()).toBe(100 * 15);
  const all = await Promise.all(
    Array.from({ length: 20 }, () => gate(asked(speech('x'.repeat(100))))),
  );
  expect(all.filter((r) => r.status === 200)).toHaveLength(5);
  expect(await spent()).toBe(9000);
  expect(await gate(asked(speech('x'.repeat(67))))).toEqual(SHUT);
  expect(await gate(asked(speech('x'.repeat(66))))).toEqual(OPEN);
});

it('a transcript costs by the length of the audio, or by its size when that is more', async () => {
  await agree(1, 'transcribe');
  expect(mp3Seconds(audio)).toBeCloseTo(36, 0);
  expect(await gate(asked(transcript(audio), LISTEN))).toEqual(OPEN);
  const one = await spent();
  expect(one / 1e6).toBeCloseTo(0.002, 4);
  expect(await gate(asked(transcript(audio, { keyterms: ['Alice'] }), LISTEN))).toEqual(OPEN);
  expect((await spent()) - one).toBeCloseTo(one * 1.25, -1);
  // The same bytes in frames that say 160 kbit/s, 5 times as short: it still costs as much.
  const [a, b] = [audio.subarray(0, 144), Buffer.alloc(720)];
  a.copy(b, 0, 0, 4);
  b[2] = (b[2]! & 0x0f) | 0xe0;
  const short = Buffer.concat(Array.from({ length: 50 }, () => b));
  expect(mp3Seconds(short)).toBeCloseTo(1.8, 1);
  const before = await spent();
  expect(await gate(asked(transcript(short), LISTEN))).toEqual(OPEN);
  expect((await spent()) - before).toBe(Math.ceil((9 / 3600) * 200_000));
  // Many key terms with a second of audio: the service charged $0.000338 for that.
  const tiny = audio.subarray(0, 30 * 144);
  expect(mp3Seconds(tiny)).toBeCloseTo(1.08, 2);
  const keyterms = Array.from({ length: 101 }, (_, i) => `term ${i}`);
  const now = await spent();
  expect(await gate(asked(transcript(tiny, { keyterms }), LISTEN))).toEqual(OPEN);
  expect((await spent()) - now).toBe(338);
});

it('a yes is for one kind of work, one chat, and the last book', async () => {
  await agree(1, 'transcribe');
  expect(await gate(asked(speech('Hello.')))).toEqual(SHUT);
  await agree(1, 'narrate', randomUUID());
  expect(await gate(asked(speech('Hello.')))).toEqual(SHUT);
  await agree(1);
  expect(await gate(asked(speech('Hello.')))).toEqual(OPEN);
  // What is left of it doesn't add to the next one.
  await agree(0.0001);
  expect(await gate(asked(speech('x'.repeat(100))))).toEqual(SHUT);
  // Three days count from the yes, also when the question was open for a while.
  await agree(1);
  await ctx.sql`update audio_allowances set created_at = created_at - interval '3 days'`;
  await askedFor(owner.ctx, token, { edition: library.ebook, work: 'narrate', usd: 1, mark: 'm9' });
  expect(await gate(asked(speech('Hi')))).toEqual(OPEN);
  await ctx.sql`update audio_allowances set opened_at = opened_at - interval '3 days'`;
  expect(await gate(asked(speech('Hi')))).toEqual(SHUT);
});

it('tells the open chat how far it is, each time that it got further', async () => {
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const from = writable.getWriter();
  const news = audioProgress(owner.ctx, chat);
  let told: Promise<unknown> | undefined;
  const seen = seenEvents(
    readable,
    'r',
    () => {},
    () => (told = news()) as ReturnType<typeof news>,
  ).getReader();
  /** LangSmith sends a comment every few seconds while the agent works. */
  const next = async () => {
    void from.write(new TextEncoder().encode(': heartbeat\n\n'));
    let said = '';
    while (!said.startsWith(':\n\n')) said += new TextDecoder().decode((await seen.read()).value);
    return said;
  };
  await agree(0.011);
  await next();
  await told;
  const events: string[] = [];
  const more = seen.read().then(({ value }) => events.push(new TextDecoder().decode(value)));
  expect(await gate(asked(speech('x'.repeat(200))))).toEqual(OPEN);
  void from.write(new TextEncoder().encode(': heartbeat\n\n'));
  await more;
  const own = new TextDecoder().decode((await seen.read()).value);
  expect(events).toEqual([':\n\n']);
  expect(own).toBe('event: custom\ndata: {"audio":{"work":"narrate","percent":30}}\n\n');
  // Nothing new, and nothing of it for anyone else
  const [mine, theirs] = [audioProgress(owner.ctx, chat), audioProgress(other.ctx, chat)];
  for (const one of [mine, theirs]) expect(await one()).toBeUndefined();
  expect(await mine()).toBeUndefined();
  expect(await gate(asked(speech('x'.repeat(500))))).toEqual(OPEN);
  expect(await mine()).toEqual({ audio: { work: 'narrate', percent: 99 } });
  expect(await theirs()).toBeUndefined();
});

it('ends when Ask Carrel is turned off, or may only read', async () => {
  await agree(1);
  await ctx.sql`update access_tokens set scope = 'read' where own_agent`;
  expect(await gate(asked(speech('Hello.')))).toEqual(SHUT);
  await ctx.sql`update access_tokens set scope = 'write' where own_agent`;
  expect(await gate(asked(speech('Hello.')))).toEqual(OPEN);
  await ctx.sql`delete from access_tokens where own_agent`;
  expect(await gate(asked(speech('Hello.')))).toEqual(SHUT);
  expect(await ctx.sql`select 1 from audio_allowances`).toHaveLength(0);
});

it('refuses whatever isn’t exactly what the scripts send, and takes nothing off', async () => {
  await agree(5);
  await agree(5, 'transcribe');
  const hello = JSON.stringify(speech('Hello.'));
  const headers = asked('').request.headers;
  const odd: Record<string, object> = {
    'another model': asked(speech('Hello.', { model: 'elevenlabs/eleven-v4' })),
    'a second model': asked(speech('Hello.', { models: ['elevenlabs/eleven-v4'] })),
    'a model twice': asked(`${hello.slice(0, -1)},"model":"fish-audio/s3-pro"}`),
    'spaces outside': asked(`${hello} `),
    'text that isn’t UTF-8': asked('', undefined, { body_base64: '/////w==' }),
    'no JSON': asked('Once upon a time'),
    'a cut body': asked(hello, undefined, { body_truncated: true }),
    'a chat model': asked(hello, `${AT}/chat/completions`),
    'an address with more': asked(hello, `${AT}/audio/speech?x=1`),
    'an address around': asked(hello, `${AT}/x/../audio/speech`),
    'another host': { ...asked(hello), host: 'example.com' },
    'another host inside': asked(hello, undefined, { headers: { ...headers, Host: ['a.com'] } }),
    'another header': asked(hello, undefined, { headers: { ...headers, 'X-Provider': ['a'] } }),
    'a header twice': asked(hello, undefined, { headers: { ...headers, host: ['openrouter.ai'] } }),
    'another method': asked(hello, undefined, { method: 'PUT' }),
    'the account': asked('', `${AT}/key`, { method: 'GET' }),
    'a transcript for a voice': asked(transcript(audio)),
    'other audio': asked(transcript(Buffer.from('RIFF....')), LISTEN),
    'audio with something behind it': asked(
      transcript(Buffer.concat([audio, Buffer.from('more')])),
      LISTEN,
    ),
    'an extra that costs': asked(transcript(audio, { diarize: true }), LISTEN),
  };
  for (const [what, body] of Object.entries(odd)) expect(await gate(body), what).toEqual(SHUT);
  expect(await spent()).toBe(0);
  const id = asked('', `${AT}/generation?id=gen-tts-1-a`, { method: 'GET' });
  expect(await gate(id)).toEqual(OPEN);
  expect(await spent()).toBe(0);
});

it('answers only the proxy, about its own chat', async () => {
  await agree(1);
  const none = { status: 404, body: '{"error":"not_found"}' };
  const elsewhere = randomUUID();
  for (const headers of [
    { 'x-carrel-proof': '' },
    { 'x-carrel-proof': proofFor('guess', chat) },
    { 'x-carrel-proof': proofFor(SECRET, elsewhere) },
    { 'x-carrel-audio-key': '' },
    { 'x-carrel-chat': 'x' },
  ] as Record<string, string>[])
    expect(await gate(asked(speech('Hello.')), headers)).toEqual(none);
  expect(await gate(asked(speech('Hello.')), { 'x-carrel-chat': elsewhere })).toEqual(SHUT);
  expect(await spent()).toBe(0);
  const huge = await gate('x'.repeat(3 * 1024 * 1024));
  expect(huge.status).toBe(413);
});

it('no log, answer or table has the key or the book’s text', async () => {
  const said: string[] = [];
  const spies = (['log', 'warn', 'error', 'info', 'debug'] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation((...a) => void said.push(a.map(String).join(' '))),
  );
  const text = 'Curiouser and curiouser';
  await agree(0.001);
  const answers = [
    await gate(asked(speech(text))),
    await gate(asked(speech(text.repeat(10)))),
    await gate(asked(text)),
    await gate(asked(`{"model":"${text}`)),
    await gate(asked(speech(text, { [text]: KEY }))),
    await gate(text),
    await gate(`{"host":"${text}${KEY}"}`),
  ];
  // The database is gone in the middle of it.
  const broken = () => {
    throw new Error(`${text} ${KEY}`);
  };
  const agent = { url: 'http://x', api: 'http://x', secret: SECRET, key: 'k', workspace: 'w' };
  const good = app;
  app = createApp({ ...ctx, sql: broken as never, config: { ...ctx.config, agent } });
  answers.push(await gate(asked(speech(text))));
  app = good;
  for (const s of spies) s.mockRestore();
  expect(answers.map((a) => a.status)).toEqual([200, ...Array(7).fill(403)]);
  expect(answers.slice(1).every((a) => a.body === SHUT.body)).toBe(true);
  expect(said.join('\n')).toContain('refused paid audio');
  expect(said.join('\n')).not.toMatch(/curiouser|sk-or/i);
  const kept = JSON.stringify(await ctx.sql`select * from audio_allowances`);
  expect(kept).not.toMatch(/curiouser|sk-or/i);
});

it('only Carrel’s own agent has the tool, with Full access and a key', async () => {
  const has = async (token: string, more = '?audio=1') =>
    (await (await connectAs(token, undefined, more)).listTools()).tools.some(
      (t) => t.name === 'ask_about_cost',
    );
  expect(await has(owner.writeToken)).toBe(false);
  for (const scope of ['read', 'write'] as const) {
    await ctx.sql`delete from access_tokens where own_agent`;
    const { token } = await createAccessToken(
      owner.ctx,
      { name: 'Ask Carrel', scope },
      { ownAgent: true },
    );
    expect(await has(token), scope).toBe(scope === 'write');
    expect(await has(token, '')).toBe(false);
  }
});
