/**
 * For the tests of who may do what: a server with three people on it, and ways to ask it things as each of
 * them. The first one runs the server. Every person and book here is made up.
 */
import { API_LEVEL, API_LEVEL_HEADER } from '@carrel/shared';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import postgres from 'postgres';
import { expect, inject } from 'vite-plus/test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createApp } from '../src/api/app.js';
import { loadConfig } from '../src/config.js';
import { connect, type Database } from '../src/db/index.js';
import { EventHub, announced, publish, type LiveEvent } from '../src/lib/events.js';
import { toolNeeds } from '../src/mcp/env.js';
import { mayHear } from '../src/services/access.js';
import type { AppCtx } from '../src/services/context.js';
import { listAccessTokens } from '../src/services/tokens.js';
import { ROUTES, SAMPLED_TOOLS, type RouteSample } from './access-samples.js';
import { epub } from './make-epub.js';
import { emptyServer, fillLibrary, MARK, type FullLibrary } from './full-library.js';
import { addAccount, withAccess, type TestPerson } from './people.js';
import { routesOf, type Declared } from './routes-of.js';

export const ORIGIN = 'http://localhost';
let database: string;
let admin: postgres.Sql;
let db: Database;
let root: string;
const agents: Client[] = [];
export let ctx: AppCtx;
export let app: ReturnType<typeof createApp>;
export let routes: Declared[];

export let owner: TestPerson;
export let other: TestPerson;
export let third: TestPerson;
export let ids: { owner: string; other: string; third: string };
/** The owner's */
export let library: FullLibrary;
/** The others', after `resetWithThree` */
export let otherLibrary: FullLibrary;
export let thirdLibrary: FullLibrary;
/** The owner's first access token, by id */
export let ownerToken: string;

export async function agentOf(p: TestPerson) {
  const tokens = await listAccessTokens(p.ctx);
  return tokens.find((t) => t.scope === 'write')!;
}

/** Three accounts. The first one runs the server. */
async function addPeople() {
  ids = {
    owner: await addAccount(ctx, 'Ishmael'),
    other: await addAccount(ctx, 'Pip'),
    third: await addAccount(ctx, 'Daggoo'),
  };
}

async function signIn() {
  await emptyServer(ctx);
  const [n] = await ctx.sql<{ n: number }[]>`select count(*)::int as n from users`;
  if (n!.n < 3) {
    // (A test deleted some.)
    await ctx.sql`delete from users`;
    await addPeople();
  }
  await ctx.sql`update users set removed_at = null, deleting_at = null, helped_at = null`;
  [owner, other, third] = await Promise.all([
    withAccess(ctx, ids.owner),
    withAccess(ctx, ids.other),
    withAccess(ctx, ids.third),
  ]);
  ownerToken = (await agentOf(owner)).id;
}

async function fillFor(p: TestPerson, mark: string): Promise<FullLibrary> {
  return fillLibrary(p.ctx, { tokenId: (await agentOf(p)).id, tokenName: `${mark} agent` }, mark);
}

/** Start again: the owner's library as it was, and everyone signed in. */
export async function reset() {
  await signIn();
  library = await fillFor(owner, MARK);
}

/** The same, with a library for everyone. */
export async function resetWithThree() {
  await signIn();
  [library, otherLibrary, thirdLibrary] = await Promise.all([
    fillFor(owner, MARK),
    fillFor(other, 'Nantucket'),
    fillFor(third, 'Kokovoko'),
  ]);
}

/** `name` goes into the database's: each test file has its own. */
export async function startWorld(name: string) {
  database = `carrel_${name}_${process.pid}`;
  const dbUrl = inject('dbUrl');
  const templateDb = inject('templateDb');
  admin = postgres(dbUrl, { max: 1, onnotice: () => {} });
  await admin.unsafe(`drop database if exists ${database} with (force)`);
  await admin.unsafe(`create database ${database} template ${templateDb}`);
  const url = new URL(dbUrl);
  url.pathname = `/${database}`;
  root = mkdtempSync(path.join(tmpdir(), 'carrel-access-'));
  const config = {
    ...loadConfig({}),
    agentApiReads: true,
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
  db = connect(config.databaseUrl, { max: 6 });
  ctx = { sql: db.sql, config, hub: new EventHub(db.sql) };
  await ctx.hub!.start();
  app = createApp(ctx);
  routes = routesOf(app).filter((r) => r.path.startsWith('/api/v1/') && r.needs?.who !== 'anyone');
  await addPeople();
}

export async function stopWorld() {
  for (const c of agents) await c.close().catch(() => {});
  await db?.close();
  await admin?.unsafe(`drop database if exists ${database} with (force)`);
  await admin?.end();
  if (root) rmSync(root, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------- asking

export async function ask(
  r: Declared,
  s: RouteSample,
  how: { bearer?: string; url?: string } = {},
) {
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
export const answers = (status: number) => (status === 200 ? [200, 201] : [status]);

export function sampleOf(r: Declared, l = library, token = ownerToken, asking?: Name): RouteSample {
  const make = ROUTES[r.key];
  if (!make) throw new Error(`${r.key} has no sample in access-samples.ts.`);
  const sample = make(l, token);
  // On a server without Ask Carrel the answer depends only on who asks, even with another person's ids.
  if (asking && (sample.path.startsWith('/agent/') || r.key === 'PUT /agent')) {
    const status = asking === 'owner' ? 404 : 403;
    return { ...sample, owner: status, other: status };
  }
  return sample;
}

/**
 * Whose a row `t` of each table is. (An edition is its book's owner's, unless someone else added it.) Null = the server's.
 */
const byBook = 'select b.owner_id from books b where b.id = t.book_id';
const byEdition = `select coalesce(e.added_by, b.owner_id) from editions e join books b on b.id = e.book_id where e.id = t.edition_id`;
/** (A transcript or read-along is of whoever added its audiobook.) */
const byDerived = (i: string) => `case when ${i}.kind in ('transcript', 'read_along') then coalesce(
  (select e.added_by from editions e where e.id = ${i}.sources[1]),
  (select b.owner_id from books b where b.id = ${i}.book_id)) else ${i}.owner_id end`;
export const WHOSE: Record<string, string> = {
  users: 't.id',
  sessions: 't.user_id',
  sign_in_codes: 't.user_id',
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
  // (One of the shared library is whoever made it's.)
  shelves: 'coalesce(t.user_id, t.made_by)',
  shelf_books: 'select coalesce(s.user_id, s.made_by) from shelves s where s.id = t.shelf_id',
  progress: 't.user_id',
  marks: 't.user_id',
  decks: 't.owner_id',
  cards: 'select d.owner_id from decks d where d.id = t.deck_id',
  card_states: 't.user_id',
  card_reviews: 't.user_id',
  needs_look: 't.user_id',
  sources: 't.user_id',
  source_files: 'select s.user_id from sources s where s.id = t.source_id',
  jobs: 't.user_id',
  backups: 't.user_id',
  problem_reports: 't.user_id',
  token_activity: 't.user_id',
  settings: 'null',
  removed_objects: 'null',
  removed_folders: 'null',
  removed_files: 'null',
  oauth_clients: 'null',
  oauth_codes: 't.user_id',
  oauth_tokens: 'select a.user_id from access_tokens a where a.id = t.connection_id',
  audio_allowances: 'select a.user_id from access_tokens a where a.id = t.token_id',
};

/** One query for every table: each column of the answer is that table's rows, as JSON. */
const everythingSql = (isNot: '<>' | 'is distinct from') =>
  `select ${Object.entries(WHOSE)
    .map(([t, whose]) => {
      // (When someone last used something isn't theirs to keep.)
      const row = ['access_tokens', 'sessions'].includes(t) ? 'select t.id' : 'select t.*';
      return `(select coalesce(json_agg(r order by r::text), '[]')::text
        from (${row} from ${t} t where (${whose}) ${isNot} $1::uuid) r) as "${t}"`;
    })
    .join(', ')}`;

/** All there is that isn't this person's: everyone else's, and the server's (which is for whoever runs it). */
export async function everything(but = ids.other): Promise<Record<string, string>> {
  const sql = everythingSql(but === ids.owner ? '<>' : 'is distinct from');
  const [row] = await ctx.sql.unsafe<Record<string, string>[]>(sql, [but]);
  // (What the trial of #209 counts is nobody's, and grows by looking: api-reads.test.ts.)
  const settings = (JSON.parse(row!.settings!) as { key: string }[]).filter(
    (s) => !s.key.startsWith('agent-reads:'),
  );
  return { ...row!, settings: JSON.stringify(settings) };
}

/**
 * Fails when a text has anything in it of what others have: `before` is `everything(but)` this person's,
 * `marks` those of the others' libraries.
 */
export function expectNothingOf(
  before: Record<string, string>,
  text: string,
  what: string,
  { marks = [MARK], me = ids.other, sent = '' } = {},
) {
  for (const mark of marks) expect(text, what).not.toContain(mark);
  const known = new Set(JSON.stringify(before).match(UUIDS));
  for (const id of text.match(UUIDS) ?? [])
    if (id !== me && !sent.includes(id)) expect(known.has(id), `${what}: ${id}`).toBe(false);
  // Agents get the beginnings of ids (services/short-ids.ts).
  const begin = new Set([...known].map((id) => id.slice(0, 8)));
  for (const id of text.replace(UUIDS, '').match(SHORT_IDS) ?? [])
    if (!me.startsWith(id) && !sent.includes(id))
      expect(begin.has(id.slice(0, 8)), `${what}: ${id}`).toBe(false);
}
const SHORT_IDS = /(?<![0-9a-f-])[0-9a-f]{8}(?:-[0-9a-f]{4}){0,3}(?![0-9a-f-])/g;
/** An id as agents get it. */
export const short = (id: string) => id.slice(0, 8);
export const UUIDS = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Nothing is being asked of the database, or was a moment ago, and no file is being read or written. */
async function quiet(): Promise<boolean> {
  if (process.getActiveResourcesInfo().some((r) => r.startsWith('FSReq'))) return false;
  const [busy] = await ctx.sql`select 1 from pg_stat_activity
    where datname = current_database() and pid <> pg_backend_pid() and backend_type = 'client backend'
      and (state <> 'idle'
        or (state_change > clock_timestamp() - interval '20 milliseconds' and query not like '%pg_stat_activity%'))`;
  return !busy;
}

/**
 * Some of what a request starts goes on after its answer: telling people, writing book.json. Wait until it
 * has been quiet for a moment (or for a second, should something never let go), then until every announcement on
 * its way is sent, and then until all of those have arrived. They go by way of the database, in the order they
 * were sent.
 */
export const settle = async () => {
  const start = Date.now();
  let since = start;
  while (Date.now() - since < 25 && Date.now() - start < 1000) {
    await sleep(5);
    if (!(await quiet())) since = Date.now();
  }
  await announced();
  const tag = `settle-${randomUUID()}`;
  let arrived!: () => void;
  const done = new Promise<void>((r) => (arrived = r));
  const stop = ctx.hub!.subscribe((to) => 'people' in to && to.people[0] === tag, arrived);
  try {
    await publish(ctx.sql, { type: 'library', data: {} } as never, { people: [tag] });
    await done;
  } finally {
    stop();
  }
};

// ---------------------------------------------------------------------------- short ways to ask

/** Requests as someone; throws the answer when it isn't a success. */
export const requestsOf =
  (p: () => TestPerson) =>
  async (method: string, url: string, body?: unknown): Promise<any> => {
    const file = Buffer.isBuffer(body);
    const res = await app.request(`/api/v1${url}`, {
      method,
      headers: {
        authorization: `Bearer ${p().session}`,
        [API_LEVEL_HEADER]: String(API_LEVEL),
        ...(file ? {} : { 'content-type': 'application/json' }),
      },
      ...(body !== undefined ? { body: file ? new Uint8Array(body) : JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`${res.status} ${text}`);
    return text ? JSON.parse(text) : undefined;
  };
export const asOwner = requestsOf(() => owner);
export const asOther = requestsOf(() => other);
export const asThird = requestsOf(() => third);

/** Someone's agent, with this token. `capabilities`: what its app can do, in the newest protocol. */
export async function connectAs(
  token: string,
  capabilities?: object,
  more = '',
  server = app,
): Promise<Client> {
  const client = new Client(
    { name: 'test-agent', version: '1.0.0' },
    capabilities && { capabilities, versionNegotiation: { mode: { pin: '2026-07-28' } } },
  );
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp${more}`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
      fetch: (async (url: string | URL, init?: RequestInit) =>
        server.request(String(url), init)) as typeof fetch,
    }),
  );
  agents.push(client);
  return client;
}

/** (A tool that isn't offered to someone fails like one that doesn't exist.) */
export async function use(client: Client, name: string, args: Record<string, unknown>) {
  try {
    const r: any = await client.callTool({ name, arguments: args });
    return { text: String(r.content?.[0]?.text), isError: !!r.isError };
  } catch (e) {
    return { text: String(e), isError: true };
  }
}

/** The code for the user's yes, out of a tool's first answer. */
export const codeIn = (text: string) =>
  text.startsWith('Nothing was changed') ? /and code: ([0-9a-f]{12})$/m.exec(text)?.[1] : undefined;

/** The same as `use`, by an agent whose user says yes when it asks. */
export async function useAgreed(client: Client, name: string, args: Record<string, unknown>) {
  const first = await use(client, name, args);
  const code = first.isError && codeIn(first.text);
  return code ? use(client, name, { ...args, code }) : first;
}

/** Every agent tool. (They say what they need when an agent of the owner's connects.) */
export async function tools() {
  const client = await connectAs(owner.writeToken);
  const names = (await client.listTools()).tools.map((t) => t.name);
  expect(names.sort()).toEqual(SAMPLED_TOOLS.toSorted());
  return names.map((name) => ({ name, needs: toolNeeds.get(name)! }));
}

/** What someone's agent is told; throws it when it's an error. */
export async function agentSays(p: TestPerson, name: string, args: Record<string, unknown>) {
  const { text, isError } = await use(await connectAs(p.writeToken), name, args);
  if (isError) throw new Error(text);
  return text;
}

/** The same when the user says yes. */
export async function agentAgrees(p: TestPerson, name: string, args: Record<string, unknown>) {
  const { text, isError } = await useAgreed(await connectAs(p.writeToken), name, args);
  if (isError) throw new Error(text);
  return text;
}

/** An EPUB they send. */
export const sendEpub = async (as: typeof asOther, title: string) =>
  (
    await as(
      'POST',
      `/uploads?name=${encodeURIComponent(`${title}.epub`)}`,
      epub(title, 'Pip', ['Mine.']),
    )
  ).id as string;

/** Delete all that isn't this person's, accounts too. (What runs for nobody in particular is the server owner's.) */
export async function deleteOthers(p: TestPerson): Promise<void> {
  const { sql } = ctx;
  const own = (column: string) =>
    p === owner
      ? sql`(${sql(column)} = ${p.id}::uuid or ${sql(column)} is null)`
      : sql`(${sql(column)} is not distinct from ${p.id}::uuid)`;
  await sql`delete from books where not ${own('owner_id')}`;
  await sql`delete from editions where added_by <> ${p.id}::uuid`;
  await sql`delete from authors a where not exists (select 1 from book_authors ba where ba.author_id = a.id)`;
  for (const t of ['sources', 'needs_look', 'token_activity', 'jobs', 'backups', 'sign_in_codes'])
    await sql`delete from ${sql(t)} where not ${own('user_id')}`;
  // (With what hangs on an account: sessions, tokens, places, shelves, settings.)
  await sql`delete from users where id <> ${p.id}::uuid`;
}

// ---------------------------------------------------------------------------- three libraries

export const NAMES = ['owner', 'other', 'third'] as const;
export type Name = (typeof NAMES)[number];

/** One of them, with their library, and the other two's. */
export function world(name: Name) {
  const all: Record<Name, { p: TestPerson; l: FullLibrary }> = {
    owner: { p: owner, l: library },
    other: { p: other, l: otherLibrary },
    third: { p: third, l: thirdLibrary },
  };
  const others = NAMES.filter((n) => n !== name).map((n) => all[n]);
  return { ...all[name], others, marks: others.map((o) => o.l.mark) };
}

export const tokenOf = async (p: TestPerson) => (await agentOf(p)).id;

/** Every row there is, whoever's. */
export const everyRow = () => everything('00000000-0000-0000-0000-000000000000');

/** The server's folders, storage and backups, which are for whoever runs it, whoever's books are in them. */
export const forTheServer = (needs: { who: string } | undefined) => needs?.who === 'owner';

/**
 * What each of them hears while `during` runs. In between, when a test starts again, it leaves out what is
 * about someone's new library, and not what is still said about `name`'s last one.
 */
export async function hearing(
  name: Name,
  test: (during: <T>(work: () => Promise<T>) => Promise<T>) => Promise<void>,
) {
  const heard: Record<Name, LiveEvent[]> = { owner: [], other: [], third: [] };
  let on = false;
  const known = new Set<string>();
  let flushed: (() => void) | undefined;
  const stops = NAMES.map((n) =>
    ctx.hub!.subscribe(mayHear(world(n).p.ctx), (e) => {
      if (on || (JSON.stringify(e).match(UUIDS) ?? []).some((id) => known.has(id)))
        heard[n].push(e);
    }),
  );
  // Live updates arrive in the order they were sent, so once those on their way are sent, there are no more to wait
  // for after this one.
  stops.push(
    ctx.hub!.subscribe(
      (to) => 'people' in to && to.people[0] === 'nobody',
      () => flushed?.(),
    ),
  );
  const flush = async () => {
    await announced();
    const done = new Promise<void>((resolve) => (flushed = resolve));
    await publish(ctx.sql, { type: 'library', data: {} } as never, { people: ['nobody'] });
    await done;
  };
  await test(async (work) => {
    await flush();
    for (const id of Object.values(world(name).l)) known.add(id);
    on = true;
    const result = await work();
    await flush();
    on = false;
    return result;
  });
  for (const stop of stops) stop();
  return heard;
}
