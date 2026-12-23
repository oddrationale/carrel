/** A new server is set up by whoever can read its log, once. */
import { spawn } from 'node:child_process';
import path from 'node:path';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, expect, inject, it } from 'vite-plus/test';
import { createApp } from '../src/api/app.js';
import { loadConfig } from '../src/config.js';
import { connect, runMigrations, type Database } from '../src/db/index.js';
import { newCode } from '../src/lib/one-time-code.js';
import type { AppCtx } from '../src/services/context.js';

const DB = 'carrel_setup_code_test';
let admin: postgres.Sql;
let db: Database;
let ctx: AppCtx;
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  const dbUrl = inject('dbUrl');
  admin = postgres(dbUrl, { max: 1, onnotice: () => {} });
  await admin.unsafe(`drop database if exists ${DB} with (force)`);
  await admin.unsafe(`create database ${DB}`);
  const url = new URL(dbUrl);
  url.pathname = `/${DB}`;
  const config = { ...loadConfig({}), databaseUrl: url.toString(), autoSource: false };
  await runMigrations(config.databaseUrl, config.migrationsDir);
  db = connect(config.databaseUrl, { max: 8 });
  ctx = { sql: db.sql, config };
});
beforeEach(async () => {
  await ctx.sql`delete from users`;
  ctx = { sql: db.sql, config: ctx.config };
  app = createApp(ctx);
});
afterAll(async () => {
  await db?.close();
  await admin?.unsafe(`drop database if exists ${DB} with (force)`);
  await admin?.end();
});

async function setUp(code: string | undefined, from = '203.0.113.1', extra: object = {}) {
  const res = await app.request(
    '/api/v1/setup',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(extra as { headers?: object }).headers },
      body: JSON.stringify({
        name: 'Owner',
        email: 'o@example.com',
        password: 'a-long-password',
        code,
      }),
    },
    { incoming: { socket: { remoteAddress: from } } },
  );
  const json = (await res.json()) as any;
  return { status: res.status, code: json.error?.code, token: json.token as string | undefined };
}
const accounts = async () => (await ctx.sql`select role from users`).map((u) => u.role);

it('needs the code, and tells which part is missing without giving it away', async () => {
  for (const wrong of [undefined, '', newCode(), 'x']) {
    const res = await setUp(wrong);
    expect(res).toMatchObject({ status: 400, code: 'bad_setup_code' });
  }
  expect(await accounts()).toEqual([]);
  const { setupNeeded, ...rest } = (await (await app.request('/api/v1/status')).json()) as any;
  expect(setupNeeded).toBe(true);
  expect(JSON.stringify(rest)).not.toContain(ctx.setupCode);
  const typed = ctx.setupCode!.toLowerCase().replaceAll('-', ' ');
  const res = await setUp(typed);
  expect(res.status).toBe(200);
  const me = await app.request('/api/v1/me', { headers: { authorization: `Bearer ${res.token}` } });
  expect(me.status).toBe(200);
});

it('works once: not again, not for a second account, and not after everyone is gone', async () => {
  const code = ctx.setupCode!;
  expect((await setUp(code)).status).toBe(200);
  expect(await setUp(code)).toMatchObject({ status: 409, code: 'already_set_up' });
  expect(await setUp(ctx.setupCode)).toMatchObject({ status: 409, code: 'already_set_up' });
  expect(await accounts()).toEqual(['owner']);
  await ctx.sql`delete from users`;
  expect(await setUp(code)).toMatchObject({ status: 400, code: 'bad_setup_code' });
});

it('makes one owner when many use it at the same time', async () => {
  const code = ctx.setupCode!;
  const all = await Promise.all(Array.from({ length: 8 }, (_, i) => setUp(code, `203.0.113.${i}`)));
  expect(all.filter((r) => r.status === 200)).toHaveLength(1);
  for (const r of all.filter((r) => r.status !== 200)) expect(r.code).toBe('already_set_up');
  expect(await accounts()).toEqual(['owner']);
});

it('can’t be guessed, and guessing doesn’t keep the owner out', async () => {
  const guesses = await Promise.all(
    Array.from({ length: 12 }, () => setUp(newCode(), '198.51.100.7')),
  );
  expect(guesses.filter((r) => r.status === 400)).toHaveLength(10);
  expect(guesses.filter((r) => r.status === 429)).toHaveLength(2);
  expect((await setUp(ctx.setupCode, '198.51.100.7')).status).toBe(429);
  expect((await setUp(ctx.setupCode)).status).toBe(200);
});

it('is another one on each server and at each start', async () => {
  const codes = Array.from({ length: 20 }, () => {
    const c: AppCtx = { sql: ctx.sql, config: ctx.config };
    createApp(c);
    return c.setupCode;
  });
  expect(new Set(codes).size).toBe(20);
});

it('isn’t asked of another site’s page', async () => {
  const headers = { origin: 'https://other.test', 'sec-fetch-site': 'cross-site' };
  expect((await setUp(ctx.setupCode, undefined, { headers })).code).toBe('other_site');
  expect(await accounts()).toEqual([]);
});

/** What the server prints when it starts, and until `then` is in it. */
async function started(): Promise<string> {
  const server = spawn(
    process.execPath,
    ['--import', 'vite-plus/register', 'src/index.ts', 'server'],
    {
      cwd: path.join(import.meta.dirname, '..'),
      env: {
        ...process.env,
        DATABASE_URL: ctx.config.databaseUrl,
        PUBLIC_URL: 'https://books.example.com',
        PORT: '0',
        LOG_LEVEL: 'info',
        SESSION_SECRET: 'only-for-this-test-only-for-this-test',
      },
    },
  );
  let out = '';
  try {
    await new Promise<void>((resolve, reject) => {
      const more = (d: Buffer) => {
        out += String(d);
        if (/listening/i.test(out)) resolve();
      };
      server.stdout.on('data', more);
      server.stderr.on('data', more);
      server.on('exit', () => reject(new Error(`The server stopped: ${out}`)));
    });
  } finally {
    server.removeAllListeners('exit');
    server.kill();
  }
  return out;
}

it('is in the log of a new server, and not once it has an account', async () => {
  const fresh = await started();
  expect(fresh).toContain('https://books.example.com/setup');
  expect(fresh).toMatch(/^ {2}[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/m);
  expect((await setUp(ctx.setupCode)).status).toBe(200);
  expect(await started()).not.toMatch(/setup code|[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}/);
});
