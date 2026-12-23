/**
 * The built-in librarian end to end: Carrel's chat API, the real agent service and Carrel's MCP
 * server, with a stand-in for OpenRouter that answers from a script. Nothing here costs money or
 * leaves the machine.
 */
import { createServer, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import postgres from 'postgres';
import { serve } from '@hono/node-server';
import { strToU8, zipSync } from 'fflate';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vite-plus/test';
import { selfHostedProfile, startService, type RuntimeProfile } from '@carrel/agent';
import { quotesIn } from '@carrel/shared';
import { loadConfig } from '../src/config.js';
import { connect, runMigrations, type Database } from '../src/db/index.js';
import { createApp } from '../src/api/app.js';
import type { Ctx } from '../src/services/context.js';
import { quoteIn } from '../src/services/librarian/citations.js';
import { protectsByKind } from '../src/services/librarian/spoilers.js';
import { runScan } from '../src/worker/index.js';

const KEY = 'sk-or-v1-not-a-real-key-1234';

// ---------------------------------------------------------------------------- a stand-in for OpenRouter

interface Reply {
  text?: string;
  tools?: { name: string; args: Record<string, unknown> }[];
  status?: number;
  /** Wait before the last word */
  hold?: Promise<void>;
}
let script: (Reply | ((body: any) => Reply))[] = [];
let asked: any[] = [];
/** Answers so far: ids are never used twice, as with a real provider. */
let count = 0;

function standIn(): Promise<{ server: Server; url: string }> {
  const server = createServer((req, res) => {
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.url?.startsWith('/key'))
      return json(req.headers.authorization === `Bearer ${KEY}` ? 200 : 401, { data: {} });
    if (req.url?.startsWith('/models'))
      return json(200, {
        data: [
          model('maker/plain', ['max_tokens'], '0.000001'),
          model('maker/tools:batch', ['tools'], '0.000001'),
          model('maker/tools', ['tools'], '0.000001'),
          model('anthropic/claude-haiku-5.5', ['tools'], '0.0000001'),
        ],
      });
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      const body = JSON.parse(raw);
      asked.push(body);
      const next = script.shift() ?? { text: 'Nothing left to say.' };
      void answer(typeof next === 'function' ? next(body) : next, res, json);
    });
  });
  const model = (id: string, supported_parameters: string[], price: string) => ({
    id,
    name: id,
    context_length: 200_000,
    supported_parameters,
    pricing: { prompt: price, completion: price },
    architecture: { output_modalities: ['text'] },
  });
  const answer = async (r: Reply, res: any, json: (s: number, b: unknown) => void) => {
    if (r.status) return json(r.status, { error: { message: 'no', code: r.status } });
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const id = `gen-${++count}`;
    const send = (delta: unknown, more: object = {}) =>
      res.write(
        `data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created: 1, model: 'x', choices: [{ index: 0, delta, finish_reason: null }], ...more })}\n\n`,
      );
    const words = (r.text ?? '').split(/(?<= )/);
    for (const [i, w] of words.entries()) {
      if (i === words.length - 1) await r.hold;
      if (w) send({ role: 'assistant', content: w });
    }
    for (const [index, t] of (r.tools ?? []).entries())
      send({
        tool_calls: [
          {
            index,
            id: `call-${count}-${index}`,
            type: 'function',
            function: { name: t.name, arguments: JSON.stringify(t.args) },
          },
        ],
      });
    res.write(
      `data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created: 1, model: 'x', choices: [{ index: 0, delta: {}, finish_reason: r.tools ? 'tool_calls' : 'stop' }] })}\n\n`,
    );
    res.write(
      `data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created: 1, model: 'x', choices: [], usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110, cost: 0.002 } })}\n\n`,
    );
    res.end('data: [DONE]\n\n');
  };
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({ server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }),
    ),
  );
}

// ---------------------------------------------------------------------------- a small story

function makeEpub(file: string, title: string, subject: string) {
  const chapters = [
    [
      'Call me Ishmael. Some years ago I went to sea.',
      'It is a way I have of driving off the spleen.',
    ],
    ['I stuffed a shirt or two into my old carpet-bag.', 'The inn was called The Spouter.'],
    ['The harpooneer was a kind man after all.', 'We sailed on Christmas day.'],
    ['The great whale sank the ship.', 'Only one man lived to tell of it.'],
  ];
  const n = chapters.map((_, i) => i + 1);
  writeFileSync(
    file,
    zipSync({
      mimetype: [strToU8('application/epub+zip'), { level: 0 }],
      'META-INF/container.xml': strToU8(
        '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
      ),
      'content.opf':
        strToU8(`<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:x:${title}</dc:identifier><dc:title>${title}</dc:title><dc:creator>H. Melville</dc:creator><dc:subject>${subject}</dc:subject><dc:language>en</dc:language></metadata>
<manifest><item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/>${n.map((i) => `<item id="c${i}" href="c${i}.xhtml" media-type="application/xhtml+xml"/>`).join('')}</manifest>
<spine>${n.map((i) => `<itemref idref="c${i}"/>`).join('')}</spine></package>`),
      'nav.xhtml': strToU8(
        `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol>${n.map((i) => `<li><a href="c${i}.xhtml">Chapter ${i}</a></li>`).join('')}</ol></nav></body></html>`,
      ),
      ...Object.fromEntries(
        chapters.map((paras, i) => [
          `c${i + 1}.xhtml`,
          strToU8(
            `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>c</title></head><body>${paras.map((p) => `<p>${p}</p>`).join('')}</body></html>`,
          ),
        ]),
      ),
    }),
  );
}

// ---------------------------------------------------------------------------- setup

let admin: postgres.Sql;
let dbName = '';
let db: Database;
let ctx: Ctx;
let root = '';
let base = '';
let session = '';
let provider: Awaited<ReturnType<typeof standIn>>;
let profile: RuntimeProfile;
let agent: Awaited<ReturnType<typeof startService>>;
let http: ReturnType<typeof serve>;
let bookId = '';
let ebookId = '';

async function call(method: string, url: string, body?: unknown) {
  const res = await fetch(`${base}/api/v1${url}`, {
    method,
    headers: {
      authorization: `Bearer ${session}`,
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    /* a stream */
  }
  return { status: res.status, json, text };
}

const eventsIn = (sse: string) =>
  sse.split('\n\n').flatMap((block) => {
    const event = /^event: (.*)$/m.exec(block)?.[1];
    const data = /^data: (.*)$/m.exec(block)?.[1];
    return event && data ? [{ event, data: JSON.parse(data) as any }] : [];
  });

async function newChat(about?: string): Promise<string> {
  return (await call('POST', '/chats', about ? { bookId: about } : {})).json.id;
}
async function say(chat: string, body: object) {
  const r = await call('POST', `/chats/${chat}/runs`, body);
  expect(r.status, r.text).toBe(200);
  const events = eventsIn(r.text);
  return { events, detail: (await call('GET', `/chats/${chat}`)).json };
}
/** The text of the last tool results the model was shown. */
const toolResults = (body: any): string[] =>
  body.messages.filter((m: any) => m.role === 'tool').map((m: any) => textOf(m.content));
const textOf = (c: any): string =>
  typeof c === 'string' ? c : c.map((p: any) => p.text ?? '').join('');
const systemOf = (body: any) => textOf(body.messages.find((m: any) => m.role === 'system').content);

beforeAll(async () => {
  const baseUrl = inject('dbUrl');
  dbName = `carrel_librarian_${process.pid}`;
  admin = postgres(baseUrl, { max: 1, onnotice: () => {} });
  await admin.unsafe(`drop database if exists ${dbName}`);
  await admin.unsafe(`create database ${dbName}`);
  const dbUrl = baseUrl.replace(/\/[^/?]+(\?|$)/, `/${dbName}$1`);
  root = mkdtempSync(path.join(tmpdir(), 'carrel-librarian-'));
  const sources = path.join(root, 'sources');
  mkdirSync(sources);
  makeEpub(path.join(sources, 'whale.epub'), 'The Whale', 'Fiction');
  provider = await standIn();
  const config = {
    ...loadConfig({}),
    databaseUrl: dbUrl,
    libraryDir: path.join(root, 'library'),
    sourcesDir: sources,
    webDir: path.join(root, 'no-web'),
    readerDir: path.join(root, 'no-reader'),
    uploadDir: path.join(root, 'uploads'),
    librarian: true,
    openrouterBaseUrl: provider.url,
  };
  await runMigrations(dbUrl, config.migrationsDir);
  db = connect(dbUrl, { max: 6 });
  ctx = { sql: db.sql, config, enqueue: async () => 'id' };
  const app = createApp(ctx);
  await new Promise<void>((resolve) => {
    http = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, (info) => {
      base = `http://127.0.0.1:${info.port}`;
      resolve();
    });
  });
  config.publicUrl = base;
  config.internalUrl = base;
  const owner = { email: 'o@example.com', password: 'a-long-password' };
  await call('POST', '/setup', { name: 'Owner', ...owner });
  session = (await call('POST', '/auth/login', { ...owner, kind: 'device' })).json.token;
  await runScan(ctx, null, (await call('GET', '/sources')).json[0].id);
  bookId = (await call('GET', '/library/home')).json.recentlyAdded[0].id;
  ebookId = (await call('GET', `/books/${bookId}`)).json.editions[0].id;
});

afterAll(async () => {
  await ctx?.librarian?.close();
  await agent?.close();
  await profile?.close();
  http?.close();
  provider?.server.close();
  await db?.close();
  if (admin) {
    await admin.unsafe(`drop database if exists ${dbName} with (force)`).catch(() => {});
    await admin.end();
  }
  if (root) rmSync(root, { recursive: true, force: true });
});

beforeEach(() => {
  script = [];
  asked = [];
});

// ---------------------------------------------------------------------------- tests

it('is left out unless the server asks for it', () => {
  const AGENT_URL = 'http://agent:3100';
  expect(loadConfig({ AGENT_URL })).toMatchObject({ librarian: false });
  expect(loadConfig({ AGENT_URL }).agentUrl).toBeUndefined();
  expect(loadConfig({ AGENT_URL, LIBRARIAN: 'true' }).agentUrl).toBe(AGENT_URL);
});

describe('settings', () => {
  it('has no librarian without its service', async () => {
    const s = (await call('GET', '/settings')).json;
    expect(s.librarian).toMatchObject({ available: false, on: false, keySet: false });
    expect(s.aiEnabled).toBe(false);
    expect((await call('PATCH', '/settings', { librarianOn: true })).json.error.code).toBe(
      'librarian_unavailable',
    );
    profile = await selfHostedProfile(ctx.config.databaseUrl);
    agent = await startService({
      profile,
      sessionSecret: ctx.config.sessionSecret,
      port: 0,
      hostname: '127.0.0.1',
    });
    ctx.config.agentUrl = `http://127.0.0.1:${agent.port}`;
  });

  it('turns on with a key that works, and never shows it', async () => {
    expect((await call('PATCH', '/settings', { librarianOn: true })).json.error.code).toBe(
      'no_key',
    );
    const chat = await newChat();
    expect((await call('POST', `/chats/${chat}/runs`, { message: 'Hello' })).json.error.code).toBe(
      'librarian_off',
    );
    const wrong = await call('PUT', '/librarian/key', { key: 'sk-or-v1-wrong-key' });
    expect([wrong.status, wrong.json.error.code]).toEqual([400, 'invalid_key']);
    const saved = await call('PUT', '/librarian/key', { key: KEY });
    expect(saved.json).toMatchObject({ keySet: true, keyHint: 'sk-or-…1234', on: false });
    expect(saved.text).not.toContain(KEY);
    expect(JSON.stringify(await ctx.sql`select * from settings`)).not.toContain(KEY);
    const on = await call('PATCH', '/settings', {
      librarianOn: true,
      librarianModel: 'maker/tools',
    });
    expect(on.json.librarian).toMatchObject({ available: true, on: true, model: 'maker/tools' });
    // Installed apps still think of the old key as gone.
    expect(on.json.openrouterKeySet).toBe(false);
  });

  it('lists models that can use tools, the suggested ones first', async () => {
    const { items } = (await call('GET', '/librarian/models')).json;
    expect(items.map((m: any) => m.id)).toEqual(['anthropic/claude-haiku-5.5', 'maker/tools']);
    expect(items[0]).toMatchObject({ inputPerMillion: 0.1, suggested: 'Quick and cheap' });
  });

  it('answers only to Carrel', async () => {
    const res = await fetch(`${ctx.config.agentUrl}/memory/x`);
    expect(res.status).toBe(401);
  });
});

it('does nothing on a server that leaves it out, also with a key saved', async () => {
  const off = createApp({ ...ctx, config: { ...ctx.config, librarian: false } });
  const ask = (method: string, url: string, body?: unknown) =>
    off.request(`/api/v1${url}`, {
      method,
      headers: { authorization: `Bearer ${session}`, 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  const out = vi.spyOn(globalThis, 'fetch');
  try {
    for (const [method, url, body] of [
      ['GET', '/librarian/models'],
      ['PUT', '/librarian/key', { key: KEY }],
      ['DELETE', '/librarian/key'],
      ['GET', '/librarian/memory'],
      ['GET', '/chats'],
      ['POST', '/chats', {}],
    ] as const)
      expect((await ask(method, url, body)).status, `${method} ${url}`).toBe(404);
    // The apps then show nothing of it, and don't ask for the models.
    const settings = (await (await ask('GET', '/settings')).json()) as any;
    expect(settings.librarian).toMatchObject({ available: false, on: false, keySet: false });
    expect(out).not.toHaveBeenCalled();
  } finally {
    out.mockRestore();
  }
  // The key is still there for when it's turned on again.
  expect((await call('GET', '/settings')).json.librarian.keySet).toBe(true);
});

describe('a chat about a book', () => {
  let chat = '';

  it('reads the book, cites it and streams the answer', async () => {
    chat = await newChat(bookId);
    const cite = `${ebookId.slice(0, 8)}-1-1`;
    script = [
      { tools: [{ name: 'read_text', args: { book_id: bookId, chapter: 1 } }] },
      { text: `It opens with “Call me Ishmael.” [Chapter 1, paragraph 1](cite:${cite})` },
    ];
    const { events, detail } = await say(chat, { message: 'How does it start?' });

    expect(events[0]!.event).toBe('metadata');
    expect(events[1]).toMatchObject({
      event: 'values',
      data: { messages: [{ type: 'human', content: 'How does it start?' }, { type: 'ai' }] },
    });
    const pieces = events.filter((e) => e.event === 'messages');
    expect(pieces.length).toBeGreaterThan(3);
    expect(pieces.map((e) => e.data[0].content).join('')).toBe(detail.messages[1].text);
    expect(events.at(-1)!.data.messages[1].additional_kwargs.carrel.status).toBe('done');

    expect(detail).toMatchObject({
      title: 'How does it start?',
      book: { id: bookId, title: 'The Whale' },
      running: false,
      spoilerProtection: true,
    });
    expect(detail.messages[1].steps).toEqual([
      expect.objectContaining({ status: 'done', label: 'Read Chapter 1' }),
    ]);

    expect(systemOf(asked[0])).toContain('“The Whale” by H. Melville');
    const names = asked[0].tools.map((t: any) => t.function.name);
    expect(names).toEqual(expect.arrayContaining(['read_text', 'search_library', 'add_cards']));
    for (const no of ['get_download_links', 'add_book', 'execute']) expect(names).not.toContain(no);
    expect(systemOf(asked[0])).toContain('/skills/flashcards/SKILL.md');
    expect(systemOf(asked[0])).not.toContain('narrate-book');
  });

  it('shows what it cost, and leaves nothing among the connections', async () => {
    expect((await call('GET', '/settings')).json.librarian.monthUsd).toBeCloseTo(0.004);
    expect((await call('GET', '/access-tokens')).json.items).toEqual([]);
  });

  it('keeps to what the owner has read', async () => {
    script = [
      { tools: [{ name: 'read_text', args: { book_id: bookId, chapter: 4 } }] },
      { tools: [{ name: 'search_library', args: { query: 'whale' } }] },
      { tools: [{ name: 'read_text', args: { book_id: bookId, chapter: 4, past_place: true } }] },
      { text: 'That is past where you are.' },
    ];
    await say(chat, { message: 'How does it end?' });
    expect(asked).toHaveLength(4);
    // The thread goes on: the first question is still there.
    expect(JSON.stringify(asked[0].messages)).toContain('How does it start?');
    const [closed, searched, open] = toolResults(asked[3]).slice(-3);
    expect(closed).toContain('left out');
    expect(closed).not.toContain('sank');
    expect(searched).toContain('1 in “The Whale”');
    expect(searched).not.toContain('sank');
    expect(open).toContain('The great whale sank the ship.');
    expect(open).toContain(`(cite:${ebookId.slice(0, 8)}-4-1)`);
    expect(open).not.toContain('http');
  });

  it('shows the text up to the place, and all of it once protection is off', async () => {
    const at = await call('PUT', `/progress/${ebookId}`, {
      locator: { editionId: ebookId },
      fraction: 0.6,
      label: 'Chapter 3',
      clientUpdatedAt: new Date().toISOString(),
    });
    expect(at.status, at.text).toBe(200);
    script = [
      { tools: [{ name: 'read_text', args: { book_id: bookId, chapter: 3 } }] },
      { text: 'Ok.' },
    ];
    await say(chat, { message: 'Read on' });
    const half = toolResults(asked[1]).at(-1)!;
    expect(half).toContain('The harpooneer was a kind man after all.');
    expect(half).not.toContain('Christmas');
    expect(half).toContain('The user has read to here');

    const b = await call('PATCH', `/books/${bookId}`, { spoilerProtection: false });
    expect(b.json.spoilerProtection).toBe(false);
    script = [
      { tools: [{ name: 'read_text', args: { book_id: bookId, chapter: 3 } }] },
      { text: 'Ok.' },
    ];
    asked = [];
    await say(chat, { message: 'And now?' });
    expect(toolResults(asked[1]).at(-1)).toContain('Christmas');
    expect(systemOf(asked[0])).not.toContain('# No spoilers');
    const back = await call('PATCH', `/books/${bookId}`, { spoilerProtection: null });
    expect(back.json.spoilerProtection).toBe(true);
  });

  it('is found again in the list', async () => {
    const list = async (q: string) => (await call('GET', `/chats?${q}`)).json.items;
    expect(await list(`bookId=${bookId}`)).toMatchObject([
      { id: chat, title: 'How does it start?' },
    ]);
    expect(await list('q=ishmael')).toHaveLength(1);
    expect(await list('q=100%25')).toHaveLength(0);
    await call('PATCH', `/chats/${chat}`, { title: 'The start' });
    expect((await list(''))[0].title).toBe('The start');
  });
});

describe('changes', () => {
  it('adds cards without asking, as the librarian', async () => {
    const chat = await newChat(bookId);
    script = [
      {
        tools: [
          {
            name: 'add_cards',
            args: { book_id: bookId, cards: [{ question: 'Who tells it?', answer: 'Ishmael' }] },
          },
        ],
      },
      { text: 'Added one card.' },
    ];
    const { detail } = await say(chat, { message: 'Make a flashcard' });
    expect(detail.messages[1].steps[0]).toMatchObject({
      label: 'Added 1 flashcard',
      status: 'done',
    });
    const [last] = (await call('GET', '/access-tokens/activity')).json.items;
    expect(last).toMatchObject({ tokenName: 'Carrel', tool: 'add_cards' });
  });

  it('asks before it changes a book, and does as it is told', async () => {
    const chat = await newChat(bookId);
    const change = (title: string) => ({
      tools: [{ name: 'update_book', args: { book_id: bookId, title } }],
    });
    script = [change('Moby-Dick')];
    const first = await say(chat, { message: 'Call it Moby-Dick' });
    const waiting = first.detail.approval;
    expect(waiting.actions).toEqual([
      {
        tool: 'update_book',
        title: 'Change this book’s details',
        details: [['Title', 'Moby-Dick']],
      },
    ]);
    expect(first.events.at(-1)!.data.__interrupt__[0].id).toBe(waiting.id);
    expect((await call('GET', `/books/${bookId}`)).json.title).toBe('The Whale');

    script = [{ text: 'Fine, I left it.' }];
    const no = await say(chat, { approval: { id: waiting.id, approve: [false] } });
    expect(no.detail.approval).toBeUndefined();
    expect(no.detail.messages).toHaveLength(2);
    expect(no.detail.messages[1].text).toBe('Fine, I left it.');
    expect((await call('GET', `/books/${bookId}`)).json.title).toBe('The Whale');
    const again = await call('POST', `/chats/${chat}/runs`, {
      approval: { id: waiting.id, approve: [true] },
    });
    expect(again.status).toBe(409);

    script = [change('Moby-Dick'), { text: 'Done.' }];
    const second = await say(chat, { message: 'Do it after all' });
    script = [{ text: 'Done.' }];
    const yes = await say(chat, { approval: { id: second.detail.approval.id, approve: [true] } });
    expect(yes.detail.messages.at(-1).steps.at(-1)).toMatchObject({ status: 'done' });
    expect((await call('GET', `/books/${bookId}`)).json.title).toBe('Moby-Dick');
  });

  it('goes on when a new message comes instead of a yes or no', async () => {
    const chat = await newChat(bookId);
    script = [{ tools: [{ name: 'update_book', args: { book_id: bookId, title: 'X' } }] }];
    expect((await say(chat, { message: 'Call it X' })).detail.approval).toBeDefined();
    script = [{ text: 'Then I won’t.' }];
    const { detail } = await say(chat, { message: 'Never mind, who is Ishmael?' });
    expect(detail.approval).toBeUndefined();
    expect(detail.messages.at(-1)).toMatchObject({ text: 'Then I won’t.', status: 'done' });
    expect((await call('GET', `/books/${bookId}`)).json.title).toBe('Moby-Dick');
  });
});

describe('memory', () => {
  it('is kept between chats, shown, and cleared', async () => {
    const file = '/memories/user/AGENTS.md';
    script = [
      {
        tools: [{ name: 'write_file', args: { file_path: file, content: '- Likes short cards' } }],
      },
      { text: 'I’ll remember.' },
    ];
    const { detail } = await say(await newChat(), { message: 'I like short cards' });
    expect(detail.messages[1].steps[0].label).toBe('Remembered this for next time');
    expect((await call('GET', '/librarian/memory')).json.text).toBe('- Likes short cards');
    asked = [];
    await say(await newChat(), { message: 'Hello' });
    expect(systemOf(asked[0])).toContain('- Likes short cards');
    await call('DELETE', '/librarian/memory');
    expect((await call('GET', '/librarian/memory')).json.text).toBe('');
  });
});

describe('a reply being written', () => {
  const until = async (test: () => Promise<boolean>) => {
    for (let i = 0; i < 100 && !(await test()); i++) await new Promise((r) => setTimeout(r, 50));
  };
  /** Start a reply and leave, as when the app is closed. */
  async function leave(chat: string, message: string) {
    const gone = new AbortController();
    const res = await fetch(`${base}/api/v1/chats/${chat}/runs`, {
      method: 'POST',
      headers: { authorization: `Bearer ${session}`, 'content-type': 'application/json' },
      body: JSON.stringify({ message }),
      signal: gone.signal,
    });
    const reader = res.body!.getReader();
    let seen = '';
    while (!seen.includes('One')) seen += new TextDecoder().decode((await reader.read()).value);
    gone.abort();
    await reader.cancel().catch(() => {});
  }

  it('goes on without the app, and can be picked up again', async () => {
    const chat = await newChat();
    let go = () => {};
    script = [{ text: 'One two three', hold: new Promise((r) => (go = r)) }];
    await leave(chat, 'Count');
    expect((await call('GET', `/chats/${chat}`)).json.running).toBe(true);
    expect((await call('POST', `/chats/${chat}/runs`, { message: 'More' })).status).toBe(409);
    const joined = call('GET', `/chats/${chat}/stream`);
    await new Promise((r) => setTimeout(r, 200));
    go();
    const events = eventsIn((await joined).text);
    const first = events.find((e) => e.event === 'values')!.data.messages[1].content;
    const rest = events.filter((e) => e.event === 'messages').map((e) => e.data[0].content);
    expect(first + rest.join('')).toBe('One two three');
    expect(events.at(-1)!.data.messages[1].content).toBe('One two three');
  });

  it('stops when asked, keeps what there is, and can be tried again', async () => {
    const chat = await newChat();
    let go = () => {};
    script = [{ text: 'One two three', hold: new Promise((r) => (go = r)) }];
    await leave(chat, 'Count');
    await call('POST', `/chats/${chat}/stop`);
    const now = async () => (await call('GET', `/chats/${chat}`)).json;
    await until(async () => !(await now()).running);
    go();
    expect((await now()).messages[1]).toMatchObject({ text: 'One two ', status: 'stopped' });
    script = [{ text: 'One two three four' }];
    const { detail } = await say(chat, { retry: true });
    expect(detail.messages.map((m: any) => m.text)).toEqual(['Count', 'One two three four']);
  });

  it('says what went wrong in plain words', async () => {
    const chat = await newChat();
    for (const [status, code] of [
      [402, 'no_credit'],
      [401, 'bad_key'],
    ] as const) {
      script = [{ status }];
      const { detail } = await say(chat, { message: 'Hello' });
      expect(detail.messages.at(-1)).toMatchObject({ status: 'failed', error: { code } });
    }
    const agentUrl = ctx.config.agentUrl!;
    ctx.config.agentUrl = 'http://127.0.0.1:9';
    const { detail } = await say(chat, { retry: true });
    ctx.config.agentUrl = agentUrl;
    expect(detail.messages.at(-1).error.message).toContain('isn’t running');
  });

  it('is marked as stopped after a restart', async () => {
    const chat = await newChat();
    await ctx.sql`
      insert into chat_messages (chat_id, role, status, text, steps)
      values (${chat}::uuid, 'librarian', 'running', 'Half', '[{"id":"a","tool":"x","label":"X","status":"running"}]')`;
    await ctx.librarian!.recover();
    expect((await call('GET', `/chats/${chat}`)).json.messages[0]).toMatchObject({
      status: 'stopped',
      steps: [{ status: 'failed' }],
    });
  });

  it('is gone with its chat', async () => {
    const chat = await newChat();
    script = [{ text: 'Hi.' }];
    await say(chat, { message: 'Hello' });
    const kept = () =>
      ctx.sql`select 1 from agent.checkpoints where thread_id = ${chat} limit 1`.then(
        (r) => r.length,
      );
    expect(await kept()).toBe(1);
    expect((await call('DELETE', `/chats/${chat}`)).status).toBe(200);
    expect((await call('GET', `/chats/${chat}`)).status).toBe(404);
    expect(await kept()).toBe(0);
  });
});

describe('citations', () => {
  it('open the book at the words that were quoted', async () => {
    const code = `${ebookId.slice(0, 8)}-1-1`;
    const get = async (q = '') => (await call('GET', `/librarian/citations/${code}${q}`)).json;
    expect(await get()).toMatchObject({
      bookId,
      editionId: ebookId,
      kind: 'ebook',
      chapterLabel: 'Chapter 1',
      paragraph: 1,
      phrase: 'Call me Ishmael. Some years ago I went',
    });
    expect((await get('?quote=nope&quote=i%20went%20to%20sea')).phrase).toBe('I went to sea');
    for (const bad of [`${ebookId.slice(0, 8)}-1-99`, 'ffffffff-1-1', 'nonsense'])
      expect((await call('GET', `/librarian/citations/${bad}`)).status, bad).toBe(404);
  });

  it('find quotes in an answer and in the book', () => {
    expect(quotesIn('He says “Call me Ishmael.” and “a … long voyage”.')).toEqual([
      'Call me Ishmael',
      'long voyage',
    ]);
    expect(quoteIn('It’s “odd”, he said.', ["it's"])).toBe('It’s');
  });

  it('protects stories, not clear non-fiction', () => {
    expect(protectsByKind(['Fiction', 'History'])).toBe(true);
    expect(protectsByKind(['Science Fiction'])).toBe(true);
    expect(protectsByKind([])).toBe(true);
    expect(protectsByKind(['Nonfiction'])).toBe(false);
    expect(protectsByKind(['Business & Economics'])).toBe(false);
  });
});
