/**
 * Access tokens and the MCP server, driven by the SDK's own client on both protocol eras: scopes,
 * reading, searching, cards and notes, file links, tasks and skills.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vite-plus/test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { SkillsClient } from '@modelcontextprotocol/client/ext/skills';
import { TasksClientExtension } from '@modelcontextprotocol/client/ext/tasks';
import { loadConfig } from '../src/config.js';
import { connect, type Database } from '../src/db/index.js';
import { createApp } from '../src/api/app.js';
import type { AppCtx } from '../src/services/context.js';
import { system } from './people.js';
import { idIn } from './id-in.js';
import { runScan } from '../src/worker/index.js';
import { resumeLibraryJobs, runLibraryJob } from '../src/services/library-jobs.js';
import { signLink, checkLink, LINK_TTL_MS } from '../src/services/tokens.js';
import { parseCaptions } from '../src/lib/captions.js';

/** An id as agents get it. */
const short = (id: string) => id.slice(0, 8);

const ORIGIN = 'http://carrel.test';

function makeEpub(file: string, m: { title?: string; author?: string; date?: string } = {}) {
  const ch = (n: number, paras: string[]) =>
    strToU8(
      `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>c${n}</title></head><body><h2>Chapter ${n}</h2>${paras.map((p) => `<p>${p}</p>`).join('')}</body></html>`,
    );
  const items = [1, 2, 3];
  writeFileSync(
    file,
    zipSync({
      mimetype: [strToU8('application/epub+zip'), { level: 0 }],
      'META-INF/container.xml': strToU8(
        '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
      ),
      'content.opf':
        strToU8(`<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:7b3c8e0a-1111-2222-3333-444455556666</dc:identifier><dc:title>${m.title ?? 'Persuasion'}</dc:title><dc:creator>${m.author ?? 'Jane Austen'}</dc:creator>${m.date ? `<dc:date>${m.date}</dc:date>` : ''}<dc:language>en</dc:language></metadata>
<manifest><item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/>${items.map((i) => `<item id="c${i}" href="c${i}.xhtml" media-type="application/xhtml+xml"/>`).join('')}</manifest>
<spine>${items.map((i) => `<itemref idref="c${i}"/>`).join('')}</spine></package>`),
      'nav.xhtml': strToU8(
        `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol>${items.map((i) => `<li><a href="c${i}.xhtml">Chapter ${i}</a></li>`).join('')}</ol></nav></body></html>`,
      ),
      'c1.xhtml': ch(1, [
        'Sir Walter Elliot, of Kellynch Hall, was a man who never took up any book but the Baronetage.',
        'Vanity was the beginning and the end of Sir Walter Elliot’s character.',
        ...Array.from(
          { length: 30 },
          (_, i) => `Filler paragraph ${i} about Somersetshire & <em>rent</em>.`,
        ),
      ]),
      'c2.xhtml': ch(2, ['Mr. Shepherd was a civil, cautious lawyer.']),
      'c3.xhtml': ch(3, ['Captain Wentworth returned, and Anne turned pale.']),
    }),
  );
}

function makeMp3(file: string, title: string, seconds: number, freq = 440) {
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
    `title=${title}`,
    file,
  ]);
}

/** An untitled track of an audiobook, with its album (the book) and artist (the author). */
function makeTagged(file: string, album: string, seconds: number, freq: number) {
  const tone = `sine=frequency=${freq}:duration=${seconds}`;
  const args = `-y -v error -f lavfi -i ${tone}`.split(' ');
  const tags = ['-metadata', `album=${album}`, '-metadata', 'artist=Jane Austen'];
  execFileSync('ffmpeg', args.concat(tags, file));
}

let admin: postgres.Sql;
let dbName = '';
let db: Database;
let app: ReturnType<typeof createApp>;
let ctx: AppCtx;
let root = '';
let session = '';
let readToken = '';
let writeToken = '';
let writeTokenId = '';
let bookId = '';
let ebookId = '';
const queued: { name: string; data: any }[] = [];

async function call(method: string, url: string, body?: unknown, bearer = session) {
  const res = await app.request(url, {
    method,
    headers: {
      ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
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

const open: Client[] = [];
async function mcp(
  token: string,
  opts: { modern?: boolean; name?: string; extensions?: any[] } = {},
): Promise<Client> {
  const client = new Client({ name: opts.name ?? 'claude-code', version: '1.0.0' }, {
    ...(opts.modern ? { versionNegotiation: { mode: { pin: '2026-07-28' } } } : {}),
    ...(opts.extensions ? { extensions: opts.extensions } : {}),
  } as any);
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
      fetch: (async (url: string | URL, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        headers.set('accept-encoding', 'gzip');
        const response = await app.request(String(url), { ...init, headers });
        expect(response.headers.has('content-encoding')).toBe(false);
        return response;
      }) as typeof fetch,
    }),
  );
  open.push(client);
  return client;
}

async function tool(client: Client, name: string, args: Record<string, unknown> = {}) {
  const r: any = await client.callTool({ name, arguments: args });
  return { text: r.content?.[0]?.text as string, isError: !!r.isError };
}
/** The same, once the user said yes. */
const agreed = async (client: Client, name: string, args: Record<string, unknown>) => {
  const { text } = await tool(client, name, args);
  expect(text).toMatch(/^Nothing was changed/);
  return ok(client, name, { ...args, code: /and code: (\S+)/.exec(text)![1] });
};
const ok = async (client: Client, name: string, args: Record<string, unknown> = {}) => {
  const r = await tool(client, name, args);
  expect(r.isError, `${name}: ${r.text}`).toBe(false);
  return r.text;
};

beforeAll(async () => {
  const baseUrl = inject('dbUrl');
  dbName = `carrel_mcp_${process.pid}`;
  admin = postgres(baseUrl, { max: 1, onnotice: () => {} });
  await admin.unsafe(`drop database if exists ${dbName}`);
  await admin.unsafe(`create database ${dbName} template ${inject('templateDb')}`);
  const dbUrl = baseUrl.replace(/\/[^/?]+(\?|$)/, `/${dbName}$1`);
  root = mkdtempSync(path.join(tmpdir(), 'carrel-mcp-'));
  const sources = path.join(root, 'sources');
  mkdirSync(sources);
  mkdirSync(path.join(root, 'gen'));
  makeEpub(path.join(sources, 'persuasion.epub'));
  const config = {
    ...loadConfig({}),
    publicUrl: ORIGIN,
    databaseUrl: dbUrl,
    libraryDir: path.join(root, 'library'),
    sourcesDir: sources,
    webDir: path.join(root, 'no-web'),
    readerDir: path.join(root, 'no-reader'),
    backupDir: path.join(root, 'backups'),
    uploadDir: path.join(root, 'uploads'),
    autoSource: true,
  };
  db = connect(dbUrl, { max: 4 });
  ctx = {
    sql: db.sql,
    config,
    enqueue: async (name, data) => {
      queued.push({ name, data });
      return 'id';
    },
  };
  app = createApp(ctx);
  await call('POST', '/api/v1/setup', {
    code: ctx.setupCode,
    name: 'Owner',
    email: 'o@example.com',
    password: 'a-long-password',
  });
  session = (
    await call('POST', '/api/v1/auth/login', {
      email: 'o@example.com',
      password: 'a-long-password',
      kind: 'device',
    })
  ).json.token;
  await runScan(system(ctx), null, (await call('GET', '/api/v1/sources')).json[0].id);
  bookId = (await call('GET', '/api/v1/library/home')).json.recentlyAdded[0].id;
  ebookId = (await call('GET', `/api/v1/books/${bookId}`)).json.editions[0].id;
});

afterAll(async () => {
  for (const c of open) await c.close().catch(() => {});
  await db?.close();
  if (admin) {
    await admin.unsafe(`drop database if exists ${dbName}`).catch(() => {});
    await admin.end();
  }
  if (root) rmSync(root, { recursive: true, force: true });
});

describe('access tokens', () => {
  it('are shown once and stored as a hash', async () => {
    const r = await call('POST', '/api/v1/access-tokens', { name: 'Laptop', scope: 'read' });
    expect(r.status).toBe(201);
    readToken = r.json.token;
    expect(readToken).toMatch(/^crl_[\w-]{43}$/);
    const w = await call('POST', '/api/v1/access-tokens', { name: 'Agent', scope: 'write' });
    writeToken = w.json.token;
    writeTokenId = w.json.item.id;
    const list = await call('GET', '/api/v1/access-tokens');
    expect(list.json.items.map((t: any) => [t.name, t.scope])).toEqual([
      ['Agent', 'write'],
      ['Laptop', 'read'],
    ]);
    expect(list.text).not.toContain(readToken);
    const rows = await ctx.sql`select * from access_tokens`;
    expect(JSON.stringify(rows)).not.toContain(readToken);
    expect(list.json.items[1].hint).toBe(readToken.slice(-4));
  });

  it('reach the REST API within their scope only', async () => {
    expect((await call('GET', '/api/v1/books', undefined, readToken)).json.total).toBe(1);
    const card = { bookId, question: 'Q', answer: 'A' };
    const refused = await call('POST', '/api/v1/cards', card, readToken);
    expect(refused.status).toBe(403);
    expect(refused.json.error.message).toContain('is Read only');
    const made = await call('POST', '/api/v1/cards', card, writeToken);
    expect(made.status).toBeLessThan(300);
    await call('DELETE', `/api/v1/cards/${made.json.id}`);
    for (const [m, p] of [
      ['GET', '/access-tokens'],
      ['POST', '/access-tokens'],
      ['GET', '/me'],
      ['GET', '/settings'],
      ['PATCH', '/settings'],
      ['GET', '/backups'],
      ['GET', '/sources'],
      ['DELETE', `/derived/${ebookId}`],
      ['DELETE', '/trash'],
      ['POST', '/auth/logout'],
      ['PUT', '/ai/key'],
    ] as const)
      expect(
        (await call(m, `/api/v1${p}`, m === 'GET' ? undefined : {}, writeToken)).status,
        `${m} ${p}`,
      ).toBe(403);
    // Not in URLs, where they end up in logs.
    expect(
      (await call('GET', `/api/v1/books/${bookId}/cover?t=${readToken}`, undefined, '')).status,
    ).toBe(401);
  });

  it('only work on /mcp as bearer tokens', async () => {
    const init = { jsonrpc: '2.0', id: 1, method: 'ping' };
    const none = await call('POST', '/mcp', init, '');
    expect(none.status).toBe(401);
    expect(none.headers.get('www-authenticate')).toBe('Bearer');
    expect((await call('POST', '/mcp', init, session)).status).toBe(401);
    expect((await call('POST', '/mcp', init, 'crl_wrong')).status).toBe(401);
    const cookie = await app.request('/mcp', {
      method: 'POST',
      headers: { cookie: `carrel_session=${session}`, 'content-type': 'application/json' },
      body: JSON.stringify(init),
    });
    expect(cookie.status).toBe(401);
    const foreign = await app.request('/mcp', {
      method: 'POST',
      headers: { authorization: `Bearer ${readToken}`, origin: 'https://evil.example' },
      body: JSON.stringify(init),
    });
    expect(foreign.status).toBe(403);
    // Clients look for OAuth here; the answer must not be the web app's page.
    expect((await call('GET', '/.well-known/oauth-protected-resource', undefined, '')).status).toBe(
      404,
    );
  });
});

describe.each([
  ['2025 handshake', false],
  ['2026-07-28', true],
])('reading over MCP (%s)', (_name, modern) => {
  let client: Client;
  beforeAll(async () => {
    client = await mcp(readToken, { modern });
  });

  it('offers read tools only, with instructions', async () => {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining(['library_overview', 'read_text', 'search_library']),
    );
    expect(names).not.toContain('add_cards');
    expect(names).not.toContain('create_upload_link');
    for (const t of tools)
      expect(t.annotations, t.name).toEqual({
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      });
    expect(client.getInstructions()).toContain('can only read');
    const refused = await client
      .callTool({ name: 'add_cards', arguments: { book_id: bookId, cards: [] } })
      .then((r: any) => !!r.isError)
      .catch(() => true);
    expect(refused).toBe(true);
  });

  it('finds, lists and reads', async () => {
    const overview = await ok(client, 'library_overview');
    expect(overview).toContain('Persuasion');
    expect(overview).toContain('old list of Carrel’s tools');
    expect(await ok(client, 'search_library', { query: 'austen', books_only: true })).toContain(
      short(bookId),
    );
    expect(await ok(client, 'library_overview', { show: 'authors' })).toContain(
      'Jane Austen (1 book)',
    );
    // Several titles at once: under theirs, with more in it than the title, and not there.
    const titles = await ok(client, 'search_library', {
      titles: ['persuasion', 'Persuasion, by Jane Austen', 'Emma'],
    });
    const line = `  [${short(bookId)}] “Persuasion” by Jane Austen`;
    expect(titles).toMatch(/^“persuasion”:\n/);
    expect(titles).toContain(
      `“Persuasion, by Jane Austen” isn’t there under that title. These come near:\n${line}`,
    );
    expect(titles).toMatch(/\n“Emma”: not in the library\.$/);
    expect(titles.split(line)).toHaveLength(3);
    // What can't go together is refused, not left out.
    for (const args of [
      { titles: ['Emma'], query: 'Emma' },
      { titles: ['Emma'], sort: 'title' },
      { book_id: bookId, sort: 'added' },
      { book_id: bookId, query: 'the', whose: 'mine' },
      { query: 'austen', author: 'Jane Austen' },
    ])
      expect(
        await client.callTool({ name: 'search_library', arguments: args }),
        JSON.stringify(args),
      ).toMatchObject({
        isError: true,
      });
    const book = await ok(client, 'get_book', { book_id: bookId });
    expect(book).toContain(short(ebookId));
    expect(book).toContain(modern ? 'furthest place is 50%' : 'hasn’t started');
    const contents = await ok(client, 'read_text', { book_id: bookId });
    expect(contents).toMatch(/1\. Chapter 1 · [\d,]+ characters, 3\d paragraphs/);
    expect(contents).toContain('3. Chapter 3');

    const page = await ok(client, 'read_text', {
      book_id: bookId,
      chapter: 1,
      max_characters: 500,
    });
    expect(page).toContain('never took up any book but the Baronetage');
    const next = Number(/from_paragraph=(\d+)/.exec(page)![1]);
    expect(next).toBeGreaterThan(1);
    const rest = await ok(client, 'read_text', {
      book_id: bookId,
      chapter: 1,
      from_paragraph: next,
    });
    expect(rest).toContain(`[${next}] `);
    expect(rest).toContain('Next: chapter=2');
    const bad = await tool(client, 'read_text', { book_id: bookId, chapter: 9 });
    expect(bad).toEqual({ isError: true, text: 'There’s no chapter 9; this edition has 3.' });

    const hits = await ok(client, 'search_library', { query: 'lawyer' });
    expect(hits).toMatch(/Chapter 2 \(chapter 2, paragraph \d\)/);
    expect(hits).toContain('**lawyer**');
    expect(hits).toMatch(new RegExp(`${ORIGIN}/read/${ebookId}\\?href=.*c2\\.xhtml&q=Mr\\.`));
  });

  it('marks what the reader hasn’t reached', async () => {
    const put = await call('PUT', `/api/v1/progress/${ebookId}`, {
      locator: { editionId: ebookId, fraction: 0.5 },
      fraction: 0.5,
      label: 'Chapter 1',
      device: 'test',
      clientUpdatedAt: new Date().toISOString(),
    });
    expect(put.status, put.text).toBe(200);
    const contents = await ok(client, 'read_text', { book_id: bookId });
    expect(contents).toContain('furthest place is 50%');
    expect(contents).toMatch(/3\. Chapter 3 .*not reached yet/);
    expect(contents).not.toMatch(/1\. Chapter 1 .*not reached yet/);
    expect(await ok(client, 'search_library', { query: 'Wentworth' })).toContain(
      'past the reader’s place',
    );
  });

  it('gives download links that work without the token', async () => {
    const t = await ok(client, 'get_download_links', { edition_id: ebookId });
    const url = /http\S+\?k=\S+/.exec(t)![0];
    const res = await app.request(url);
    expect(res.status).toBe(200);
    expect(
      Buffer.from(await res.arrayBuffer())
        .subarray(0, 2)
        .toString(),
    ).toBe('PK');
    // Bound to that one file, and not usable for anything else.
    const key = new URL(url).searchParams.get('k')!;
    expect((await app.request(`${ORIGIN}/api/v1/books?k=${key}`)).status).toBe(401);
    expect((await app.request(`${ORIGIN}/api/v1/files/${bookId}?k=${key}`)).status).toBe(401);
    // (The signature's first character: changing its last ones sometimes leaves it the same bytes.)
    const forged = url.replace(/\.(.)([^.]*)$/, (_, c, rest) => `.${c === 'A' ? 'B' : 'A'}${rest}`);
    expect(forged).not.toBe(url);
    expect((await app.request(forged)).status).toBe(401);
  });
});

describe('writing over MCP', () => {
  let client: Client;
  beforeAll(async () => {
    client = await mcp(writeToken, { name: 'codex-mcp-client' });
  });

  it('adds cards with their source, skipping repeats', async () => {
    const cards = [
      {
        question: 'What does Sir Walter read?',
        answer: 'The Baronetage',
        chapter: 1,
        paragraph: 2,
      },
      { question: 'Who is Mr. Shepherd?', answer: 'A lawyer', chapter: 2 },
    ];
    const t = await ok(client, 'add_cards', { book_id: bookId, cards });
    expect(t).toContain('Added 2 cards to “Persuasion”');
    expect(await ok(client, 'add_cards', { book_id: bookId, cards })).toContain('Skipped 2');
    const deckId = /decks\/([0-9a-f-]+)/.exec(t)![1];
    const deck = (await call('GET', `/api/v1/decks/${deckId}`)).json;
    const card = deck.cards.find((c: any) => c.answer === 'The Baronetage');
    expect(card.source).toMatchObject({
      label: 'Chapter 1',
      locator: { editionId: ebookId, para: 1 },
    });
    expect(await ok(client, 'get_study_material', { book_id: bookId })).toContain(short(card.id));
    await ok(client, 'update_card', { card_id: card.id, answer: 'Only the Baronetage' });
    const bad = await tool(client, 'add_cards', {
      book_id: bookId,
      cards: [{ question: 'New?', answer: 'x', chapter: 2, paragraph: 99 }],
    });
    expect(bad.isError).toBe(true);
  });

  it('saves notes with provenance and how far they reach', async () => {
    const t = await ok(client, 'save_notes', {
      book_id: bookId,
      kind: 'chapter_notes',
      title: 'Chapter 1: notes',
      markdown: '## What happens\nVanity.',
      from_chapter: 1,
      model: 'gpt-test',
    });
    const id = await idIn(ctx.sql, 'item', t);
    const d = (await call('GET', `/api/v1/derived/${id}`)).json;
    expect(d).toMatchObject({
      kind: 'chapter_notes',
      scope: { chapter: 'Chapter 1', editionId: ebookId },
      sources: [ebookId],
      provenance: { madeBy: 'librarian', agent: 'Codex', model: 'gpt-test' },
    });
    expect(d.reaches).toBeGreaterThan(0.5);
    expect(d.reaches).toBeLessThan(1);
    await ok(client, 'save_notes', { item_id: id, markdown: 'Second.' });
    expect(await ok(client, 'get_study_material', { item_id: id })).toContain('Second.');
    expect(await ok(client, 'get_study_material', { item_id: id, version: 1 })).toContain(
      'Vanity.',
    );
    // Text has versions, a title doesn't: Recent changes keeps the one it had.
    await ok(client, 'save_notes', { item_id: id, markdown: 'Third.', title: 'Vanity' });
    const { items } = (await call('GET', '/api/v1/access-tokens/activity')).json;
    expect(items[0].summary).toBe(`Saved a new version of “Vanity”, which was called “${d.title}”`);
    const whole = await ok(client, 'save_notes', {
      book_id: bookId,
      kind: 'summary',
      title: 'Summary',
      markdown: 'All of it.',
    });
    const w = (await call('GET', `/api/v1/derived/${await idIn(ctx.sql, 'item', whole)}`)).json;
    expect(w.reaches).toBe(1);
  });

  it('keeps shelves', async () => {
    const shelf = /shelf_id: (\S+)/.exec(
      await ok(client, 'add_to_shelf', { new_shelf: 'Austen' }),
    )![1];
    await ok(client, 'add_to_shelf', { shelf_id: shelf, book_ids: [bookId] });
    expect(await ok(client, 'search_library', { shelf_id: shelf })).toContain('Persuasion');
    await ok(client, 'change_shelf', { shelf_id: shelf, remove_book_ids: [bookId] });
    expect(await ok(client, 'library_overview', { show: 'shelves' })).toContain(
      '“Austen” (0 books)',
    );
  });

  it('renames a shelf', async () => {
    const shelf = /shelf_id: (\S+)/.exec(
      await ok(client, 'add_to_shelf', { new_shelf: 'Navy' }),
    )![1];
    expect(await ok(client, 'change_shelf', { shelf_id: shelf, name: ' The navy ' })).toBe(
      'Renamed the shelf “Navy” to “The navy”.',
    );
    expect(await ok(client, 'library_overview', { show: 'shelves' })).toContain(
      `“The navy” (0 books) · shelf_id: ${shelf}`,
    );
    const { items } = (await call('GET', '/api/v1/access-tokens/activity')).json;
    expect(items[0]).toMatchObject({
      tool: 'rename_shelf',
      summary: 'Renamed the shelf “Navy” to “The navy”',
    });
    expect((await tool(client, 'change_shelf', { shelf_id: shelf, name: ' ' })).isError).toBe(true);
  });

  it('deletes a shelf, keeps its books, and says how to make it again', async () => {
    const { tools } = await client.listTools();
    const spec = tools.find((t) => t.name === 'delete_for_good')!;
    expect(spec.annotations).toMatchObject({ destructiveHint: true });
    expect(spec.description).toContain('only after their yes');
    const shelf = /shelf_id: (\S+)/.exec(
      await ok(client, 'add_to_shelf', { new_shelf: 'Captains' }),
    )![1];
    await ok(client, 'add_to_shelf', { shelf_id: shelf, book_ids: [bookId] });

    const said = await agreed(client, 'delete_for_good', { what: 'shelf', shelf_id: shelf });
    expect(said).toContain(
      'Deleted the shelf “Captains”. The books that were on it are as they were.',
    );
    expect(said).toContain(`book_ids: ${short(bookId)}`);
    expect(await ok(client, 'library_overview', { show: 'shelves' })).not.toContain('Captains');
    expect((await call('GET', `/api/v1/books/${bookId}`)).status).toBe(200);
    const { items } = (await call('GET', '/api/v1/access-tokens/activity')).json;
    expect(items[0]).toMatchObject({
      tool: 'delete_shelf',
      client: 'Codex',
      summary: 'Deleted the shelf “Captains” with 1 book\n“Persuasion” by Jane Austen',
    });
    expect(
      (await tool(client, 'delete_for_good', { what: 'shelf', shelf_id: shelf })).text,
    ).toMatch(/^There is no shelf/);
  });

  it('keeps every book of a long shelf it deletes', async () => {
    const shelf = await idIn(
      ctx.sql,
      'shelf',
      await ok(client, 'add_to_shelf', { new_shelf: 'Long' }),
    );
    const [me] = await ctx.sql`select owner_id from books where id = ${bookId}`;
    const made = await ctx.sql`
      insert into books (owner_id, title, sort_title, norm_title, norm_author, folder, cover_color, deleted_at)
      select ${me!.owner_id}, 'A long enough title, number ' || n, lpad(n::text, 3, '0'), '', '', 'long-' || n, '#164838',
        case when n = 60 then now() end from generate_series(1, 60) n
      returning id, deleted_at`;
    await ctx.sql`insert into shelf_books (shelf_id, book_id)
      select ${shelf}, id from books where id in ${ctx.sql(made.map((b) => b.id))}`;
    const said = await agreed(client, 'delete_for_good', { what: 'shelf', shelf_id: shelf });
    const { items } = (await call('GET', '/api/v1/access-tokens/activity')).json;
    const lines = items[0].summary.split('\n');
    expect(lines[0]).toBe('Deleted the shelf “Long” with 59 books');
    expect(lines).toHaveLength(61);
    expect(lines[60]).toBe('“A long enough title, number 60” (in the trash)');

    // What it says to do works: the book in the trash isn't among those to put back.
    const trashed = made.find((b) => b.deleted_at)!.id;
    const ids = /and book_ids: (.+)/.exec(said)![1]!.split(', ');
    expect(ids).toHaveLength(59);
    expect(ids).not.toContain(short(trashed));
    expect(said).toContain(
      'One book on it is in the trash. move_to_trash with restore: true has to put it back before',
    );
    expect(said).toContain(`“A long enough title, number 60” (book_id: ${short(trashed)})`);
    const again = /shelf_id: (\S+)/.exec(
      await ok(client, 'add_to_shelf', { new_shelf: 'Long' }),
    )![1];
    await ok(client, 'add_to_shelf', { shelf_id: again, book_ids: ids });
    await agreed(client, 'delete_for_good', { what: 'shelf', shelf_id: again });
    await ctx.sql`delete from books where id in ${ctx.sql(made.map((b) => b.id))}`;
  });

  it('records what the agent changed', async () => {
    const { items } = (await call('GET', '/api/v1/access-tokens/activity')).json;
    expect(items[items.length - 1]).toMatchObject({
      tokenName: 'Agent',
      client: 'Codex',
      tool: 'add_cards',
      summary: 'Added 2 cards',
      bookTitle: 'Persuasion',
    });
    const t = (await call('GET', '/api/v1/access-tokens')).json.items[0];
    expect(t.lastClient).toBe('Codex');
    expect(t.lastUsedAt).toBeTruthy();
  });

  const upload = async (link: string, file: string) => {
    const res = await app.request(`${link}&name=${encodeURIComponent(path.basename(file))}`, {
      method: 'POST',
      body: readFileSync(file),
    });
    expect(res.status).toBe(201);
    return ((await res.json()) as any).id as string;
  };
  let audioId = '';

  it('adds an audiobook from uploads, with chapter audio, read-along and a transcript', async () => {
    const link = /http\S+/.exec(await ok(client, 'create_upload_link'))![0];
    const f = (n: string) => path.join(root, 'gen', n);
    makeMp3(f('one.mp3'), 'Chapter 1', 2);
    makeMp3(f('two.mp3'), 'Chapter 2', 2, 500);
    const t = await ok(client, 'add_book', {
      origin: 'made',
      book_id: bookId,
      files: [{ upload_id: await upload(link, f('one.mp3')), title: 'Chapter 1' }],
      chapter_audio: true,
      narrators: ['Sarah'],
      made_from_edition_id: ebookId,
      model: 'tts-test',
      voice_name: 'Sarah',
      cost_usd: 0.25,
    });
    expect(t).toContain('AI narration · Sarah');
    audioId = await idIn(ctx.sql, 'edition', t);
    await ok(client, 'add_chapter_audio', {
      edition_id: audioId,
      chapters: [{ upload_id: await upload(link, f('two.mp3')), title: 'Chapter 2' }],
    });
    const book = (await call('GET', `/api/v1/books/${bookId}`)).json;
    const ed = book.editions.find((e: any) => e.id === audioId);
    expect(ed.segments.map((s: any) => s.title)).toEqual(['Chapter 1', 'Chapter 2']);
    expect(ed.provenance).toMatchObject({ agent: 'Codex', costUsd: 0.25 });

    // Recording a chapter again keeps the audio from before, where the agent can get it to put it back.
    const before = ed.segments[1].fileId;
    makeMp3(f('two-again.mp3'), 'Chapter 2', 2, 600);
    await ok(client, 'add_chapter_audio', {
      edition_id: audioId,
      chapters: [{ upload_id: await upload(link, f('two-again.mp3')), replace: 2 }],
    });
    const links = await ok(client, 'get_download_links', { edition_id: audioId });
    const old = links.split('\n').findIndex((l) => l.includes('replaced by a newer recording'));
    const url = links.split('\n')[old + 1]!.trim();
    expect(url).toContain(`/files/${before}?k=`);
    expect((await app.request(url)).status).toBe(200);
    // It goes only when the user says so.
    const older = { edition_id: audioId };
    const asked = await tool(client, 'delete_for_good', { what: 'replaced_audio', ...older });
    expect(asked.isError).toBe(true);
    expect(asked.text).toMatch(/Nothing was changed.*1 older audio file of .* is deleted:/s);
    expect((await app.request(url)).status).toBe(200);
    const code = /and code: (\S+)/.exec(asked.text)![1]!;
    expect(await ok(client, 'delete_for_good', { what: 'replaced_audio', ...older, code })).toMatch(
      /^Deleted 1 older audio file of /,
    );
    expect((await app.request(url)).status).toBe(404);
    expect(await ok(client, 'delete_for_good', { what: 'replaced_audio', ...older })).toContain(
      'has no older audio',
    );

    // No transcript yet: chapters only.
    expect(await ok(client, 'read_text', { book_id: bookId, edition_id: audioId })).toContain(
      '2. Chapter 2',
    );
    writeFileSync(
      f('t.srt'),
      '1\n00:00:00,000 --> 00:00:01,500\nSir Walter Elliot\n\n2\n00:00:02,100 --> 00:00:03,000\nzanzibar <i>lawyer</i>\n',
    );
    await ok(client, 'add_transcript_or_read_along', {
      kind: 'transcript',
      audiobook_edition_id: audioId,
      upload_id: await upload(link, f('t.srt')),
      language: 'en',
    });
    const read = await ok(client, 'read_text', {
      book_id: bookId,
      edition_id: audioId,
      chapter: 2,
    });
    expect(read).toContain('[1] (0:02) zanzibar lawyer');
    expect(await ok(client, 'search_library', { query: 'zanzibar' })).toContain(
      `/listen/${audioId}?at=2100`,
    );

    writeFileSync(f('bad.json'), '{"spans": []}');
    const bad = await tool(client, 'add_transcript_or_read_along', {
      kind: 'read_along',
      audiobook_edition_id: audioId,
      ebook_edition_id: ebookId,
      upload_id: await upload(link, f('bad.json')),
    });
    expect(bad.isError).toBe(true);
    expect(bad.text).toContain('granularity');
    writeFileSync(
      f('sync.json'),
      JSON.stringify({
        granularity: 'paragraph',
        coverage: 0.9,
        spans: [{ href: 'c1.xhtml', para: 1, startMs: 0, endMs: 1500 }],
      }),
    );
    const addSync = async () =>
      ok(client, 'add_transcript_or_read_along', {
        kind: 'read_along',
        audiobook_edition_id: audioId,
        ebook_edition_id: ebookId,
        upload_id: await upload(link, f('sync.json')),
      });
    expect(await addSync()).toMatch(
      /: 90% of the ebook’s text synced\.\nHighlights in 1 of 2 audiobook chapters; none in “Chapter 2”\.$/,
    );
    expect((await call('GET', `/api/v1/editions/${audioId}/alignment`)).json.spans).toHaveLength(1);
    // Of many chapters without highlights, only some are named.
    const [was] = await db.sql`select chapters from editions where id = ${audioId}`;
    const many = Array.from({ length: 12 }, (_, i) => ({
      index: i,
      title: `Part ${i + 1}`,
      startMs: i * 1000,
      endMs: (i + 1) * 1000,
    }));
    await db.sql`update editions set chapters = ${db.sql.json(many)} where id = ${audioId}`;
    // (The one span runs on into the second chapter, which counts.)
    expect(await addSync()).toMatch(
      /Highlights in 2 of 12 audiobook chapters; none in “Part 3”, .*“Part 10” and 2 more\.$/,
    );
    await db.sql`update editions set chapters = ${db.sql.json(was!.chapters)} where id = ${audioId}`;
  });

  it('runs big additions as jobs that survive a restart', async () => {
    const link = /http\S+/.exec(await ok(client, 'create_upload_link'))![0];
    const files = [];
    for (let i = 0; i < 11; i++) {
      const file = path.join(root, 'gen', `part${String(i).padStart(2, '0')}.mp3`);
      makeMp3(file, `Part ${i}`, 1, 200 + i * 20);
      files.push({ upload_id: await upload(link, file) });
    }
    queued.length = 0;
    const t = await ok(client, 'add_book', {
      origin: 'made',
      book_id: bookId,
      files,
      title: 'Parts',
    });
    const jobId = /job_id: (\S+)/.exec(t)![1]!;
    expect(queued).toEqual([{ name: 'library-import', data: { jobId } }]);
    expect(await ok(client, 'job_status', { job_id: jobId })).toContain('Still working');
    // The worker stopped half way: the job goes back in the queue when it starts again.
    await ctx.sql`update jobs set status = 'running' where id = ${jobId}::uuid`;
    await runLibraryJob(system(ctx), jobId); // already running: not run twice
    await resumeLibraryJobs(system(ctx));
    await runLibraryJob(system(ctx), jobId);
    expect(await ok(client, 'job_status', { job_id: jobId })).toMatch(/Finished\. Added “Parts”/);
    // Done but not marked so: running it again finds the edition instead of adding another.
    await ctx.sql`update jobs set status = 'queued' where id = ${jobId}::uuid`;
    await runLibraryJob(system(ctx), jobId);
    const eds = (await call('GET', `/api/v1/books/${bookId}`)).json.editions;
    expect(eds.filter((e: any) => e.title === 'Parts')).toHaveLength(1);
    expect((await call('GET', '/api/v1/jobs')).json.items[0]).toMatchObject({
      id: jobId,
      status: 'done',
    });
  });

  it('answers with tasks for clients that know them', async () => {
    const ext = new TasksClientExtension();
    await mcp(writeToken, { modern: true, extensions: [ext] });
    const out = await ext.callTool({ name: 'run_server_job', arguments: { job: 'scan' } });
    expect(out.kind).toBe('task');
    const id = (out as any).task.taskId;
    expect((await ext.get(id)).status).toBe('working');
    await runScan(system(ctx), id, null);
    const done: any = await ext.waitFor(id, { pollIntervalMs: 10 });
    expect(done.status).toBe('completed');
    expect(done.result.content[0].text).toContain('Nothing new found');

    const link = /http\S+/.exec(await ok(client, 'create_upload_link'))![0];
    const files = [];
    for (let i = 0; i < 11; i++)
      files.push({
        upload_id: await upload(
          link,
          path.join(root, 'gen', `part${String(i).padStart(2, '0')}.mp3`),
        ),
      });
    const add: any = await ext.callTool({
      name: 'add_book',
      arguments: {
        book_id: bookId,
        files: files.slice().reverse(),
        title: 'Again',
        origin: 'made',
      },
    });
    const taskId = add.task.taskId;
    // Stopping one goes by what the connection may do, and shows in Recent changes, once.
    const looks = new TasksClientExtension();
    await mcp(readToken, { modern: true, extensions: [looks] });
    await expect(looks.cancel(taskId)).rejects.toThrow('Read only');
    expect((await looks.get(taskId)).status).toBe('working');
    await ext.cancel(taskId);
    await ext.cancel(taskId);
    expect((await ext.get(taskId)).status).toBe('cancelled');
    const stopped = (await call('GET', '/api/v1/access-tokens/activity')).json.items.filter(
      (a: any) => a.tool === 'stop_job',
    );
    expect(stopped).toMatchObject([{ summary: expect.stringMatching(/^Stopped: Adding/), bookId }]);

    // Tasks are the user's own.
    const [other] = await ctx.sql<{ id: string }[]>`
      insert into users (name, email, password_hash) values ('Two', 'two@example.com', 'x') returning id`;
    await ctx.sql`update jobs set user_id = ${other!.id}::uuid where id = ${id}::uuid`;
    await expect(ext.get(id)).rejects.toThrow();
    await ctx.sql`delete from users where id = ${other!.id}::uuid`;
  });

  it('keeps excerpts and adaptations apart from the reader’s place in the book', async () => {
    const link = /http\S+/.exec(await ok(client, 'create_upload_link'))![0];
    const f = (n: string) => path.join(root, 'gen', n);
    const get = async () => (await call('GET', `/api/v1/books/${bookId}`)).json;
    makeEpub(f('notes.epub'), { title: 'Cliff Notes' });
    const notesId = await idIn(
      ctx.sql,
      'edition',
      await ok(client, 'add_book', {
        origin: 'made',
        book_id: bookId,
        files: [{ upload_id: await upload(link, f('notes.epub')) }],
        title: 'Cliff Notes',
        made_from_edition_id: ebookId,
        extent: 'adaptation',
      }),
    );
    makeMp3(f('clip.mp3'), 'Clip', 2, 700);
    const clip = await ok(client, 'add_book', {
      origin: 'made',
      book_id: bookId,
      files: [{ upload_id: await upload(link, f('clip.mp3')) }],
      title: 'Cliff Notes: Chapter 1',
      made_from_edition_id: notesId,
      model: 'tts-test',
      voice_name: 'Adrian',
    });
    // What’s made from an adaptation is one too.
    expect(clip).toContain('AI narration · Adrian · adaptation, not the full book');
    const clipId = await idIn(ctx.sql, 'edition', clip);
    const before = await get();
    const finish = (id: string, secondsAgo: number) =>
      call('PUT', `/api/v1/progress/${id}`, {
        locator: { editionId: id, fraction: 1 },
        fraction: 1,
        label: 'The end',
        device: 'test',
        clientUpdatedAt: new Date(Date.now() - secondsAgo * 1000).toISOString(),
      });
    expect((await finish(clipId, 0)).status).toBe(200);
    expect((await finish(notesId, 0)).status).toBe(200);
    let b = await get();
    expect(b.editions.find((e: any) => e.id === clipId).extent).toBe('adaptation');
    expect(b.furthest).toBe(before.furthest);
    expect(b.furthest).toBeLessThan(0.9);
    expect(b.preferred).toEqual(before.preferred);
    expect(b.preferred.ebook).toBe(ebookId);
    expect(b.progress).toEqual(before.progress);
    expect(b.jump).toEqual(before.jump);
    const home = (await call('GET', '/api/v1/library/home')).json;
    expect(home.continue.map((x: any) => x.id)).toContain(bookId);

    // Reading it: no "not reached yet" marks that would come from the book’s own place.
    const contents = await ok(client, 'read_text', { book_id: bookId, edition_id: notesId });
    expect(contents).toContain('This edition is an adaptation');
    expect(contents).not.toContain('not reached yet');
    expect(await ok(client, 'search_library', { query: 'Wentworth' })).toContain(
      'from an adaptation',
    );
    // Notes on one of its chapters can’t say where they are in the book.
    const n = await ok(client, 'save_notes', {
      book_id: bookId,
      edition_id: notesId,
      kind: 'chapter_notes',
      title: 'From the notes',
      markdown: 'x',
      from_chapter: 1,
    });
    const d = (await call('GET', `/api/v1/derived/${await idIn(ctx.sql, 'item', n)}`)).json;
    expect(d.reaches).toBe(1);

    // As the full book, it counts again.
    await ok(client, 'update_details', { edition_id: clipId, extent: 'full' });
    b = await get();
    expect(b.furthest).toBe(1);
    await ok(client, 'update_details', { edition_id: clipId, extent: 'excerpt' });
    expect((await get()).furthest).toBe(before.furthest);
  });

  it('adds books from uploads with the checks of an import', async () => {
    const link = /http\S+/.exec(await ok(client, 'create_upload_link'))![0];
    const f = (n: string) => path.join(root, 'gen', n);
    makeEpub(f('emma.epub'), { title: 'Emma', date: '0101-01-01T00:00:00+00:00' });
    const t = await ok(client, 'add_book', {
      files: [{ upload_id: await upload(link, f('emma.epub')) }],
      origin: 'user_file',
    });
    expect(t).toMatch(/Added a new book:\n\[\w{8}\] “Emma” by Jane Austen · ebook/);
    const emma = await idIn(ctx.sql, 'book', t);
    const b = (await call('GET', `/api/v1/books/${emma}`)).json;
    expect(b.year).toBeUndefined(); // Calibre’s "unknown date"
    expect(b.editions[0].provenance).toEqual({ madeBy: 'owner' });
    expect(b.editions[0].files[0].name).toBe('emma.epub');
    expect(await ok(client, 'read_text', { book_id: emma, chapter: 2 })).toContain('Shepherd');

    // The same file again is refused, and says where it is.
    const again = await tool(client, 'add_book', {
      files: [{ upload_id: await upload(link, f('emma.epub')) }],
      origin: 'user_file',
    });
    expect(again.isError).toBe(true);
    expect(again.text).toContain(`already in the library as “Emma” (book_id: ${emma})`);

    // Its audiobook joins it.
    makeTagged(f('emma.mp3'), 'Emma', 2, 300);
    const joined = await ok(client, 'add_book', {
      files: [{ upload_id: await upload(link, f('emma.mp3')) }],
      origin: 'user_file',
    });
    expect(joined).toContain('already in the library, so the file was added to it');
    expect(joined).toContain(`[${short(emma)}] “Emma”`);
    // Another copy of the ebook joins too, and says so.
    makeEpub(f('emma2.epub'), { title: 'Emma', date: '1815' });
    const copy = await ok(client, 'add_book', {
      files: [{ upload_id: await upload(link, f('emma2.epub')) }],
      origin: 'user_file',
    });
    expect(copy).toContain('may be a second copy');

    // A file that says nothing about itself: the agent is told to fix the details.
    makeMp3(f('blank.mp3'), '', 1, 650);
    const blank = await ok(client, 'add_book', {
      files: [{ upload_id: await upload(link, f('blank.mp3')) }],
      origin: 'user_file',
    });
    expect(blank).toContain('“Blank” by Unknown author');
    expect(blank).toContain('update_details');

    writeFileSync(f('notes.txt'), 'hello');
    writeFileSync(f('broken.epub'), 'not a zip');
    for (const name of ['notes.txt', 'broken.epub']) {
      const r = await tool(client, 'add_book', {
        files: [{ upload_id: await upload(link, f(name)) }],
        origin: 'user_file',
      });
      expect(r.isError).toBe(true);
      expect(r.text).toContain(name);
    }
    expect(readdirSync(path.join(root, 'uploads')).filter((n) => n.startsWith('book-'))).toEqual(
      [],
    );
  });

  it('doesn’t offer a jump from a finished excerpt', async () => {
    const emma = (await call('GET', '/api/v1/books?q=Emma')).json.items[0].id;
    const get = async () => (await call('GET', `/api/v1/books/${emma}`)).json;
    let b = await get();
    const clip = b.editions.find((e: any) => e.kind === 'audiobook').id;
    const place = (editionId: string, fraction: number, more = {}) =>
      call('PUT', `/api/v1/progress/${editionId}`, {
        locator: { editionId, fraction, ...more },
        fraction,
        label: 'Here',
        device: 'test',
        clientUpdatedAt: new Date().toISOString(),
      });
    expect((await place(b.preferred.ebook, 0.1)).status).toBe(200);
    expect((await place(clip, 1, { audioMs: 2000 })).status).toBe(200);
    b = await get();
    expect(b.jump).toMatchObject({ from: 'audiobook', to: 'ebook' });
    expect(b.furthest).toBe(1);
    await ok(client, 'update_details', { edition_id: clip, extent: 'excerpt' });
    b = await get();
    expect(b.jump).toBeUndefined();
    expect(b.furthest).toBeCloseTo(0.1);
    // It’s the only audiobook, so Listen can still play it.
    expect(b.preferred.audiobook).toBe(clip);
  });

  it('adds a long audiobook as a job that names the book', async () => {
    const link = /http\S+/.exec(await ok(client, 'create_upload_link'))![0];
    const ids = [];
    for (let i = 0; i < 11; i++) {
      const file = path.join(root, 'gen', `track ${i}.mp3`);
      makeTagged(file, 'Lady Susan', 1, 900 + i * 20);
      ids.push(await upload(link, file));
    }
    const t = await ok(client, 'add_book', {
      files: ids.map((upload_id) => ({ upload_id })),
      origin: 'user_file',
    });
    const jobId = /job_id: (\S+)/.exec(t)![1]!;
    await runLibraryJob(system(ctx), jobId);
    const done = await ok(client, 'job_status', { job_id: jobId });
    expect(done).toMatch(/Added a new book:\n\[\w{8}\] “Lady Susan” by Jane Austen · audiobook/);
    // Finished but not marked so: running it again doesn’t add it twice.
    await ctx.sql`update jobs set status = 'queued' where id = ${jobId}::uuid`;
    await runLibraryJob(system(ctx), jobId);
    const books = (await call('GET', '/api/v1/books?q=Lady%20Susan')).json;
    expect(books.total).toBe(1);
    const b = (await call('GET', `/api/v1/books/${books.items[0].id}`)).json;
    expect(b.editions).toHaveLength(1);
    expect(b.editions[0].files).toHaveLength(11);
  });

  it('corrects a book’s details, only those given', async () => {
    const id = (await call('GET', '/api/v1/books?q=Lady%20Susan')).json.items[0].id;
    const t = await ok(client, 'update_details', { book_id: id, year: 1871, title: 'Lady Susan!' });
    expect(t).toContain('“Lady Susan!” by Jane Austen (1871)');
    expect(await ok(client, 'update_details', { book_id: id, year: null })).not.toContain('1871');
    const b = (await call('GET', `/api/v1/books/${id}`)).json;
    expect(b.title).toBe('Lady Susan!');
    expect(b.year).toBeUndefined();
    expect((await tool(client, 'update_details', { book_id: id })).isError).toBe(true);
    const { items } = (await call('GET', '/api/v1/access-tokens/activity')).json;
    expect(items[1]).toMatchObject({
      tool: 'update_book',
      summary: 'Changed the title and year of “Lady Susan!”',
    });
  });

  it('moves a workbook into its book, and takes it out again', async () => {
    const link = /http\S+/.exec(await ok(client, 'create_upload_link'))![0];
    const f = path.join(root, 'gen', 'workbook.epub');
    makeEpub(f, { title: 'The Persuasion Workbook', date: '1999' });
    const added = await ok(client, 'add_book', {
      files: [{ upload_id: await upload(link, f) }],
      origin: 'user_file',
    });
    const workbook = await idIn(ctx.sql, 'book', added);
    expect(workbook).not.toBe(bookId);

    const t = await ok(client, 'move_files', {
      as: 'companion',
      book_id: bookId,
      from_book_ids: [workbook],
    });
    expect(t).toContain('The Persuasion Workbook');
    expect((await call('GET', `/api/v1/books/${workbook}`)).status).toBe(404);
    const moved = (await call('GET', `/api/v1/books/${bookId}`)).json.editions.find(
      (e: { extent?: string }) => e.extent === 'companion',
    );
    expect(moved.wasBook).toBe(true);

    const out = await ok(client, 'move_files', { edition_id: moved.id });
    expect(out).toContain('“The Persuasion Workbook”');
    const activity = (await call('GET', '/api/v1/access-tokens/activity')).json.items;
    expect(activity.slice(0, 2).map((x: { tool: string }) => x.tool)).toEqual([
      'separate_edition',
      'move_into_book',
    ]);
  });

  it('names what a scan added', async () => {
    makeEpub(path.join(root, 'sources', 'sanditon.epub'), { title: 'Sanditon' });
    writeFileSync(path.join(root, 'sources', 'bad.epub'), 'not a zip');
    const t = await ok(client, 'run_server_job', { job: 'scan' });
    const jobId = /job_id: (\S+)/.exec(t)![1]!;
    await runScan(system(ctx), jobId, null);
    const done = await ok(client, 'job_status', { job_id: jobId });
    expect(done).toMatch(
      /Added 1 item:\n\[\w{8}\] “Sanditon” by Jane Austen .* · new edition_id: /,
    );
    expect(done).toContain('1 file couldn’t be read');
  });

  it('serves skills over MCP, as resources and as a zip', async () => {
    const c = await mcp(readToken, { modern: true });
    const skills = new SkillsClient(c);
    const listed = await skills.list();
    const names = listed.skills.map((s) => s.frontmatter.name).sort();
    for (const s of listed.skills) expect((await skills.read(s)).verified).toBe(true);
    expect(names).toEqual([
      'book-notes',
      'flashcards',
      'narrate-book',
      'read-along',
      'transcribe-audiobook',
    ]);
    expect(c.getInstructions()).toContain('skill://flashcards/SKILL.md');
    const legacy = await mcp(readToken);
    const res: any = await legacy.readResource({ uri: 'skill://flashcards/SKILL.md' });
    expect(res.contents[0].text).toContain('add_cards');
    const ref: any = await legacy.readResource({
      uri: 'skill://flashcards/references/twenty-rules.md',
    });
    expect(ref.contents[0].text).toContain('Keep it minimal');

    // An agent without a token to hand to curl gets them by the link that comes with its downloads.
    const links = await ok(c, 'get_download_links', { edition_id: ebookId });
    // Nothing of an earlier copy, which the agent may have changed, is written over.
    expect(links).toContain('mkdir carrel-skills && curl ');
    const link = /"([^"]*\/api\/v1\/skills\.zip\?k=[^"]+)"/.exec(links)![1]!;
    const linked = await app.request(link);
    expect(linked.status).toBe(200);
    expect(Object.keys(unzipSync(new Uint8Array(await linked.arrayBuffer())))).toContain(
      'narrate-book/scripts/narrate.py',
    );
    // It is for this alone, and nothing is had without a sign-in or a link.
    expect((await app.request('/api/v1/skills.zip')).status).toBe(401);
    expect((await app.request(link.replace('skills.zip', 'books'))).status).toBe(401);
    const work = /(\/api\/v1\/editions\/\S+\/work-file\?k=\S+)/.exec(links)![1]!;
    expect((await app.request(`/api/v1/skills.zip?${work.split('?')[1]}`)).status).toBe(401);

    const info = (await call('GET', '/api/v1/connections')).json;
    expect(info.mcpUrl).toBe(`${ORIGIN}/mcp`);
    expect(info.skills).toHaveLength(5);
    const zip = await app.request('/api/v1/skills.zip', {
      headers: { authorization: `Bearer ${readToken}` },
    });
    const files = unzipSync(new Uint8Array(await zip.arrayBuffer()));
    expect(Object.keys(files)).toContain('flashcards/references/twenty-rules.md');
    expect(Object.keys(files)).toContain('read-along/scripts/sync.py');
    expect(strFromU8(files['book-notes/SKILL.md']!)).toContain('save_notes');
  });

  it('every tool a skill names exists', async () => {
    const { tools } = await client.listTools();
    const names = new Set(tools.map((t) => t.name));
    const dir = path.resolve(import.meta.dirname, '../../../skills');
    for (const s of [
      'flashcards',
      'book-notes',
      'narrate-book',
      'read-along',
      'transcribe-audiobook',
    ]) {
      const md = readFileSync(path.join(dir, s, 'SKILL.md'), 'utf8');
      const params = new Set([
        'cost_usd',
        'chapter_audio',
        'made_from_edition_id',
        'from_chapter',
        'to_chapter',
        'item_id',
        'book_id',
        'chapter_notes',
        'study_guide',
      ]);
      for (const [, word] of md.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g))
        if (!params.has(word!)) expect(names, `${s} mentions ${word}`).toContain(word);
    }
  });

  it('links expire, and revoking a token ends them and the connection', async () => {
    const now = Date.now();
    const old = signLink(ctx, writeTokenId, 'upload', '*', now - LINK_TTL_MS - 5000).key;
    expect(await checkLink(ctx, old, 'upload', '*', now)).toBeNull();
    const live = signLink(ctx, writeTokenId, 'upload', '*', now).key;
    expect(await checkLink(ctx, live, 'upload', '*', now)).not.toBeNull();
    expect(await checkLink(ctx, live, 'file', '*', now)).toBeNull();
    expect((await call('DELETE', `/api/v1/access-tokens/${writeTokenId}`)).status).toBe(200);
    expect(await checkLink(ctx, live, 'upload', '*', now)).toBeNull();
    await expect(client.listTools()).rejects.toThrow();
    const { items } = (await call('GET', '/api/v1/access-tokens/activity')).json;
    expect(items[0].tokenName).toBe('Agent');
    expect(items[0].tokenId).toBeUndefined();
  });
});

describe('captions', () => {
  it('reads WebVTT with speakers', () => {
    expect(
      parseCaptions(
        'WEBVTT\n\nNOTE x\n\n00:01.000 --> 00:02.5 align:start\n<v Anne>Hello\nthere</v>\n',
      ),
    ).toEqual([{ startMs: 1000, endMs: 2500, text: 'Hello there', speaker: 'Anne' }]);
  });
});
