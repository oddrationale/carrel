/**
 * Every route and every agent tool, used by someone else than the owner of the library, and by nobody.
 * They may get nothing of the owner's, change nothing of it, and hear nothing about it.
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vite-plus/test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createApp } from '../src/api/app.js';
import { authMiddleware } from '../src/api/auth.js';
import type { AppEnv } from '../src/api/common.js';
import { needs, OWNER, OWNER_WRITE } from '../src/api/needs.js';
import { loadConfig } from '../src/config.js';
import { connect, runMigrations, type Database } from '../src/db/index.js';
import { EventHub, type LiveEvent } from '../src/lib/events.js';
import type { HttpError } from '../src/lib/http.js';
import { toolNeeds } from '../src/mcp/env.js';
import {
  audienceOfBook,
  audienceOfDerived,
  audienceOfEdition,
  mayHear,
} from '../src/services/access.js';
import { backupFile, backupStatus, listBackups, requestBackup } from '../src/services/backups.js';
import { libraryHome, listBooks } from '../src/services/books.js';
import { listNeedsLook, listShelves } from '../src/services/catalog.js';
import { forPerson, type AppCtx, type PersonCtx, type Role } from '../src/services/context.js';
import { getDerived } from '../src/services/derived.js';
import { runLibraryJob } from '../src/services/library-jobs.js';
import { getProgress } from '../src/services/progress.js';
import { search } from '../src/services/search.js';
import { DEFAULT_SETTINGS, getSettings } from '../src/services/settings.js';
import {
  addSource,
  browse,
  deleteSource,
  getSource,
  listSources,
  requestScan,
} from '../src/services/sources.js';
import { storageStatus } from '../src/services/storage.js';
import { getDeck, patchCard, reviewCard, undoLastReview } from '../src/services/study.js';
import { emptyTrash, trashBook } from '../src/services/trash.js';
import { listAccessTokens, signLink } from '../src/services/tokens.js';
import { getUpload } from '../src/services/uploads.js';
import { ROUTES, TOOLS, type RouteSample } from './access-samples.js';
import {
  addNarration,
  emptyLibrary,
  emptyServer,
  fillLibrary,
  MARK,
  type FullLibrary,
} from './full-library.js';
import { epub } from './make-epub.js';
import { NOT_YET } from './not-yet.js';
import { addAccount, system, withAccess, type TestPerson } from './people.js';
import { routesOf, type Declared } from './routes-of.js';

const DB = `carrel_access_${process.pid}`;
const ORIGIN = 'http://localhost';
let admin: postgres.Sql;
let db: Database;
let ctx: AppCtx;
let app: ReturnType<typeof createApp>;
let root: string;
let owner: TestPerson;
let other: TestPerson;
let third: TestPerson;
let library: FullLibrary;
/** The owner's first access token, by id */
let ownerToken: string;
let ids: { owner: string; other: string; third: string };
let routes: Declared[];

async function agentOf(p: TestPerson) {
  const tokens = await listAccessTokens(p.ctx);
  return tokens.find((t) => t.scope === 'write')!;
}

/** Start again: the owner's library as it was, and everyone signed in. */
async function reset() {
  await emptyServer(ctx);
  owner = await withAccess(ctx, ids.owner);
  other = await withAccess(ctx, ids.other);
  third = await withAccess(ctx, ids.third);
  const agent = await agentOf(owner);
  ownerToken = agent.id;
  library = await fillLibrary(owner.ctx, { tokenId: agent.id, tokenName: `${MARK} agent` });
}

beforeAll(async () => {
  const dbUrl = inject('dbUrl');
  admin = postgres(dbUrl, { max: 1, onnotice: () => {} });
  await admin.unsafe(`drop database if exists ${DB} with (force)`);
  await admin.unsafe(`create database ${DB}`);
  const url = new URL(dbUrl);
  url.pathname = `/${DB}`;
  root = mkdtempSync(path.join(tmpdir(), 'carrel-access-'));
  const config = {
    ...loadConfig({}),
    databaseUrl: url.toString(),
    publicUrl: ORIGIN,
    libraryDir: path.join(root, 'library'),
    sourcesDir: path.join(root, 'sources'),
    backupDir: path.join(root, 'backups'),
    uploadDir: path.join(root, 'uploads'),
    workDir: path.join(root, 'work'),
    webDir: path.join(root, 'no-web'),
    readerDir: path.join(root, 'no-reader'),
  };
  mkdirSync(config.workDir);
  await runMigrations(config.databaseUrl, config.migrationsDir);
  db = connect(config.databaseUrl, { max: 4 });
  ctx = { sql: db.sql, config, hub: new EventHub(db.sql) };
  await ctx.hub!.start();
  app = createApp(ctx);
  routes = routesOf(app).filter((r) => r.path.startsWith('/api/v1/') && r.needs?.who !== 'anyone');
  ids = {
    owner: await addAccount(ctx, 'Ishmael'),
    other: await addAccount(ctx, 'Pip'),
    third: await addAccount(ctx, 'Daggoo'),
  };
});

afterAll(async () => {
  await db?.close();
  await admin?.unsafe(`drop database if exists ${DB} with (force)`);
  await admin?.end();
  if (root) rmSync(root, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------- asking

async function ask(r: Declared, s: RouteSample, how: { bearer?: string; url?: string } = {}) {
  const res = await app.request(how.url ?? `/api/v1${s.path}`, {
    method: r.method,
    headers: {
      ...(how.bearer ? { authorization: `Bearer ${how.bearer}` } : {}),
      ...(s.body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(s.body !== undefined ? { body: JSON.stringify(s.body) } : {}),
  });
  if (!res.headers.get('content-type')?.startsWith('text/event-stream'))
    return { status: res.status, text: await res.text() };
  // Live updates never end: the first one will do.
  const reader = res.body!.getReader();
  const first = await reader.read();
  await reader.cancel();
  return { status: res.status, text: Buffer.from(first.value!).toString() };
}

/** A success is 200 or, for something new, 201. */
const answers = (status: number) => (status === 200 ? [200, 201] : [status]);

const sampleOf = (r: Declared) => {
  const make = ROUTES[r.key];
  if (!make) throw new Error(`${r.key} has no sample in access-samples.ts.`);
  return make(library, ownerToken);
};

/**
 * Whose a row `t` of each table is. (Everything that hangs on a book is its owner's, but for an edition
 * someone else added.) Null = the server's.
 */
const byBook = 'select b.owner_id from books b where b.id = t.book_id';
const byEdition = `select coalesce(e.added_by, b.owner_id) from editions e join books b on b.id = e.book_id where e.id = t.edition_id`;
/** (A transcript or read-along is of whoever added its audiobook.) */
const byDerived = (i: string) => `coalesce(
  (select e.added_by from editions e where e.id = ${i}.sources[1] and ${i}.kind in ('transcript', 'read_along')),
  (select b.owner_id from books b where b.id = ${i}.book_id))`;
const WHOSE: Record<string, string> = {
  users: 't.id',
  sessions: 't.user_id',
  access_tokens: 't.user_id',
  books: 't.owner_id',
  // (One author can have books of several people. Then it's anyone's but the one left out.)
  authors: `select b.owner_id from book_authors ba join books b on b.id = ba.book_id where ba.author_id = t.id
    order by b.owner_id = $1::uuid limit 1`,
  book_authors: byBook,
  editions: `coalesce(t.added_by, (${byBook}))`,
  files: byEdition,
  text_segments: byEdition,
  user_settings: 't.user_id',
  user_books: 't.user_id',
  derived_items: byDerived('t'),
  derived_versions: `select ${byDerived('i')} from derived_items i where i.id = t.item_id`,
  shelves: 't.user_id',
  shelf_books: 'select s.user_id from shelves s where s.id = t.shelf_id',
  progress: 't.user_id',
  decks: byBook,
  cards: byBook,
  card_reviews:
    'select b.owner_id from cards c join books b on b.id = c.book_id where c.id = t.card_id',
  needs_look: 't.user_id',
  sources: 't.user_id',
  source_files: 'select s.user_id from sources s where s.id = t.source_id',
  jobs: 't.user_id',
  backups: 't.user_id',
  token_activity: 't.user_id',
  settings: 'null',
  removed_objects: 'null',
  oauth_codes: 't.user_id',
  oauth_tokens: 'select a.user_id from access_tokens a where a.id = t.connection_id',
};

/** All there is that isn't this person's: everyone else's, and the server's. */
async function everything(but = ids.other): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const [t, whose] of Object.entries(WHOSE)) {
    // (When someone last used something isn't theirs to keep.)
    const row = ['access_tokens', 'sessions'].includes(t) ? 'select t.id' : 'select t.*';
    const rows = await ctx.sql.unsafe(
      `${row} from ${t} t where (${whose}) is distinct from $1::uuid order by t::text`,
      [but],
    );
    out[t] = JSON.stringify(rows);
  }
  return out;
}

/** Fails when a text has anything of the owner's in it. */
function expectNothingOf(before: Record<string, string>, text: string, what: string, sent = '') {
  expect(text, what).not.toContain(MARK);
  const known = new Set(
    JSON.stringify(before).match(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g),
  );
  for (const id of text.match(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g) ?? [])
    if (id !== ids.other && !sent.includes(id)) expect(known.has(id), `${what}: ${id}`).toBe(false);
}

/** Live updates go by way of the database. */
const settle = () => new Promise((r) => setTimeout(r, 150));

// ---------------------------------------------------------------------------- routes

describe('every route', () => {
  beforeEach(reset);

  it('is checked against every table', async () => {
    const tables = await ctx.sql<{ name: string }[]>`
      select table_name as name from information_schema.tables where table_schema = 'public' order by 1`;
    expect(tables.map((t) => t.name)).toEqual(Object.keys(WHOSE).sort());
  });

  it('has a sample, and every sample has a route', () => {
    expect(routes.length).toBeGreaterThan(80);
    expect(routes.map((r) => r.key).sort()).toEqual(Object.keys(ROUTES).sort());
  });

  it('refuses nobody', async () => {
    const before = await everything();
    for (const r of routes) {
      const a = await ask(r, sampleOf(r));
      expect(a.status, r.key).toBe(401);
      const wrong = await ask(r, sampleOf(r), { bearer: 'not-a-session' });
      expect(wrong.status, r.key).toBe(401);
      expectNothingOf(before, a.text + wrong.text, r.key);
    }
    expect(await everything()).toEqual(before);
  });

  it('gives someone else nothing of the owner’s, and lets them change nothing', async () => {
    const before = await everything();
    for (const r of routes) {
      const s = sampleOf(r);
      const { session } = r.key === 'POST /auth/logout' ? await withAccess(ctx, ids.other) : other;
      const a = await ask(r, s, { bearer: session });
      expect(answers(s.other), `${r.key}: ${a.status} ${a.text}`).toContain(a.status);
      expectNothingOf(before, a.text, r.key);
      for (const path of s.also ?? []) {
        const more = await ask(r, { ...s, path }, { bearer: session });
        expect(more.status, path).toBe(200);
        expectNothingOf(before, more.text, path);
      }
      if (r.method !== 'GET') expect(await everything(), r.key).toEqual(before);
    }
  });

  it('answers someone else as if the owner had no library: counts and settings too', async () => {
    // A number or a setting gives something away without naming it, so compare whole answers.
    const lists = routes
      .filter((r) => r.method === 'GET' && !['GET /events', 'GET /skills.zip'].includes(r.key))
      .map((r) => ({ r, s: sampleOf(r) }))
      .filter(({ s }) => s.other === 200)
      .flatMap(({ r, s }) => [s.path, ...(s.also ?? [])].map((path) => ({ r, s: { ...s, path } })));
    expect(lists.length).toBeGreaterThan(25);
    const all = async () => {
      const out: Record<string, string> = {};
      for (const { r, s } of lists) out[s.path] = (await ask(r, s, { bearer: other.session })).text;
      return out;
    };
    const withLibrary = await all();
    await emptyLibrary(ctx);
    expect(withLibrary).toEqual(await all());
  });

  it('is the same for their agents, where tokens may go at all', async () => {
    const before = await everything();
    for (const r of routes) {
      const s = sampleOf(r);
      const write = await ask(r, s, { bearer: other.writeToken });
      const read = await ask(r, s, { bearer: other.readToken });
      const expected = r.needs!.token === 'never' ? 403 : s.other;
      expect(answers(expected), `${r.key}: ${write.text}`).toContain(write.status);
      expect(answers(r.needs!.token === 'read' ? expected : 403), r.key).toContain(read.status);
      expectNothingOf(before, write.text + read.text, r.key);
    }
    expect(await everything()).toEqual(before);
  });

  it('checks links and sessions in the address like any other', async () => {
    const mine = await agentOf(other);
    const before = await everything();
    for (const r of routes) {
      const s = sampleOf(r);
      const plus = s.path.includes('?') ? '&' : '?';
      const inUrl = await ask(r, s, { url: `/api/v1${s.path}${plus}t=${other.session}` });
      expect(answers(r.needs!.sessionInUrl ? s.other : 401), r.key).toContain(inUrl.status);
      const resource = s.path.split(/[/?]/)[2]!;
      const link = (token: string, purpose = r.needs!.link ?? 'file') =>
        `/api/v1${s.path}${plus}k=${signLink(ctx, token, purpose, purpose === 'upload' ? '*' : resource).key}`;
      const theirs = await ask(r, s, { url: link(mine.id) });
      expect(answers(r.needs!.link ? s.other : 401), r.key).toContain(theirs.status);
      expectNothingOf(before, inUrl.text + theirs.text, r.key);
      if (!r.needs!.link) continue;
      expect((await ask(r, s, { url: link(ownerToken) })).status, r.key).toBeLessThan(300);
      const wrong = r.needs!.link === 'file' ? 'content' : 'file';
      expect((await ask(r, s, { url: link(ownerToken, wrong) })).status, r.key).toBe(401);
      // One made for something else of the same kind.
      if (r.needs!.link === 'upload') continue;
      const elsewhere = `/api/v1${s.path}${plus}k=${signLink(ctx, ownerToken, r.needs!.link, library.other).key}`;
      expect((await ask(r, s, { url: elsewhere })).status, r.key).toBe(401);
    }
    expect(await everything()).toEqual(before);
  });

  it('works for the owner, and nobody else hears of it', async () => {
    const heard: LiveEvent[] = [];
    const own: LiveEvent[] = [];
    const stops = [
      ctx.hub!.subscribe(mayHear(other.ctx), (e) => heard.push(e)),
      ctx.hub!.subscribe(mayHear(owner.ctx), (e) => own.push(e)),
    ];
    for (const r of routes) {
      const s = sampleOf(r);
      const a = await ask(r, s, { bearer: owner.session });
      if (s.owner) expect(a.status, r.key).toBe(s.owner);
      else expect(a.status, `${r.key}: ${a.text}`).toBeLessThan(300);
      for (const path of s.also ?? [])
        expect((await ask(r, { ...s, path }, { bearer: owner.session })).text, path).toContain(
          MARK,
        );
      if (r.method === 'GET') continue;
      await reset();
    }
    await settle();
    for (const stop of stops) stop();
    expect(heard).toEqual([]);
    expect(own.length).toBeGreaterThan(20);
  });
});

// ---------------------------------------------------------------------------- agent tools

describe('every agent tool', () => {
  const open: Client[] = [];
  beforeEach(reset);
  afterAll(async () => {
    for (const c of open) await c.close().catch(() => {});
  });

  async function connectAs(token: string): Promise<Client> {
    const client = new Client({ name: 'test-agent', version: '1.0.0' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
        fetch: (async (url: string | URL, init?: RequestInit) =>
          app.request(String(url), init)) as typeof fetch,
      }),
    );
    open.push(client);
    return client;
  }
  /** (A tool that isn't offered to someone fails like one that doesn't exist.) */
  async function use(client: Client, name: string, args: Record<string, unknown>) {
    try {
      const r: any = await client.callTool({ name, arguments: args });
      return { text: String(r.content?.[0]?.text), isError: !!r.isError };
    } catch (e) {
      return { text: String(e), isError: true };
    }
  }

  /** All of them. (They say what they need when an agent of the owner's connects.) */
  async function tools() {
    const client = await connectAs(owner.writeToken);
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names.sort()).toEqual(Object.keys(TOOLS).sort());
    return names.map((name) => ({ name, needs: toolNeeds.get(name)! }));
  }

  it('needs a token', async () => {
    const res = await app.request('/mcp', { method: 'POST', body: '{}' });
    expect(res.status).toBe(401);
  });

  it('gives someone else nothing of the owner’s, and lets them change nothing', async () => {
    const all = await tools();
    const client = await connectAs(other.writeToken);
    const offered = (await client.listTools()).tools.map((t) => t.name);
    const before = await everything();
    for (const { name, needs } of all) {
      expect(offered.includes(name), name).toBe(needs.who !== 'owner');
      const s = TOOLS[name]!(library);
      const a = await use(client, name, s.args);
      expect(a.isError, `${name}: ${a.text}`).toBe(s.other === 'error');
      expect(a.text, name).not.toContain('Something went wrong');
      expectNothingOf(before, a.text, name);
      if (needs.token === 'write') expect(await everything(), name).toEqual(before);
    }
  });

  it('answers someone else as if the owner had no library: counts too', async () => {
    // (An upload link and a shelf are new each time.)
    const reads = (await tools())
      .filter((t) => t.needs.token === 'read' || TOOLS[t.name]!(library).other === 'nothing')
      .filter((t) => !['create_upload_link', 'create_shelf'].includes(t.name))
      .map((t) => ({ name: t.name, args: TOOLS[t.name]!(library).args }));
    expect(reads.length).toBeGreaterThan(10);
    const client = await connectAs(other.writeToken);
    const answers = async () => {
      const out: Record<string, string> = {};
      for (const t of reads) out[t.name] = (await use(client, t.name, t.args)).text;
      return out;
    };
    const withLibrary = await answers();
    await emptyLibrary(ctx);
    expect(withLibrary).toEqual(await answers());
  });

  it('works for the owner, and nobody else hears of it', async () => {
    const heard: LiveEvent[] = [];
    const own: LiveEvent[] = [];
    const stops = [
      ctx.hub!.subscribe(mayHear(other.ctx), (e) => heard.push(e)),
      ctx.hub!.subscribe(mayHear(owner.ctx), (e) => own.push(e)),
    ];
    for (const { name, needs } of await tools()) {
      const a = await use(await connectAs(owner.writeToken), name, TOOLS[name]!(library).args);
      expect(a.isError, `${name}: ${a.text}`).toBe(false);
      if (needs.token === 'read') continue;
      await reset();
    }
    await settle();
    for (const stop of stops) stop();
    expect(heard).toEqual([]);
    expect(own.length).toBeGreaterThan(10);
  });
});

// ---------------------------------------------------------------------------- one guard behind another

/** What only the person who runs the server may do, asked of the services directly. */
const FOR_THE_SERVER: Record<string, (c: PersonCtx, l: FullLibrary) => Promise<unknown>> = {
  'sources.listSources': (c) => listSources(c),
  'sources.getSource': (c, l) => getSource(c, l.source),
  'sources.browse': (c) => browse(c),
  'sources.addSource': (c) => addSource(c, { path: `${MARK} new` }),
  'sources.deleteSource': (c, l) => deleteSource(c, l.source),
  'sources.requestScan': (c) => requestScan(c),
  'storage.storageStatus': (c) => storageStatus(c),
  'backups.listBackups': (c) => listBackups(c),
  'backups.requestBackup': (c) => requestBackup(c),
  'backups.backupFile': (c, l) => backupFile(c, l.backup),
};

/** The route asks who runs the server, and so does the service. Each has to hold without the other. */
describe('what only the person who runs the server may do', () => {
  const ONLY = 'Only the person who runs this server can do this.';
  beforeEach(reset);

  it('is refused by the services, whatever let the request through', async () => {
    const checking = readdirSync(path.join(import.meta.dirname, '../src/services')).flatMap((f) =>
      readFileSync(path.join(import.meta.dirname, '../src/services', f), 'utf8')
        .split(/^export async function /m)
        .slice(1)
        .filter((fn) => fn.includes('checkRunsServer(ctx)'))
        .map((fn) => `${path.basename(f, '.ts')}.${/^\w+/.exec(fn)![0]}`),
    );
    expect(checking.sort()).toEqual(Object.keys(FOR_THE_SERVER).sort());

    const before = await everything();
    for (const [name, use] of Object.entries(FOR_THE_SERVER))
      await expect(use(other.ctx, library), name).rejects.toThrow(ONLY);
    expect(await backupStatus(other.ctx, library.backup)).toBeNull();
    expect(await everything()).toEqual(before);
    for (const [name, use] of Object.entries(FOR_THE_SERVER)) {
      // For the owner each one works, so that the refusals above are about the person.
      await use(owner.ctx, library).catch((e: unknown) => {
        throw new Error(`${name} for the owner: ${String(e)}`);
      });
      await reset();
    }
  });

  it('is refused at the route, whatever the service does', async () => {
    const bare = new Hono<AppEnv>();
    bare.onError((e) => new Response(e.message, { status: (e as HttpError).status }));
    bare.use(authMiddleware(ctx));
    bare.get('/api/v1/server', needs(OWNER), (c) => c.text('in'));
    bare.get('/api/v1/server-by-agent', needs(OWNER_WRITE), (c) => c.text('in'));
    const as = async (url: string, bearer: string) => {
      const res = await bare.request(url, { headers: { authorization: `Bearer ${bearer}` } });
      return `${res.status} ${await res.text()}`;
    };
    expect(await as('/api/v1/server', owner.session)).toBe('200 in');
    expect(await as('/api/v1/server', other.session)).toBe(`403 ${ONLY}`);
    expect(await as('/api/v1/server-by-agent', owner.writeToken)).toBe('200 in');
    expect(await as('/api/v1/server-by-agent', other.writeToken)).toBe(`403 ${ONLY}`);
  });
});

describe('whose the library is', () => {
  beforeEach(reset);

  it('has nothing to do with who runs the server', async () => {
    const as = (id: string, role: Role) => forPerson(ctx, { id, role });
    for (const role of ['owner', 'member'] as const) {
      expect((await listBooks(as(ids.owner, role), {})).total, role).toBe(2);
      expect((await listBooks(as(ids.other, role), {})).total, role).toBe(0);
    }
    const before = await everything();
    const pretender = as(ids.other, 'owner');
    expect(await libraryHome(pretender)).toMatchObject({ total: 0, trashCount: 0 });
    expect((await search(pretender, MARK)).books).toEqual([]);
    expect(await listShelves(pretender)).toEqual([]);
    expect(await listNeedsLook(pretender)).toEqual([]);
    expect(await getSettings(pretender)).toEqual(DEFAULT_SETTINGS);
    expect(await getProgress(pretender, library.ebook)).toBeNull();
    await expect(getDerived(pretender, library.notes)).rejects.toThrow('wasn’t found');
    await expect(getDeck(pretender, library.deck)).rejects.toThrow('not found');
    await expect(patchCard(pretender, library.card, {})).rejects.toThrow('not found');
    await expect(reviewCard(pretender, library.card, 'good', 1)).rejects.toThrow('not found');
    await expect(undoLastReview(pretender)).rejects.toThrow('Nothing to undo');
    await expect(trashBook(pretender, library.book)).rejects.toThrow('not found');
    expect(await emptyTrash(pretender)).toBe(0);
    expect(await everything()).toEqual(before);
  });
});

// ---------------------------------------------------------------------------- behind other checks

/** Rules that the walk above doesn't reach, because another one refuses someone else first. Asked directly. */
describe('what another check comes before', () => {
  beforeEach(reset);

  it('a file someone sent is only theirs to use', async () => {
    await expect(getUpload(owner.ctx, library.audio)).resolves.toMatchObject({ id: library.audio });
    await expect(getUpload(system(ctx), library.audio)).resolves.toMatchObject({
      id: library.audio,
    });
    await expect(getUpload(other.ctx, library.audio)).rejects.toThrow('wasn’t found');
  });

  it('a job runs as whoever started it, not as whoever runs the server', async () => {
    const before = await everything();
    const work = {
      op: 'add_book',
      req: { files: [library.audio], provenance: { madeBy: 'owner' }, label: 'Theirs' },
    };
    const [job] = await ctx.sql<{ id: string }[]>`
      insert into jobs (kind, status, label, payload, user_id)
      values ('import', 'queued', 'Adding theirs', ${ctx.sql.json({ work } as never)}, ${ids.other}::uuid)
      returning id`;
    await runLibraryJob(system(ctx), job!.id);
    const [done] = await ctx.sql<{ status: string; error: string }[]>`
      select status, error from jobs where id = ${job!.id}::uuid`;
    expect(done).toMatchObject({ status: 'failed' });
    expect(done!.error).toContain('upload wasn’t found');
    expect(await everything()).toEqual(before);
    // The owner doesn't see it among their jobs, and its own person does.
    const jobsOf = async (p: TestPerson) =>
      (
        await app.request('/api/v1/jobs', { headers: { authorization: `Bearer ${p.session}` } })
      ).text();
    expect(await jobsOf(owner)).not.toContain(job!.id);
    expect(await jobsOf(other)).toContain(job!.id);
  });
});

// ---------------------------------------------------------------------------- everyone has a library

/** Requests as someone; throws the answer when it isn't a success. */
const requestsOf =
  (p: () => TestPerson) =>
  async (method: string, url: string, body?: unknown): Promise<any> => {
    const file = Buffer.isBuffer(body);
    const res = await app.request(`/api/v1${url}`, {
      method,
      headers: {
        authorization: `Bearer ${p().session}`,
        ...(file ? {} : { 'content-type': 'application/json' }),
      },
      ...(body !== undefined ? { body: file ? new Uint8Array(body) : JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`${res.status} ${text}`);
    return text ? JSON.parse(text) : undefined;
  };
const asOwner = requestsOf(() => owner);
const asOther = requestsOf(() => other);
const asThird = requestsOf(() => third);

/** What someone's agent is told; throws it when it's an error. */
async function agentSays(p: TestPerson, name: string, args: Record<string, unknown>) {
  const client = new Client({ name: 'test-agent', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${p.writeToken}` } },
      fetch: (async (url: string | URL, init?: RequestInit) =>
        app.request(String(url), init)) as typeof fetch,
    }),
  );
  const r: any = await client.callTool({ name, arguments: args });
  await client.close();
  if (r.isError) throw new Error(r.content[0].text);
  return r.content[0].text as string;
}

const sendEpub = async (as: typeof asOther, title: string) =>
  (
    await as(
      'POST',
      `/uploads?name=${encodeURIComponent(`${title}.epub`)}`,
      epub(title, 'Pip', ['Mine.']),
    )
  ).id as string;

/** The other person's agent adds a book for them. */
async function theirBook(title = 'Mine'): Promise<string> {
  const text = await agentSays(other, 'add_book', { upload_ids: [await sendEpub(asOther, title)] });
  return /book_id: ([0-9a-f-]+)/.exec(text)![1]!;
}

describe('everyone has a library of their own', () => {
  beforeEach(reset);

  /** Whatever they do, nothing of the owner's changes, and the owner doesn't see it. */
  async function apart(work: () => Promise<void>, urls: string[]) {
    const before = await everything();
    const seen = async () => Promise.all(urls.map((u) => asOwner('GET', u)));
    const saw = await seen();
    await work();
    expect(await everything()).toEqual(before);
    expect(await seen()).toEqual(saw);
  }

  it('has shelves', () =>
    apart(async () => {
      const s = await asOther('POST', '/shelves', { name: 'Mine' });
      await asOther('PATCH', `/shelves/${s.id}`, { name: 'Still mine' });
      await agentSays(other, 'create_shelf', { name: 'My agent’s' });
      const { items } = await asOther('GET', '/shelves');
      expect(items.map((i: any) => i.name)).toEqual(['My agent’s', 'Still mine']);
    }, ['/shelves']));

  it('has settings', () =>
    apart(async () => {
      await asOther('PATCH', '/settings', { newCardsPerDay: 30 });
      expect(await asOther('GET', '/settings')).toEqual({ newCardsPerDay: 30, theme: 'system' });
    }, ['/settings']));

  it('has books, which not even whoever runs the server sees', () =>
    apart(async () => {
      const book = await theirBook();
      expect((await asOther('GET', `/books/${book}`)).title).toBe('Mine');
      expect((await asOther('GET', '/library/home')).total).toBe(1);
      await expect(asOwner('GET', `/books/${book}`)).rejects.toThrow('404');
    }, ['/books', '/library/home', '/authors', '/search?q=mine', '/jobs']));

  it('reads, chooses what opens, makes cards and notes', () =>
    apart(async () => {
      const book = await theirBook();
      const [e] = (await asOther('GET', `/books/${book}`)).editions;
      await asOther('PUT', `/progress/${e.id}`, {
        locator: { editionId: e.id, fraction: 0.5 },
        fraction: 0.5,
        label: 'Half',
        clientUpdatedAt: new Date().toISOString(),
      });
      await asOther('PATCH', `/editions/${e.id}`, { preferred: true });
      const card = await asOther('POST', '/cards', { bookId: book, question: 'Q', answer: 'A' });
      await asOther('POST', `/review/${card.id}`, { rating: 'good', durationMs: 900 });
      await asOther('POST', `/books/${book}/derived`, {
        kind: 'summary',
        title: 'Mine',
        format: 'markdown',
        body: 'Mine',
        provenance: { madeBy: 'owner' },
      });
      const b = await asOther('GET', `/books/${book}`);
      expect(b).toMatchObject({ reading: { fraction: 0.5 }, deck: { total: 1 } });
      expect(b.derived).toHaveLength(1);
      expect(b.editions[0].preferred).toBe(true);
      expect((await asOther('GET', '/study/stats')).reviewsToday).toBe(1);
    }, ['/library/home', '/decks', '/study/stats', '/study/summary', '/review/next']));

  it('puts a book in the trash and takes it out again', () =>
    apart(async () => {
      const book = await theirBook();
      await asOther('DELETE', `/books/${book}`);
      expect((await asOther('GET', '/trash')).items).toHaveLength(1);
      await asOther('POST', `/trash/${book}/restore`);
      await asOther('DELETE', `/books/${book}`);
      await asOther('DELETE', '/trash');
      expect((await asOther('GET', '/library/home')).total).toBe(0);
    }, ['/trash', '/library/home']));
});

// ---------------------------------------------------------------------------- shared books

/** Nothing can be shared in the app yet, so these say so in the database. */
describe('a narration someone adds to a shared book', () => {
  const NARRATOR = 'Tashtego';
  let added: Awaited<ReturnType<typeof addNarration>>;
  beforeEach(async () => {
    await reset();
    await ctx.sql`update books set shared_at = now() where id = ${library.book}::uuid`;
    added = await addNarration(other.ctx, library, NARRATOR);
  });

  /** Who finds it: the edition, its transcript and its read-along, wherever they could turn up. */
  async function whoSees(): Promise<string[]> {
    const out: string[] = [];
    for (const [name, as, p] of [
      ['owner', asOwner, owner],
      ['adder', asOther, other],
      ['third', asThird, third],
    ] as const) {
      const status = async (url: string) =>
        as('GET', url).then(
          (a) => ({ ok: true, text: JSON.stringify(a) }),
          (e: Error) => ({ ok: false, text: e.message }),
        );
      const direct = [
        `/editions/${added.edition}`,
        `/editions/${added.edition}/toc`,
        `/editions/${added.edition}/audio`,
        `/editions/${added.edition}/transcript`,
        `/editions/${added.edition}/alignment`,
        `/editions/${added.edition}/alignment?ebook=${library.ebook}`,
        `/editions/${added.edition}/work-file`,
        `/derived/${added.transcript}`,
        `/derived/${added.readAlong}`,
        // (Its content isn't JSON the API made, but it is JSON.)
        `/derived/${added.transcript}/content`,
      ];
      const opened = await Promise.all(direct.map(status));
      const sees = opened[0]!.ok;
      for (const [i, a] of opened.entries()) {
        expect(a.ok, `${name} ${direct[i]}`).toBe(sees);
        if (!sees) expect(a.text, `${name} ${direct[i]}`).toMatch(/^404 /);
      }
      const passing = await Promise.all(
        [
          `/books/${library.book}`,
          `/books/${library.book}/derived`,
          '/search?q=whispered&transcripts=true',
        ].map(status),
      );
      const mentions = new RegExp(`${NARRATOR}|${Object.values(added).join('|')}`);
      for (const a of passing) expect(mentions.test(a.text), `${name}: ${a.text}`).toBe(sees);
      const text = await agentSays(p, 'get_book', { book_id: library.book }).catch(String);
      expect(mentions.test(text), `${name}: ${text}`).toBe(sees);
      // And they hear about what they see, and about nothing else.
      const hears = mayHear(p.ctx);
      for (const to of [
        await audienceOfEdition(system(ctx), added.edition),
        await audienceOfDerived(system(ctx), added.transcript),
        await audienceOfDerived(system(ctx), added.readAlong),
      ])
        expect(hears(to), name).toBe(sees);
      if (sees) out.push(name);
    }
    return out;
  }

  it('is seen by who may see it, with its transcript and read-along', async () => {
    const { sql } = ctx;
    expect(await whoSees()).toEqual(['adder']);
    await sql`update editions set shared_at = now() where id = ${added.edition}::uuid`;
    expect(await whoSees()).toEqual(['owner', 'adder', 'third']);
    await sql`update editions set hidden_at = now() where id = ${added.edition}::uuid`;
    expect(await whoSees()).toEqual(['adder']);
    await sql`update editions set hidden_at = null where id = ${added.edition}::uuid`;
    // Without the book there is nothing to see for whoever added to it.
    await sql`update books set shared_at = null where id = ${library.book}::uuid`;
    expect(await whoSees()).toEqual(['owner']);
  });

  it('is only its adder’s to change, also when everyone sees it', async () => {
    await ctx.sql`update editions set shared_at = now() where id = ${added.edition}::uuid`;
    const transcript = {
      segments: [{ startMs: 0, endMs: 900, text: 'Changed' }],
      provenance: { madeBy: 'owner' },
    };
    const readAlong = {
      ebookEditionId: library.ebook,
      granularity: 'paragraph',
      coverage: 1,
      spans: [{ href: 'c1.xhtml', para: 0, startMs: 0, endMs: 900 }],
      provenance: { madeBy: 'owner' },
    };
    const changes: [string, string, unknown?][] = [
      ['PUT', `/editions/${added.edition}/transcript`, transcript],
      ['PUT', `/editions/${added.edition}/alignment`, readAlong],
      ['PATCH', `/editions/${added.edition}`, { title: 'Changed' }],
      ['POST', `/editions/${added.edition}/segments`, { segments: [{ upload: library.audio }] }],
      ['POST', `/editions/${added.edition}/separate`],
      ['PATCH', `/derived/${added.transcript}`, { title: 'Changed' }],
      ['DELETE', `/derived/${added.transcript}`],
      ['DELETE', `/derived/${added.readAlong}`],
      ['DELETE', `/editions/${added.edition}`],
    ];
    const before = await everything(ids.other);
    const theirs = await everything(ids.owner);
    for (const as of [asOwner, asThird])
      for (const [method, url, body] of changes)
        await expect(as(method, url, body), `${method} ${url}`).rejects.toThrow(/^403 /);
    expect(await everything(ids.other)).toEqual(before);
    expect(await everything(ids.owner)).toEqual(theirs);

    for (const [method, url, body] of changes)
      if (!url.endsWith('segments') && !url.endsWith('separate')) await asOther(method, url, body);
    expect(await everything(ids.other)).toEqual(before);
    expect(await whoSees()).toEqual([]);
  });

  it('leaves the rest of the book as it was: what came with it is seen by everyone, notes by its owner', async () => {
    for (const [as, notes] of [
      [asOwner, true],
      [asOther, false],
      [asThird, false],
    ] as const) {
      const b = await as('GET', `/books/${library.book}`);
      const kinds = b.derived
        .filter((d: any) => !Object.values(added).includes(d.id))
        .map((d: any) => d.kind);
      expect(kinds).toEqual(
        notes ? ['read_along', 'summary', 'transcript'] : ['read_along', 'transcript'],
      );
      const t = await as('GET', `/editions/${library.audiobook}/transcript`);
      expect(t.segments[0].text).toContain(MARK);
      await (notes
        ? as('GET', `/derived/${library.notes}`)
        : expect(as('GET', `/derived/${library.notes}`)).rejects.toThrow('404'));
      const to = await audienceOfBook(system(ctx), library.book);
      expect(to).toEqual({ everyone: true });
    }
  });
});

// ---------------------------------------------------------------------------- what comes next

describe('not yet: on a book someone shared', () => {
  beforeEach(reset);
  // This test fails for whatever works by now: take it off the list, and make it a test of its own.
  it.each(NOT_YET)('$what', async ({ attempt }) => {
    await ctx.sql`update books set shared_at = now() where id = ${library.book}::uuid`;
    const before = await everything();
    const world = { call: asOther, file: () => sendEpub(asOther, 'Mine'), shared: library.book };
    await expect(attempt(world)).rejects.toThrow(/^403 .*For now, only they can add to it/);
    expect(await everything()).toEqual(before);
  });
});
