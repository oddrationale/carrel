/** Requests from other websites that the browser signs with the session cookie change nothing. */
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test';
import { createApp } from '../src/api/app.js';
import { loadConfig } from '../src/config.js';
import { connect, type Database } from '../src/db/index.js';
import type { AppCtx } from '../src/services/context.js';
import { signLink } from '../src/services/tokens.js';
import { ownDatabase } from './database.js';

const own = ownDatabase('sites');

const PUBLIC = 'https://books.example.com';
const DEV = 'http://localhost:5173';

let db: Database;
let ctx: AppCtx;
let app: ReturnType<typeof createApp>;
let root: string;
let token = '';

beforeAll(async () => {
  await own.create();
  root = mkdtempSync(path.join(tmpdir(), 'carrel-sites-test-'));
  const config = {
    ...loadConfig({ PUBLIC_URL: PUBLIC, CORS_ORIGINS: DEV }),
    databaseUrl: own.url,
    uploadDir: root,
    autoSource: false,
  };
  db = connect(config.databaseUrl, { max: 4 });
  ctx = { sql: db.sql, config };
  app = createApp(ctx);
  const res = await app.request('/api/v1/setup', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: PUBLIC },
    body: JSON.stringify({
      name: 'Owner',
      email: 'o@example.com',
      password: 'a-long-password',
      code: ctx.setupCode,
    }),
  });
  token = ((await res.json()) as any).token;
});

afterAll(async () => {
  await db?.close();
  await own.drop();
  if (root) rmSync(root, { recursive: true, force: true });
});

const cookie = () => ({ cookie: `carrel_session=${token}` });

/** Files in the upload folder. */
const kept = () => readdirSync(root).length;

/** What a page can send without asking first: a form, or a plain fetch. */
const upload = (headers: Record<string, string>, query = 'name=a.txt') =>
  app.request(`http://books.example.com/api/v1/uploads?${query}`, {
    method: 'POST',
    headers: { host: 'books.example.com', 'content-type': 'text/plain', ...headers },
    body: 'hello',
  });

describe('a request with the session cookie', () => {
  for (const [name, headers] of [
    ['a sister address', { origin: 'https://apps.example.com', 'sec-fetch-site': 'same-site' }],
    ['another site', { origin: 'https://other.test', 'sec-fetch-site': 'cross-site' }],
    ['another site, in an older browser', { origin: 'https://other.test' }],
    ['another port', { origin: 'https://books.example.com:8443' }],
    ['a page that hides where it is', { origin: 'null' }],
  ] as [string, Record<string, string>][])
    it(`changes nothing from ${name}`, async () => {
      const before = kept();
      const res = await upload({ ...cookie(), ...headers });
      expect(res.status).toBe(403);
      expect(((await res.json()) as any).error.code).toBe('other_site');
      expect(kept()).toBe(before);
    });

  for (const [name, headers] of [
    ['our own pages', { origin: PUBLIC, 'sec-fetch-site': 'same-origin' }],
    ['our own pages, in an older browser', { origin: PUBLIC }],
    // Such as the server's address on the home network, over http.
    ['another address of this server', { origin: 'http://nas.lan:3000', host: 'nas.lan:3000' }],
    [
      'another address, behind a proxy that changes Host',
      { origin: 'http://nas.lan', host: 'carrel:3000', 'x-forwarded-host': 'nas.lan' },
    ],
    ['CORS_ORIGINS', { origin: DEV, 'sec-fetch-site': 'cross-site' }],
    ['something that is no browser', {}],
  ] as [string, Record<string, string>][])
    it(`works from ${name}`, async () => {
      const before = kept();
      expect((await upload({ ...cookie(), ...headers })).status).toBeLessThan(300);
      expect(kept()).toBeGreaterThan(before);
    });

  it('can still read, as following a link to Carrel does', async () => {
    const res = await app.request('/api/v1/me', {
      headers: { ...cookie(), 'sec-fetch-site': 'cross-site' },
    });
    expect(res.status).toBe(200);
  });
});

it('only a site in CORS_ORIGINS gets permission to read the answers', async () => {
  const asked = async (origin: string) => {
    const res = await app.request('/api/v1/status', { headers: { origin } });
    return [
      res.headers.get('access-control-allow-origin'),
      res.headers.get('access-control-allow-credentials'),
    ];
  };
  expect((await asked('https://other.test'))[0]).toBeNull();
  expect(await asked(DEV)).toEqual([DEV, 'true']);
});

it('tokens and signed links work from anywhere', async () => {
  const other = { origin: 'https://other.test', 'sec-fetch-site': 'cross-site' };
  expect((await upload({ ...other, authorization: `Bearer ${token}` })).status).toBeLessThan(300);

  const made = await app.request('/api/v1/access-tokens', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Agent', scope: 'write' }),
  });
  const agent = (await made.json()) as any;
  expect((await upload({ ...other, authorization: `Bearer ${agent.token}` })).status).toBeLessThan(
    300,
  );
  const [row] = await ctx.sql<{ id: string }[]>`select id from access_tokens`;
  const { key } = signLink(ctx, row!.id, 'upload', '*');
  // The cookie comes along when the same browser is signed in.
  expect((await upload({ ...other, ...cookie() }, `name=a.txt&k=${key}`)).status).toBeLessThan(300);
});
