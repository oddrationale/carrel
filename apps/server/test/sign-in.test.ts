/**
 * Being signed in: how long it lasts, the list of devices, changing the password, one-time codes, links to one
 * file, and what is cut off when a sign-in ends. (Limits on tries: sign-in-limits.test.ts. A new server's setup
 * code: setup-code.test.ts.)
 */
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { serve } from '@hono/node-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { createApp } from '../src/api/app.js';
import { hashPassword, hashToken, newToken } from '../src/lib/auth.js';
import { newCode, readCode } from '../src/lib/one-time-code.js';
import { RecentAddresses } from '../src/lib/recent-addresses.js';
import {
  codeLink,
  createSession,
  makeRecoveryCode,
  pruneSignIn,
  redeemCode,
} from '../src/services/sign-in.js';
import { createAccessToken, signSessionLink } from '../src/services/tokens.js';
import { uploadDirOf } from '../src/services/uploads.js';
import {
  connectAs,
  ctx,
  library,
  other,
  otherLibrary,
  owner,
  resetWithThree,
  startWorld,
  stopWorld,
} from './access-world.js';
import { system } from './people.js';

const PASSWORD = 'the-old-password';
const NEW = 'the-new-password';
const ORIGIN = 'https://books.example.com';
const hashCache = new Map<string, Promise<string>>();
const hashed = (p: string) => {
  let h = hashCache.get(p);
  if (!h) {
    h = hashPassword(p);
    hashCache.set(p, h);
  }
  return h;
};
let app: ReturnType<typeof createApp>;

beforeAll(() => startWorld('sign_in'));
afterAll(stopWorld);
beforeEach(async () => {
  vi.restoreAllMocks();
  await resetWithThree();
  await setPasswordOf(owner.id, PASSWORD);
  app = fresh();
});

/** The same server, started again: limits at zero. */
function fresh(config: Partial<typeof ctx.config> = {}) {
  return createApp({ ...ctx, config: { ...ctx.config, publicUrl: ORIGIN, ...config } });
}
const setPasswordOf = async (id: string, password: string) =>
  ctx.sql`update users set password_hash = ${await hashed(password)} where id = ${id}`;

interface Ask {
  bearer?: string;
  cookie?: string;
  body?: unknown;
  headers?: Record<string, string>;
  /** The caller's address */
  from?: string;
  on?: ReturnType<typeof createApp>;
}
async function call(method: string, url: string, a: Ask = {}) {
  const res = await (a.on ?? app).request(
    url.startsWith('/') ? url : `/api/v1/${url}`,
    {
      method,
      headers: {
        ...(a.bearer ? { authorization: `Bearer ${a.bearer}` } : {}),
        ...(a.cookie ? { cookie: a.cookie } : {}),
        ...(a.body === undefined ? {} : { 'content-type': 'application/json' }),
        ...a.headers,
      },
      ...(a.body === undefined ? {} : { body: JSON.stringify(a.body) }),
    },
    { incoming: { socket: { remoteAddress: a.from ?? '203.0.113.1' } } },
  );
  const text = await res.text();
  const json = text.startsWith('{') ? JSON.parse(text) : undefined;
  return {
    status: res.status,
    code: json?.error?.code as string | undefined,
    text,
    json,
    cookies: res.headers.getSetCookie(),
  };
}
const status = async (method: string, url: string, a: Ask = {}) =>
  (await call(method, url, a)).status;

const login = (password: string, a: Ask & { name?: string } = {}) =>
  call('POST', 'auth/login', {
    ...a,
    body: { email: owner.email, password, kind: 'device', deviceName: a.name ?? 'A phone' },
  });
const devices = async (bearer = owner.session) =>
  (await call('GET', 'auth/devices', { bearer })).json.items as any[];
/** Another device of the owner's, or someone else's. */
const device = async (name = 'Tablet', id = owner.id) =>
  (await createSession(ctx.sql, id, { kind: 'device', name }))!;
const lastUsed = (token: string, ago: string) =>
  ctx.sql`update sessions set last_seen_at = now() - ${ago}::interval where token_hash = ${hashToken(token)}`;
const codeFor = (id = owner.id) => makeRecoveryCode(system(ctx), id);
const code = (body: object, a: Ask = {}) => call('POST', 'auth/code', { ...a, body });

// ---------------------------------------------------------------------------- how long it lasts

describe('a session', () => {
  it('ends 90 days after its last use, everywhere', async () => {
    const token = await device();
    await lastUsed(token, '90 days 1 minute');
    for (const [method, url] of [
      ['GET', 'me'],
      ['GET', 'books'],
      ['GET', `files/${library.ebookFile}`],
      ['GET', 'events'],
    ] as const) {
      expect(await status(method, url, { bearer: token }), url).toBe(401);
      expect(await status(method, url, { cookie: `carrel_session=${token}` }), url).toBe(401);
    }
    expect(await status('GET', `files/${library.ebookFile}?t=${token}`)).toBe(401);
    expect((await devices()).map((d) => d.name)).not.toContain('Tablet');
  });

  it('is renewed by using it', async () => {
    const token = await device();
    await lastUsed(token, '89 days 23 hours');
    expect(await status('GET', 'books', { bearer: token })).toBe(200);
    await vi.waitFor(async () => {
      const [s] =
        await ctx.sql`select last_seen_at > now() - interval '1 minute' as just from sessions
        where token_hash = ${hashToken(token)}`;
      expect(s!.just).toBe(true);
    });
  });

  it('from before this update goes on, on the web, in the app and for agents', async () => {
    // (As the version before made them, last used a while ago.)
    const token = newToken();
    await ctx.sql`insert into sessions (user_id, token_hash, kind, device_name, created_at, last_seen_at)
      values (${owner.id}, ${hashToken(token)}, 'web', null, now() - interval '300 days', now() - interval '60 days')`;
    expect(await status('GET', 'me', { cookie: `carrel_session=${token}` })).toBe(200);
    expect(await status('GET', 'me', { bearer: token })).toBe(200);
    expect(await status('GET', 'books', { bearer: owner.readToken })).toBe(200);
    // Which the installed app still has in addresses.
    for (const url of ['files/' + library.ebookFile, `books/${library.book}/cover`])
      expect(await status('GET', `${url}?t=${token}`), url).toBe(200);
  });

  it('is cleared away once it has expired, and nothing else is', async () => {
    const [old, kept] = [await device('Old'), await device('Kept')];
    await lastUsed(old, '91 days');
    await lastUsed(kept, '89 days');
    await codeFor(other.id);
    await ctx.sql`update sign_in_codes set expires_at = now() - interval '1 second' where user_id = ${other.id}`;
    const count = async () =>
      (
        await ctx.sql`select (select count(*)::int from sessions) as s, (select count(*)::int from sign_in_codes) as c`
      )[0]!;
    const before = await count();
    await pruneSignIn(system(ctx));
    expect(await count()).toEqual({ s: before.s - 1, c: before.c - 1 });
    expect((await devices()).map((d) => d.name)).toContain('Kept');
  });

  it('keeps its cookie as long as it’s used, and only its own', async () => {
    const cookie = `carrel_session=${owner.session}`;
    const [set] = (await call('GET', 'me', { cookie })).cookies;
    expect(set).toContain(cookie);
    expect(set).toMatch(/Max-Age=34560000/);
    expect(set).toMatch(/HttpOnly/);
    expect(set).toMatch(/SameSite=Lax/);
    // The app has no cookie, and doesn't get one; nor does a browser with another sign-in.
    expect((await call('GET', 'me', { bearer: owner.session })).cookies).toEqual([]);
    const mixed = { bearer: owner.session, cookie: 'carrel_session=x' };
    expect((await call('GET', 'me', mixed)).cookies).toEqual([]);
    const secure = fresh({ cookieSecure: true });
    expect((await call('GET', 'me', { cookie, on: secure })).cookies[0]).toMatch(/Secure/);
  });
});

// ---------------------------------------------------------------------------- devices

describe('the list of devices', () => {
  it('has this one first, then the last used, with names and without tokens', async () => {
    const [a, b] = [await device('Old tablet'), await device('Phone')];
    await lastUsed(a, '3 days');
    await lastUsed(b, '2 days');
    const { text, json } = await call('GET', 'auth/devices', { bearer: a });
    expect(json.items.map((d: any) => d.name)).toEqual([
      'Old tablet',
      'Zanzibar phone',
      'A phone',
      'Phone',
    ]);
    expect(json.items.map((d: any) => d.current)).toEqual([true, false, false, false]);
    expect(Object.keys(json.items[0]).sort()).toEqual(
      ['current', 'id', 'kind', 'lastUsedAt', 'name', 'signedInAt'].sort(),
    );
    for (const secret of [a, b, hashToken(a), hashToken(b)]) expect(text).not.toContain(secret);
  });

  it('signs one out, at once, and only one’s own', async () => {
    const token = await device();
    const { id } = (await devices()).find((d) => d.name === 'Tablet');
    // (Not by someone else, nor by an agent.)
    expect(await status('DELETE', `auth/devices/${id}`, { bearer: other.session })).toBe(404);
    expect(await status('DELETE', `auth/devices/${id}`, { bearer: owner.writeToken })).toBe(403);
    expect(await status('GET', 'auth/devices', { bearer: owner.readToken })).toBe(403);
    expect(await status('GET', 'me', { bearer: token })).toBe(200);

    expect(await status('DELETE', `auth/devices/${id}`, { bearer: owner.session })).toBe(200);
    expect(await status('GET', 'me', { bearer: token })).toBe(401);
    expect(await status('DELETE', `auth/devices/${id}`, { bearer: owner.session })).toBe(404);
    expect(await status('GET', 'me', { bearer: owner.session })).toBe(200);
  });

  it('signs all others out, but not other people, and not agents', async () => {
    const tokens = [await device('One'), await device('Two')];
    const theirs = await device('Theirs', other.id);
    expect(await status('POST', 'auth/sign-out-others', { bearer: tokens[0]! })).toBe(200);
    expect((await devices(tokens[0])).map((d) => d.name)).toEqual(['One']);
    expect(await status('GET', 'me', { bearer: tokens[1]! })).toBe(401);
    expect(await status('GET', 'me', { bearer: owner.session })).toBe(401);
    expect(await status('GET', 'me', { bearer: theirs })).toBe(200);
    expect(await status('GET', 'books', { bearer: owner.readToken })).toBe(200);
  });
});

// ---------------------------------------------------------------------------- the password

describe('changing the password', () => {
  const change = (currentPassword: string, newPassword: string, a: Ask = {}) =>
    call('POST', 'auth/password', {
      bearer: owner.session,
      ...a,
      body: { currentPassword, newPassword },
    });

  it('signs out the other devices and ends unused codes; agents and other people stay', async () => {
    const token = await device();
    const theirs = await device('Theirs', other.id);
    const unused = await codeFor();
    const others = await codeFor(other.id);
    expect((await change(PASSWORD, NEW)).status).toBe(200);
    expect(await status('GET', 'me', { bearer: owner.session })).toBe(200);
    expect(await status('GET', 'me', { bearer: token })).toBe(401);
    expect(await status('GET', 'me', { bearer: theirs })).toBe(200);
    expect(await status('GET', 'books', { bearer: owner.writeToken })).toBe(200);
    expect((await login(PASSWORD)).status).toBe(401);
    expect((await login(NEW)).status).toBe(200);
    expect((await code({ code: unused })).code).toBe('bad_code');
    expect((await code({ code: others })).status).toBe(200);
  });

  it('needs the current one, and doesn’t sign out whoever mistypes it', async () => {
    const token = await device();
    const wrong = await change('not-the-password', NEW);
    expect(wrong).toMatchObject({ status: 400, code: 'wrong_password' });
    expect((await change(PASSWORD, 'short')).status).toBe(400);
    expect(await status('GET', 'me', { bearer: token })).toBe(200);
    expect((await login(PASSWORD)).status).toBe(200);
  });

  it('can’t be used to guess it', async () => {
    const all = await Promise.all(
      Array.from({ length: 14 }, (_, i) => change(`guess-${i}`, NEW, { from: `203.0.113.${i}` })),
    );
    expect(all.filter((r) => r.status === 400)).toHaveLength(10);
    expect((await change(PASSWORD, NEW)).code).toBe('too_many_failures');
    // It counts for that device alone.
    expect((await change(PASSWORD, NEW, { bearer: await device() })).status).toBe(200);
  });

  it('isn’t for agents, or for pages of another site', async () => {
    expect((await change(PASSWORD, NEW, { bearer: owner.writeToken })).status).toBe(403);
    const res = await call('POST', 'auth/password', {
      cookie: `carrel_session=${owner.session}`,
      headers: { origin: 'https://other.test', 'sec-fetch-site': 'cross-site' },
      body: { currentPassword: PASSWORD, newPassword: NEW },
    });
    expect(res.code).toBe('other_site');
    expect((await login(PASSWORD)).status).toBe(200);
  });

  it('happens once when two devices do it at the same time', async () => {
    const token = await device();
    const both = await Promise.all([
      change(PASSWORD, 'chosen-on-the-first'),
      change(PASSWORD, 'chosen-on-the-second', { bearer: token }),
    ]);
    expect(both.filter((r) => r.status === 200)).toHaveLength(1);
    const [first] = both;
    const [works, not] =
      first!.status === 200
        ? ['chosen-on-the-first', 'chosen-on-the-second']
        : ['chosen-on-the-second', 'chosen-on-the-first'];
    expect((await login(works)).status).toBe(200);
    expect((await login(not)).status).toBe(401);
  });

  it('leaves no way in with the old one for a sign-in under way', async () => {
    const [u] = await ctx.sql`select password_hash from users where id = ${owner.id}`;
    await change(PASSWORD, NEW);
    // The old password was found right just before.
    expect(await createSession(ctx.sql, owner.id, { kind: 'web' }, u!.password_hash)).toBeNull();
  });
});

// ---------------------------------------------------------------------------- one-time codes

describe('a one-time code', () => {
  it('signs in once, however it’s typed', async () => {
    const made = await codeFor();
    expect(made).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){2}$/);
    expect(readCode(' o0Oi-1lL ')).toBe('0001111');
    const typed = ` ${made.toLowerCase().replace(/-/g, ' ').replace(/0/g, 'o').replace(/1/g, 'l')} `;
    const res = await code({ code: typed, kind: 'device', deviceName: 'New phone' });
    expect(res.status).toBe(200);
    expect(res.json.user).toEqual({
      id: owner.id,
      name: owner.name,
      email: owner.email,
      role: 'owner',
    });
    expect((await devices(res.json.token))[0]).toMatchObject({ name: 'New phone', current: true });
    // (An app keeps the token itself.)
    expect(res.cookies.some((c) => c.startsWith('carrel_session='))).toBe(false);
    expect(await code({ code: made })).toMatchObject({ status: 400, code: 'bad_code' });
    // Without a new password, everything else is as it was.
    expect((await login(PASSWORD)).status).toBe(200);
    expect(await status('GET', 'me', { bearer: owner.session })).toBe(200);
  });

  it('gives a browser its cookie', async () => {
    const res = await code({ code: await codeFor() }, { headers: { origin: ORIGIN } });
    const set = res.cookies.find((c) => c.startsWith('carrel_session='))!;
    expect(set).toContain(res.json.token);
    expect(set).toMatch(/HttpOnly/);
  });

  it('can set a new password, which signs out every other device', async () => {
    const token = await device();
    const made = await codeFor();
    // (A password that won't do doesn't use the code up.)
    expect((await code({ code: made, newPassword: 'short' })).status).toBe(400);
    const res = await code({ code: made, newPassword: NEW });
    expect(res.status).toBe(200);
    expect(await status('GET', 'me', { bearer: res.json.token })).toBe(200);
    expect(await status('GET', 'me', { bearer: token })).toBe(401);
    expect(await status('GET', 'me', { bearer: other.session })).toBe(200);
    expect(await status('GET', 'books', { bearer: owner.readToken })).toBe(200);
    expect((await login(PASSWORD)).status).toBe(401);
    expect((await login(NEW)).status).toBe(200);
  });

  it('works for one of many who use it at the same time', async () => {
    const made = await codeFor();
    const all = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        code(
          { code: made, newPassword: `password-number-${i}`, deviceName: `Racer ${i}` },
          { from: `203.0.113.${i}` },
        ),
      ),
    );
    const won = all.findIndex((r) => r.status === 200);
    expect(all.filter((r) => r.status === 200)).toHaveLength(1);
    expect(all.filter((r) => r.code === 'bad_code')).toHaveLength(7);
    expect((await devices(all[won]!.json.token)).map((d) => d.name)).toEqual([`Racer ${won}`]);
    expect((await login(`password-number-${won}`)).status).toBe(200);
  });

  it('works for a quarter of an hour, and a new one replaces it', async () => {
    const [first, second] = [await codeFor(), await codeFor()];
    expect((await code({ code: first })).code).toBe('bad_code');
    const left = async () =>
      (
        await ctx.sql`select extract(epoch from expires_at - now())::float as s from sign_in_codes
        where code_hash = ${hashToken(readCode(second))}`
      )[0]!.s;
    expect(await left()).toBeGreaterThan(14 * 60);
    expect(await left()).toBeLessThanOrEqual(15 * 60);
    await ctx.sql`update sign_in_codes set expires_at = now() where code_hash = ${hashToken(readCode(second))}`;
    expect((await code({ code: second })).code).toBe('bad_code');
    expect((await login(PASSWORD)).status).toBe(200);
  });

  it('that expires while it’s being used doesn’t work either', async () => {
    const made = await codeFor();
    const using = redeemCode(ctx, { code: made, newPassword: NEW }, { kind: 'web' });
    // (Between finding it and using it is the hashing of the password.)
    await new Promise((r) => setTimeout(r, 5));
    await ctx.sql`update sign_in_codes set expires_at = now() - interval '1 second' where user_id = ${owner.id}`;
    await expect(using).rejects.toThrow('This code is wrong, used or expired');
    expect((await login(PASSWORD)).status).toBe(200);
  });

  it('is kept only as a hash', async () => {
    const made = await codeFor();
    const rows = JSON.stringify(await ctx.sql`select * from sign_in_codes`);
    for (const form of [made, readCode(made)]) expect(rows).not.toContain(form);
    expect(rows).toContain(hashToken(readCode(made)));
  });

  it('can’t be guessed, and guessing keeps nobody else from using theirs', async () => {
    const made = await codeFor();
    const guesses = await Promise.all(
      Array.from({ length: 13 }, () => code({ code: newCode() }, { from: '198.51.100.7' })),
    );
    expect(guesses.filter((r) => r.code === 'bad_code')).toHaveLength(10);
    expect(guesses.filter((r) => r.status === 429)).toHaveLength(3);
    // Not even with the right one from there.
    expect((await code({ code: made }, { from: '198.51.100.7' })).status).toBe(429);
    expect((await code({ code: made })).status).toBe(200);
  });

  it('works when the password has been tried too often', async () => {
    for (let i = 0; i < 12; i++) await login('wrong', { from: `198.51.100.${i}` });
    expect((await login(PASSWORD)).code).toBe('too_many_failures');
    expect((await code({ code: await codeFor() })).status).toBe(200);
  });

  it('that works doesn’t count as a wrong try', async () => {
    // A household signing in one after another, from one address.
    for (let i = 0; i < 12; i++) expect((await code({ code: await codeFor() })).status).toBe(200);
  });

  it('isn’t used up by opening its link, and the link doesn’t tell the server', async () => {
    const made = await codeFor();
    const link = codeLink('https://books.example.com/', made);
    expect(link).toBe(`https://books.example.com/code#${made}`);
    const url = new URL(link);
    for (const method of ['GET', 'HEAD']) await app.request(url.pathname + url.search, { method });
    expect((await call('GET', `auth/code?code=${made}`)).status).not.toBe(200);
    expect((await code({ code: made })).status).toBe(200);
  });

  it('isn’t taken from another site, which could sign someone in as someone else', async () => {
    const made = await codeFor();
    const headers = { origin: 'https://other.test', 'sec-fetch-site': 'cross-site' };
    expect((await code({ code: made }, { headers })).code).toBe('other_site');
    const body = { email: owner.email, password: PASSWORD };
    expect((await call('POST', 'auth/login', { headers, body })).code).toBe('other_site');
    expect((await code({ code: made })).status).toBe(200);
  });

  it('answers the same for every code that doesn’t work', async () => {
    const used = await codeFor();
    await code({ code: used });
    const expired = await codeFor(other.id);
    await ctx.sql`update sign_in_codes set expires_at = now() - interval '1 day' where user_id = ${other.id}`;
    const texts = [];
    for (const c of [used, expired, newCode(), 'x', '----'])
      texts.push((await code({ code: c })).text);
    expect(new Set(texts).size).toBe(1);
  });

  it('is made by a command on the server, for the person who runs it or by email', async () => {
    const run = async (...args: string[]) =>
      promisify(execFile)(
        process.execPath,
        ['--import', 'vite-plus/register', 'src/index.ts', 'sign-in-link', ...args],
        {
          cwd: path.join(import.meta.dirname, '..'),
          env: { ...process.env, DATABASE_URL: ctx.config.databaseUrl, PUBLIC_URL: ORIGIN },
        },
      ).catch((e) => e as { stdout: string; stderr: string; code: number });
    const [mine, theirs, nobody] = await Promise.all([
      run(),
      run(other.email.toUpperCase()),
      run('nobody@example.test'),
    ]);
    const codeIn = (out: string) => {
      const [, inLink] = /https:\/\/books\.example\.com\/code#(\S+)/.exec(out)!;
      expect(out.split('\n').map((l) => l.trim())).toContain(inLink);
      return inLink!;
    };
    expect((await code({ code: codeIn(mine.stdout) })).json.user.id).toBe(owner.id);
    expect((await code({ code: codeIn(theirs.stdout) })).json.user.id).toBe(other.id);
    expect(nobody).toMatchObject({ code: 1, stdout: '' });
    expect(nobody.stderr).toContain('No account');
  });
});

// ---------------------------------------------------------------------------- strangers

describe('a stranger', () => {
  it('can’t keep a new device out of a home where Carrel is in use', async () => {
    await call('GET', 'me', { bearer: owner.session, from: '192.0.2.10' });
    for (let i = 0; i < 12; i++) await login('wrong', { from: `198.51.100.${i}` });
    expect((await login(PASSWORD, { from: '198.51.100.99' })).code).toBe('too_many_failures');
    expect((await login(PASSWORD, { from: '192.0.2.10' })).status).toBe(200);
  });

  it('doesn’t make their address count as a home by failing to sign in', async () => {
    for (const bearer of ['made-up', 'crl_made-up', owner.readToken])
      await call('GET', 'me', { bearer, from: '198.51.100.1' });
    await login('wrong', { from: '198.51.100.1' });
    for (let i = 2; i < 12; i++) await login('wrong', { from: `198.51.100.${i}` });
    expect((await login(PASSWORD, { from: '198.51.100.1' })).code).toBe('too_many_failures');
  });

  it('at such a home still gets few tries', async () => {
    await call('GET', 'me', { bearer: owner.session, from: '192.0.2.10' });
    const inUse = new RecentAddresses();
    inUse.saw('192.0.2.10', 0);
    const week = 7 * 24 * 3600 * 1000;
    expect(inUse.has('192.0.2.10', week - 1)).toBe(true);
    expect(inUse.has('192.0.2.10', week)).toBe(false);
    for (let i = 0; i < 1001; i++) inUse.saw(`home ${i}`, 0);
    expect(inUse.has('home 0', 1)).toBe(false);
    expect(inUse.has('home 1000', 1)).toBe(true);
    const all = [];
    for (let i = 0; i < 6; i++) all.push((await login('wrong', { from: '192.0.2.10' })).status);
    expect(all).toEqual([401, 401, 401, 401, 401, 429]);
  });

  it('gets the same answer whether or not there is an account', async () => {
    const texts = [];
    for (const email of [owner.email, 'nobody@example.test'])
      texts.push((await call('POST', 'auth/login', { body: { email, password: 'wrong' } })).text);
    expect(texts[0]).toBe(texts[1]);
  });
});

// ---------------------------------------------------------------------------- links to one file

describe('a link to one file', () => {
  const linkTo = (id: string, bearer = owner.session) =>
    call('POST', `files/${id}/link`, { bearer });

  it('opens that file and nothing else, without the session in it', async () => {
    const { json } = await linkTo(library.ebookFile);
    expect(json.url).not.toContain(owner.session);
    const key = new URL(json.url, ORIGIN).searchParams.get('k')!;
    expect(Date.parse(json.expiresAt) - Date.now()).toBeLessThanOrEqual(3600_000);
    expect(await status('GET', json.url)).toBe(200);
    expect(await status('HEAD', json.url)).toBe(200);
    const range = await app.request(json.url, { headers: { range: 'bytes=0-3' } });
    expect(range.status).toBe(206);

    // The reader's page sends the key as a header instead.
    const inHeader = (id: string) =>
      status('GET', `files/${id}`, { headers: { 'x-carrel-link': key } });
    expect(await inHeader(library.ebookFile)).toBe(200);
    expect(await inHeader(otherLibrary.ebookFile)).toBe(401);

    const { files } = (await call('GET', `books/${library.book}`, { bearer: owner.session })).json
      .editions[1];
    for (const url of [
      `files/${files[0].id}?k=${key}`,
      `files/${otherLibrary.ebookFile}?k=${key}`,
      `books/${library.book}/cover?k=${key}`,
      `me?k=${key}`,
      `events?k=${key}`,
      `books?k=${key}`,
      `backups/${library.backup}/download?k=${key}`,
    ])
      expect(await status('GET', url), url).toBe(401);
    expect(await status('POST', `uploads?name=a.txt&k=${key}`, { body: {} })).toBe(401);
    // The same key made out to another file, or for longer.
    const [body, mac] = key.split('.');
    const says = JSON.parse(Buffer.from(body!, 'base64url').toString());
    for (const other of [{ r: files[0].id }, { e: says.e + 60 }]) {
      const forged = Buffer.from(JSON.stringify({ ...says, ...other })).toString('base64url');
      expect(await status('GET', `files/${other.r ?? says.r}?k=${forged}.${mac}`)).toBe(401);
    }
    // What it's for counts too, not only the id.
    const cover = signSessionLink(ctx, says.s, 'cover', library.ebookFile).key;
    expect(await status('GET', `files/${library.ebookFile}?k=${cover}`)).toBe(401);
  });

  it('ends with the session, and after an hour', async () => {
    const token = await device();
    const { json } = await linkTo(library.ebookFile, token);
    const [{ id }] = await ctx.sql<[{ id: string }]>`
      select id from sessions where token_hash = ${hashToken(token)}`;
    const old = signSessionLink(ctx, id, 'file', library.ebookFile, Date.now() - 3601_000);
    expect(await status('GET', `files/${library.ebookFile}?k=${old.key}`)).toBe(401);
    await lastUsed(token, '91 days');
    expect(await status('GET', json.url)).toBe(401);
    await lastUsed(token, '1 day');
    expect(await status('GET', json.url)).toBe(200);
    await call('POST', 'auth/logout', { bearer: token });
    expect(await status('GET', json.url)).toBe(401);
  });

  it('is only given to who may see it, and not to agents', async () => {
    expect((await linkTo(otherLibrary.ebookFile)).status).toBe(404);
    expect((await linkTo(library.ebookFile, owner.writeToken)).status).toBe(403);
    expect(
      await status('POST', `books/${otherLibrary.book}/cover/link`, { bearer: owner.session }),
    ).toBe(404);
  });

  it('plays an audiobook, a link for each track, for 12 hours', async () => {
    const ask = (id: string, bearer = owner.session) =>
      call('POST', `editions/${id}/audio/link`, { bearer });
    const token = await device();
    // A second part, as most audiobooks have.
    const [part] = await ctx.sql<{ folder: string }[]>`
      select b.folder from editions e join books b on b.id = e.book_id where e.id = ${library.audiobook}`;
    writeFileSync(path.join(ctx.config.libraryDir, part!.folder, 'Part 2.mp3'), 'the second part');
    await ctx.sql`
      insert into files (edition_id, name, rel_path, size_bytes, mime, sha256, duration_ms, start_ms)
      values (${library.audiobook}::uuid, 'Part 2.mp3', 'Part 2.mp3', 15, 'audio/mpeg', 'part-2', 60000, 60000)`;
    const { json } = await ask(library.audiobook, token);
    const plain = (await call('GET', `editions/${library.audiobook}/audio`, { bearer: token }))
      .json;
    const { expiresAt, ...audio } = json;
    expect(audio.tracks.length).toBeGreaterThan(0);
    const bare = audio.tracks.map((t: { url: string }) => ({ ...t, url: t.url.split('?')[0] }));
    expect({ ...audio, tracks: bare }).toEqual(plain);
    const hours = (Date.parse(expiresAt) - Date.now()) / 3600_000;
    expect(hours).toBeGreaterThan(11.9);
    expect(hours).toBeLessThanOrEqual(12);

    // Each track's link opens that track, and not the other one.
    expect(audio.tracks).toHaveLength(2);
    const keyOf = (u: string) => new URL(u, ORIGIN).searchParams.get('k')!;
    for (const [i, t] of (audio.tracks as { url: string }[]).entries()) {
      const signedIn = await call('GET', plain.tracks[i].url, { bearer: token });
      expect(await call('GET', t.url)).toMatchObject({ status: 200, text: signedIn.text });
      const others = plain.tracks[1 - i].url as string;
      expect(await status('GET', `${others}?k=${keyOf(t.url)}`)).toBe(401);
    }
    const url = audio.tracks[0].url as string;
    expect(await status('GET', url)).toBe(200);
    const key = keyOf(url);
    expect(await status('GET', `files/${library.ebookFile}?k=${key}`)).toBe(401);
    expect((await ask(otherLibrary.audiobook)).status).toBe(404);
    expect((await ask(library.audiobook, owner.writeToken)).status).toBe(403);

    // Near the end of a day's listening it still plays; after it, no more.
    const later = async (ms: number) => {
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + ms });
      try {
        return await status('GET', url);
      } finally {
        vi.useRealTimers();
      }
    };
    expect(await later(12 * 3600_000 - 60_000)).toBe(200);
    expect(await later(12 * 3600_000 + 2000)).toBe(401);
    await call('POST', 'auth/logout', { bearer: token });
    expect(await status('GET', url)).toBe(401);
  });

  it('shows a cover, and that cover alone', async () => {
    const { json } = await call('POST', `books/${library.book}/cover/link`, {
      bearer: owner.session,
    });
    expect(await status('GET', `${json.url}&size=lg`)).toBe(200);
    const key = new URL(json.url, ORIGIN).searchParams.get('k')!;
    expect(await status('GET', `files/${library.ebookFile}?k=${key}`)).toBe(401);
    expect(await status('GET', `books/${otherLibrary.book}/cover?k=${key}`)).toBe(401);
  });
});

// ---------------------------------------------------------------------------- what is still open

describe('when a sign-in ends', () => {
  // (`fresh` makes an app with a context of its own, so its streams are counted there.)
  const own = () => {
    const c = { ...ctx, streams: undefined } as unknown as typeof ctx;
    return { c, on: createApp(c), check: () => c.streams!.check() };
  };
  const open = (on: ReturnType<typeof createApp>, url: string, bearer: string) =>
    on.request(`/api/v1/${url}`, { headers: { authorization: `Bearer ${bearer}` } });
  const ends = (reading: Promise<unknown>) => expect(reading).rejects.toThrow('has ended');

  it.each([
    ['is signed out there', async (t: string) => await call('POST', 'auth/logout', { bearer: t })],
    [
      'is signed out from another device',
      async () => await call('POST', 'auth/sign-out-others', { bearer: owner.session }),
    ],
    [
      'the password changes',
      async () =>
        await call('POST', 'auth/password', {
          bearer: owner.session,
          body: { currentPassword: PASSWORD, newPassword: NEW },
        }),
    ],
    ['expires', async (t: string) => await lastUsed(t, '91 days')],
  ])('because it %s, live updates and downloads stop', async (_why, end) => {
    const { on, check, c } = own();
    const token = await device();
    const events = (await open(on, 'events', token)).body!.getReader();
    const kept = (await open(on, 'events', owner.session)).body!.getReader();
    await Promise.all([events.read(), kept.read()]);
    const file = await open(on, `files/${library.ebookFile}`, token);
    const range = await on.request(`/api/v1/files/${library.ebookFile}`, {
      headers: { authorization: `Bearer ${token}`, range: 'bytes=0-9' },
    });
    expect(c.streams!.size).toBe(4);
    await check();
    expect(c.streams!.size).toBe(4);
    const [next, whole, part] = [events.read(), file.arrayBuffer(), range.arrayBuffer()];
    // (Those two are so short that they may be done by now; the next test has a long one.)
    whole.catch(() => {});
    part.catch(() => {});
    const over = ends(next);
    await end(token);
    await check();
    await over;
    expect(c.streams!.size).toBe(1);
    await kept.cancel();
    expect(c.streams!.size).toBe(0);
  });

  it('a file link’s download stops too', async () => {
    const { on, check, c } = own();
    const token = await device();
    const { json } = await call('POST', `files/${library.ebookFile}/link`, { bearer: token });
    const res = await on.request(json.url);
    // While the session lasts, so does the download.
    await check();
    expect(c.streams!.size).toBe(1);
    await call('POST', 'auth/logout', { bearer: token });
    await check();
    await ends(res.arrayBuffer());
    expect(c.streams!.size).toBe(0);
  });

  it('an upload stops, and nothing of it stays', async () => {
    const { on, check, c } = own();
    const token = await device();
    let more!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start: (to) => void (more = to) });
    const sent = on.request('/api/v1/uploads?name=a.epub', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      body,
      duplex: 'half',
    } as RequestInit);
    more.enqueue(Buffer.from('the first half'));
    await vi.waitFor(() => expect(c.streams!.size).toBe(1));
    await call('POST', 'auth/logout', { bearer: token });
    await check();
    expect((await sent).status).toBe(400);
    const dir = uploadDirOf(ctx);
    expect(existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.partial')) : []).toEqual(
      [],
    );
  });

  it('an agent’s stream and downloads stop when it’s revoked, and others’ don’t', async () => {
    const { on, check, c } = own();
    const made = await createAccessToken(owner.ctx, { name: 'Gone soon', scope: 'read' });
    const file = await open(on, `files/${library.ebookFile}`, made.token);
    const stays = await open(on, `files/${library.ebookFile}`, owner.readToken);
    // How an app hears about changes: the answer stays open.
    const listening = await on.request('/mcp', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${made.token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2026-07-28',
        'mcp-method': 'subscriptions/listen',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'subscriptions/listen',
        params: {
          notifications: { toolsListChanged: true },
          _meta: {
            'io.modelcontextprotocol/protocolVersion': '2026-07-28',
            'io.modelcontextprotocol/clientInfo': { name: 'Test', version: '1' },
            'io.modelcontextprotocol/clientCapabilities': {},
          },
        },
      }),
    });
    expect(c.streams!.size).toBe(3);
    await call('DELETE', `access-tokens/${made.item.id}`, { bearer: owner.session });
    await check();
    await ends(file.arrayBuffer());
    await ends(listening.text());
    expect((await stays.arrayBuffer()).byteLength).toBeGreaterThan(0);
    expect(c.streams!.size).toBe(0);
  });

  it('a long download over the network breaks off, within seconds and without looking complete', async () => {
    const { on } = own();
    const token = await device();
    // More than fits in the buffers in between.
    const [f] = await ctx.sql<{ rel_path: string; folder: string }[]>`
      select f.rel_path, b.folder from files f join editions e on e.id = f.edition_id
      join books b on b.id = e.book_id where f.id = ${library.ebookFile}`;
    const size = 64 * 1024 * 1024;
    writeFileSync(path.join(ctx.config.libraryDir, f!.folder, f!.rel_path), Buffer.alloc(size));
    const server = serve({ fetch: on.fetch, port: 0, hostname: '127.0.0.1' });
    try {
      await new Promise((r) => server.once('listening', r));
      const { port } = server.address() as AddressInfo;
      const got = await new Promise<{ bytes: number; whole: boolean }>((resolve, reject) => {
        const req = request(
          {
            port,
            host: '127.0.0.1',
            path: `/api/v1/files/${library.ebookFile}`,
            headers: { authorization: `Bearer ${token}` },
          },
          (res) => {
            let bytes = 0;
            res.once('data', (d: Buffer) => {
              bytes += d.length;
              res.pause();
              // As a player that has enough for now. (Nothing here tells the server to look: it does by itself.)
              void call('POST', 'auth/logout', { bearer: token })
                .then(() => new Promise((r) => setTimeout(r, 6_000)))
                .then(() => {
                  res.on('data', (more: Buffer) => (bytes += more.length));
                  res.resume();
                });
            });
            res.on('error', () => {});
            res.on('close', () => resolve({ bytes, whole: res.complete }));
          },
        );
        req.on('error', reject);
        req.end();
      });
      expect(got.whole).toBe(false);
      expect(got.bytes).toBeLessThan(size);
    } finally {
      server.close();
    }
  });

  it('what is finished or given up isn’t watched any more', async () => {
    const { on, c, check } = own();
    await (await open(on, `files/${library.ebookFile}`, owner.session)).arrayBuffer();
    const res = await open(on, 'events', owner.session);
    expect(c.streams!.size).toBe(1);
    await res.body!.cancel();
    expect(c.streams!.size).toBe(0);
    await check();
    // A tool's answer comes at once.
    await (await connectAs(owner.readToken)).listTools();
  });

  it('nothing is cut off because the database can’t be reached for a moment', async () => {
    const { on, c } = own();
    const events = (await open(on, 'events', owner.session)).body!.getReader();
    await events.read();
    const { sql } = c;
    c.sql = (() => {
      throw new Error('no connection');
    }) as never;
    await c.streams!.check();
    c.sql = sql;
    expect(c.streams!.size).toBe(1);
    await events.cancel();
  });
});
