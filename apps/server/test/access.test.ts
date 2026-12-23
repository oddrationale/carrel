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
import { mayHear } from '../src/services/access.js';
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
import { emptyLibrary, emptyServer, fillLibrary, MARK, type FullLibrary } from './full-library.js';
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
let library: FullLibrary;
/** The owner's first access token, by id */
let ownerToken: string;
let ids: { owner: string; other: string };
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
  ids = { owner: await addAccount(ctx, 'Ishmael'), other: await addAccount(ctx, 'Pip') };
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

const sampleOf = (r: Declared) => {
  const make = ROUTES[r.key];
  if (!make) throw new Error(`${r.key} has no sample in access-samples.ts.`);
  return make(library, ownerToken);
};

/** All that is the owner's or the server's, as it is now. */
async function everything(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const t of [
    'users',
    'books',
    'authors',
    'book_authors',
    'editions',
    'files',
    'text_segments',
    'settings',
    'derived_items',
    'derived_versions',
    'shelves',
    'shelf_books',
    'progress',
    'decks',
    'cards',
    'card_reviews',
    'needs_look',
    'sources',
    'source_files',
    'removed_objects',
  ])
    out[t] = JSON.stringify(await ctx.sql`select t.* from ${ctx.sql(t)} t order by t::text`);
  for (const t of ['jobs', 'backups', 'token_activity'])
    out[t] = JSON.stringify(
      await ctx.sql`select t.* from ${ctx.sql(t)} t where user_id is distinct from ${ids.other}::uuid order by t::text`,
    );
  // (When one was last used isn't theirs to keep.)
  for (const t of ['access_tokens', 'sessions'])
    out[t] = JSON.stringify(
      await ctx.sql`select id from ${ctx.sql(t)} where user_id is distinct from ${ids.other}::uuid order by id`,
    );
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
      const status = s.other === 200 ? [200, 201] : [s.other];
      expect(status, `${r.key}: ${a.status} ${a.text}`).toContain(a.status);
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
    const answers = async () => {
      const out: Record<string, string> = {};
      for (const { r, s } of lists) out[s.path] = (await ask(r, s, { bearer: other.session })).text;
      return out;
    };
    const withLibrary = await answers();
    await emptyLibrary(ctx);
    expect(withLibrary).toEqual(await answers());
  });

  it('is the same for their agents, where tokens may go at all', async () => {
    const before = await everything();
    for (const r of routes) {
      const s = sampleOf(r);
      const write = await ask(r, s, { bearer: other.writeToken });
      const read = await ask(r, s, { bearer: other.readToken });
      const expected = r.needs!.token === 'never' ? 403 : s.other;
      expect(write.status, `${r.key}: ${write.text}`).toBe(expected);
      expect(read.status, r.key).toBe(r.needs!.token === 'read' ? expected : 403);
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
      expect(inUrl.status, r.key).toBe(r.needs!.sessionInUrl ? s.other : 401);
      const resource = s.path.split(/[/?]/)[2]!;
      const link = (token: string, purpose = r.needs!.link ?? 'file') =>
        `/api/v1${s.path}${plus}k=${signLink(ctx, token, purpose, purpose === 'upload' ? '*' : resource).key}`;
      const theirs = await ask(r, s, { url: link(mine.id) });
      expect(theirs.status, r.key).toBe(r.needs!.link ? s.other : 401);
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
    // (An upload link is new each time.)
    const reads = (await tools())
      .filter((t) => t.needs.token === 'read' || TOOLS[t.name]!(library).other === 'nothing')
      .filter((t) => t.name !== 'create_upload_link')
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

/**
 * Rules that the walk above can't reach, because today another one refuses someone else first (they can't
 * add anything yet). Asked directly, so they hold when that one goes.
 */
describe('what another check hides today', () => {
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
    expect(done!.error).toContain('can’t keep a library for more than one person yet');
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

// ---------------------------------------------------------------------------- what comes next

describe('not yet: a library for everyone', () => {
  beforeEach(reset);
  // This test fails for whatever works by now: take it off the list, and make it a test of its own.
  it.each(NOT_YET)('$what', async ({ attempt }) => {
    const call = async (method: string, url: string, body?: unknown, bearer = other.session) => {
      const res = await app.request(`/api/v1${url}`, {
        method,
        headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
        ...(body !== undefined
          ? { body: typeof body === 'string' ? body : JSON.stringify(body) }
          : {}),
      });
      const text = await res.text();
      if (!res.ok) throw new Error(text);
      return text ? JSON.parse(text) : undefined;
    };
    const mcp = async (name: string, args: Record<string, unknown>) => {
      const client = new Client({ name: 'test-agent', version: '1.0.0' });
      await client.connect(
        new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
          requestInit: { headers: { Authorization: `Bearer ${other.writeToken}` } },
          fetch: (async (url: string | URL, init?: RequestInit) =>
            app.request(String(url), init)) as typeof fetch,
        }),
      );
      const r: any = await client.callTool({ name, arguments: args });
      await client.close();
      if (r.isError) throw new Error(r.content[0].text);
      return r.content[0].text as string;
    };
    await expect(attempt({ call, mcp, owner, library })).rejects.toThrow(
      'can’t keep a library for more than one person yet',
    );
  });
});
