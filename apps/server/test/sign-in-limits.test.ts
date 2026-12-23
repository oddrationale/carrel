/** Whose address counts behind reverse proxies, and the limits on failed sign-ins. */
import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import postgres from 'postgres';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from 'vite-plus/test';
import { createApp } from '../src/api/app.js';
import { loadConfig } from '../src/config.js';
import { connect, runMigrations, type Database } from '../src/db/index.js';
import { addressFrom, addressKey } from '../src/lib/client-address.js';
import type { AppCtx } from '../src/services/context.js';

const DB = 'carrel_sign_in_limits_test';
const EMAIL = 'o@example.com';
const PASSWORD = 'a-long-password';

let admin: postgres.Sql;
let db: Database;
let ctx: AppCtx;
const servers: { close(): unknown }[] = [];

beforeAll(async () => {
  const dbUrl = inject('dbUrl');
  admin = postgres(dbUrl, { max: 1, onnotice: () => {} });
  await admin.unsafe(`drop database if exists ${DB} with (force)`);
  await admin.unsafe(`create database ${DB}`);
  const url = new URL(dbUrl);
  url.pathname = `/${DB}`;
  const config = { ...loadConfig({}), databaseUrl: url.toString(), autoSource: false };
  await runMigrations(config.databaseUrl, config.migrationsDir);
  db = connect(config.databaseUrl, { max: 4 });
  ctx = { sql: db.sql, config };
  const res = await createApp(ctx).request('/api/v1/setup', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Owner', email: EMAIL, password: PASSWORD, code: ctx.setupCode }),
  });
  expect(res.status).toBe(200);
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const s of servers.splice(0)) s.close();
});

afterAll(async () => {
  await db?.close();
  await admin?.unsafe(`drop database if exists ${DB} with (force)`);
  await admin?.end();
});

/** A fresh server (its limits start at zero) that expects this many proxies. */
async function server(trustedProxies: number): Promise<number> {
  const app = createApp({ ...ctx, config: { ...ctx.config, trustedProxies } });
  return new Promise((resolve) => {
    const s = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, (i) => resolve(i.port));
    servers.push(s);
  });
}

/** A reverse proxy that adds the caller's address to X-Forwarded-For, as nginx and Caddy can. */
async function proxy(to: number): Promise<number> {
  const s: Server = createServer((req, res) => {
    const before = req.headers['x-forwarded-for'];
    const xff = [before, req.socket.remoteAddress].filter(Boolean).join(', ');
    req.pipe(
      request(
        {
          port: to,
          host: '127.0.0.1',
          method: req.method,
          path: req.url,
          headers: { ...req.headers, 'x-forwarded-for': xff },
        },
        (up) => {
          res.writeHead(up.statusCode!, up.headers);
          up.pipe(res);
        },
      ),
    );
  });
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  return (s.address() as AddressInfo).port;
}

interface Try {
  /** The caller's own address: any 127.x.y.z is this machine (on Linux) */
  from?: string;
  headers?: Record<string, string>;
  email?: string;
  password?: string;
}

function signIn(port: number, t: Try = {}) {
  return new Promise<{ status: number; code?: string; cookies: string[] }>((resolve, reject) => {
    const req = request(
      {
        port,
        host: '127.0.0.1',
        localAddress: t.from ?? '127.0.0.1',
        method: 'POST',
        path: '/api/v1/auth/login',
        headers: { 'content-type': 'application/json', ...t.headers },
      },
      (res) => {
        let body = '';
        res.on('data', (d) => (body += String(d)));
        res.on('end', () =>
          resolve({
            status: res.statusCode!,
            code: JSON.parse(body).error?.code,
            cookies: res.headers['set-cookie'] ?? [],
          }),
        );
      },
    );
    req.on('error', reject);
    req.end(JSON.stringify({ email: t.email ?? EMAIL, password: t.password ?? 'wrong' }));
  });
}

/** Statuses of tries one after the other. Each has its own email, so only the address counts. */
async function tries(port: number, n: number, t: (i: number) => Try) {
  const out: number[] = [];
  for (let i = 0; i < n; i++)
    out.push((await signIn(port, { email: `${i}@example.com`, ...t(i) })).status);
  return out;
}

const FIVE = [401, 401, 401, 401, 401];

describe('the caller’s address', () => {
  // [proxies in front, proxies the server expects]
  for (const [n, name] of [
    [0, 'no proxy'],
    [1, 'one proxy'],
    [2, 'two proxies'],
  ] as const) {
    it(`is the connection’s own with ${name}, whatever the caller’s headers say`, async () => {
      const app = await server(n);
      let port = app;
      for (let i = 0; i < n; i++) port = await proxy(port);

      // A new address in the headers each time doesn't give more tries.
      const forged = await tries(port, 7, (i) => ({
        from: '127.0.0.5',
        headers: { 'x-forwarded-for': `203.0.113.${i}`, 'x-real-ip': `203.0.113.${i}` },
      }));
      expect(forged).toEqual([...FIVE, 429, 429]);

      // Naming someone else's address doesn't use up their tries.
      await tries(port, 7, () => ({
        from: '127.0.0.6',
        headers: { 'x-forwarded-for': '127.0.0.7', 'x-real-ip': '127.0.0.7' },
      }));
      const [victim] = await tries(port, 1, () => ({ from: '127.0.0.7' }));
      expect(victim).toBe(401);
      // And that address does have its own limit.
      expect((await tries(port, 5, () => ({ from: '127.0.0.7' }))).at(-1)).toBe(429);
    });
  }

  it('ignores the header on a connection from the internet', async () => {
    const app = createApp({ ...ctx, config: { ...ctx.config, trustedProxies: 1 } });
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      const res = await app.request(
        '/api/v1/auth/login',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-forwarded-for': `203.0.113.${i}` },
          body: JSON.stringify({ email: `${i}@example.com`, password: 'wrong' }),
        },
        { incoming: { socket: { remoteAddress: '198.51.100.9' } } },
      );
      statuses.push(res.status);
    }
    expect(statuses).toEqual([...FIVE, 429]);
  });

  it('is read the same in every way proxies write it', () => {
    expect(addressFrom('10.0.0.2', '1.1.1.1, 2.2.2.2, 3.3.3.3', 1)).toBe('3.3.3.3');
    expect(addressFrom('10.0.0.2', '1.1.1.1, 2.2.2.2, 3.3.3.3', 2)).toBe('2.2.2.2');
    expect(addressFrom('10.0.0.2', '1.1.1.1, 2.2.2.2, 3.3.3.3', 0)).toBe('10.0.0.2');
    expect(addressFrom('10.0.0.2', '3.3.3.3', 2)).toBe('3.3.3.3');
    expect(addressFrom('::ffff:172.18.0.3', '3.3.3.3:4711', 1)).toBe('3.3.3.3');
    expect(addressFrom('fd00::2', '[2001:db8::1]:4711', 1)).toBe('2001:db8::1');
    expect(addressFrom('2001:db8::2', '3.3.3.3', 1)).toBe('2001:db8::2');
    expect(addressFrom('10.0.0.2', 'something else', 1)).toBe('10.0.0.2');
    expect(addressFrom('10.0.0.2', undefined, 1)).toBe('10.0.0.2');
    expect(addressFrom(undefined, '3.3.3.3', 1)).toBe('unknown');
  });

  it('counts an IPv6 network as one', () => {
    expect(addressKey('2001:db8:1:2:3:4:5:6')).toBe('2001:db8:1:2::/64');
    expect(addressKey('2001:db8:1:2::9')).toBe('2001:db8:1:2::/64');
    expect(addressKey('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(addressKey('3.3.3.3')).toBe('3.3.3.3');
  });
});

describe('failed sign-ins of one account', () => {
  /** A stranger with many addresses. */
  const guess = (port: number, n: number, email = EMAIL) =>
    tries(port, n, (i) => ({ from: `127.0.1.${i + 1}`, email }));

  it('are limited, also when each comes from another address', async () => {
    const port = await server(0);
    expect(await guess(port, 12)).toEqual([...FIVE, ...FIVE, 429, 429]);
    // The right password doesn't get through either, so an answer says nothing about it.
    const right = await signIn(port, { from: '127.0.2.1', password: PASSWORD });
    expect(right).toMatchObject({ status: 429, code: 'too_many_failures' });
    // An email without an account answers the same.
    expect(await guess(port, 12, 'nobody@example.com')).toEqual([...FIVE, ...FIVE, 429, 429]);
  });

  it('are limited when they all come at once', async () => {
    const port = await server(0);
    const all = await Promise.all(
      Array.from({ length: 20 }, (_, i) => signIn(port, { from: `127.0.1.${i + 1}` })),
    );
    expect(all.filter((r) => r.status === 401)).toHaveLength(10);
  });

  it('don’t keep out a browser the account has signed in with', async () => {
    const port = await server(0);
    const first = await signIn(port, { from: '127.0.3.1', password: PASSWORD });
    expect(first.status).toBe(200);
    const set = first.cookies.find((c) => c.startsWith('carrel_browser='))!;
    expect(set).toContain('Path=/api/v1/auth/login');
    expect(set).toContain('HttpOnly');
    const cookie = set.split(';')[0]!;
    await guess(port, 12);

    const known = (over: Try = {}) =>
      signIn(port, { from: '127.0.3.1', headers: { cookie }, password: PASSWORD, ...over });
    expect((await known()).status).toBe(200);
    // It has a limit of its own, and says nothing about other accounts.
    const wrong = await tries(port, 11, (i) => ({
      from: `127.0.4.${i + 1}`,
      headers: { cookie },
      email: EMAIL,
    }));
    expect(wrong.at(-1)).toBe(429);
    const made = `carrel_browser=${cookie.split('=')[1]!.split('.')[0]}x.${cookie.split('.')[1]}`;
    expect((await known({ from: '127.0.3.2', headers: { cookie: made } })).status).toBe(429);
  });

  it('don’t count the ones that worked', async () => {
    const port = await server(0);
    for (let i = 0; i < 12; i++)
      expect((await signIn(port, { from: `127.0.5.${i + 1}`, password: PASSWORD })).status).toBe(
        200,
      );
  });

  it('are logged with the address, without the email or the password', async () => {
    const lines: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((l) => void lines.push(String(l)));
    const port = await proxy(await server(1));
    await signIn(port, { from: '127.0.0.9', password: 'not-the-password' });
    const line = lines.find((l) => l.includes('failed sign-in'));
    expect(line).toContain('127.0.0.9');
    expect(lines.join('\n')).not.toMatch(/example\.com|not-the-password/);
  });
});
