/**
 * Signing in with a code from an email: who gets one, what it's good for, limits, confirming and changing an
 * address, and turning passwords off. (How email is sent, and mail servers that don't work: mail.test.ts.)
 */
import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { API_LEVEL_HEADER } from '@carrel/shared';
import { createApp } from '../src/api/app.js';
import { hashPassword, hashToken } from '../src/lib/auth.js';
import { makeEmailCode } from '../src/services/email-codes.js';
import { Mailer, MOST_A_DAY, MOST_FOR_STRANGERS } from '../src/services/mail.js';
import { makeRecoveryCode, pruneSignIn } from '../src/services/sign-in.js';
import { ctx, other, owner, reset, startWorld, stopWorld } from './access-world.js';
import { codeOf, FakeMail, headerOf, linkOf, textOf } from './fake-mail.js';
import { system } from './people.js';

const PASSWORD = 'the-old-password';
const ORIGIN = 'https://books.example.com';
const mail = new FakeMail();
let app: ReturnType<typeof createApp>;
let logged = '';

beforeAll(async () => {
  await Promise.all([startWorld('email_sign_in'), mail.start()]);
});
afterAll(async () => {
  mail.stop();
  await stopWorld();
});
beforeEach(async () => {
  vi.restoreAllMocks();
  await ctx.sql`update users set email = lower(name) || '@example.test'`;
  await reset();
  mail.reset();
  await ctx.sql`delete from settings`;
  await ctx.sql`delete from sign_in_codes`;
  await ctx.sql`update users set password_hash = ${await hashPassword(PASSWORD)}, email_used_at = null,
    email_confirmed_at = case when id = ${owner.id} then now() end`;
  // Emails go at once, instead of a moment later.
  vi.spyOn(Math, 'random').mockReturnValue(0);
  logged = '';
  for (const to of ['log', 'warn', 'error'] as const)
    vi.spyOn(console, to).mockImplementation((...a) => void (logged += `${a.join(' ')}\n`));
  for (const to of [process.stdout, process.stderr])
    vi.spyOn(to, 'write').mockImplementation((s) => ((logged += String(s)), true));
  app = server();
});

/** The same server, started again: limits at zero. */
const server = (config: Partial<typeof ctx.config> = {}) =>
  createApp({
    ...ctx,
    config: { ...ctx.config, publicUrl: ORIGIN, mail: mail.config({ timeoutMs: 500 }), ...config },
  });

interface Ask {
  bearer?: string;
  cookie?: string;
  headers?: Record<string, string>;
  from?: string;
  on?: ReturnType<typeof createApp>;
}
async function call(method: string, url: string, body?: unknown, a: Ask = {}) {
  const res = await (a.on ?? app).request(
    `/api/v1/${url}`,
    {
      method,
      headers: {
        ...(a.bearer ? { authorization: `Bearer ${a.bearer}` } : {}),
        ...(a.cookie ? { cookie: a.cookie } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...a.headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    { incoming: { socket: { remoteAddress: a.from ?? '203.0.113.1' } } },
  );
  const text = await res.text();
  const json = text ? JSON.parse(text) : undefined;
  return {
    status: res.status,
    code: json?.error?.code as string | undefined,
    message: json?.error?.message as string | undefined,
    json,
    cookies: res.headers.getSetCookie(),
  };
}
const as = (p: { session: string } = owner) => ({ bearer: p.session });
const askFor = (email: string, a: Ask & { request?: string } = {}) =>
  call('POST', 'auth/login/email', { email, ...(a.request ? { request: a.request } : {}) }, a);
const enter = (request: string, code: string, a: Ask = {}, more: object = { kind: 'device' }) =>
  call('POST', 'auth/login/email/code', { request, code, ...more }, a);
const useCode = (code: string, a: Ask = {}) =>
  call('POST', 'auth/code', { code, kind: 'device' }, a);
const login = (a: Ask = {}, more: object = {}) =>
  call(
    'POST',
    'auth/login',
    { email: owner.email, password: PASSWORD, kind: 'device', ...more },
    a,
  );
/** Ask, and what came: the nth email since the test began */
async function asked(a: Ask & { request?: string } = {}, n = mail.received.length + 1) {
  const res = await askFor(owner.email, a);
  expect(res.status).toBe(200);
  const got = await mail.next(n);
  return { request: res.json.request as string, code: codeOf(got), link: linkOf(got), got };
}
const settings = async (p = owner, a: Ask = {}) =>
  (await call('GET', 'auth/sign-in', undefined, { ...as(p), ...a })).json;
const quiet = () => new Promise((r) => setTimeout(r, 250));
const otherThan = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, '0');
const later = (ms: number) => vi.spyOn(Date, 'now').mockReturnValue(Date.now() + ms);

// ---------------------------------------------------------------------------- without email

describe('without settings for email', () => {
  it('nothing about it shows, and passwords work', async () => {
    const on = server({ mail: undefined });
    expect((await call('GET', 'status', undefined, { on })).json.signIn).toEqual({
      password: true,
      email: false,
    });
    expect(await askFor(owner.email, { on })).toMatchObject({ status: 400, code: 'no_email' });
    const mine = await settings(owner, { on });
    expect(mine).toMatchObject({ canSend: false, passwords: true, passwordsOff: false });
    expect(mine.problem).toBeUndefined();
    const own = await call('POST', 'auth/email', { email: owner.email }, { ...as(), on });
    expect(own.code).toBe('no_email');
    expect((await login({ on })).status).toBe(200);
  });

  it('the owner is told what is wrong with them, and nobody else', async () => {
    const on = server({ mail: undefined, mailProblem: 'Email is off: MAIL_FROM is missing.' });
    expect((await settings(owner, { on })).problem).toContain('MAIL_FROM');
    expect((await settings(other, { on })).problem).toBeUndefined();
    const all = JSON.stringify((await call('GET', 'status', undefined, { on })).json);
    expect(all).not.toContain('MAIL_FROM');
  });
});

// ---------------------------------------------------------------------------- signing in

describe('an email to sign in with', () => {
  it('has a 6-digit code for the screen that asked, once', async () => {
    const { request, code, got } = await asked();
    expect(got.to).toEqual([owner.email]);
    expect(headerOf(got, 'Subject')).toBe('Sign in to Carrel');
    // (Not where a locked phone shows it.)
    expect(got.raw.split('\r\n\r\n')[0]).not.toContain(code);
    const res = await enter(
      request,
      ` ${code.slice(0, 3)} ${code.slice(3)} `,
      {},
      {
        kind: 'device',
        deviceName: 'New phone',
      },
    );
    expect(res.status).toBe(200);
    expect(res.json.user).toEqual({ id: owner.id, name: owner.name, email: owner.email });
    expect(res.cookies.some((c) => c.startsWith('carrel_session='))).toBe(false);
    const { items } = (await call('GET', 'auth/devices', undefined, { bearer: res.json.token }))
      .json;
    expect(items[0]).toMatchObject({ name: 'New phone', current: true });
    expect((await enter(request, code)).status).toBe(400);
    expect((await settings()).emailUsed).toBe(true);
  });

  it('has a link for any device, once, and either uses up both', async () => {
    const first = await asked();
    const code = first.link.split('#')[1]!;
    expect(first.link).toMatch(/^https:\/\/books\.example\.com\/code#/);
    expect((await useCode(code)).status).toBe(200);
    expect((await useCode(code)).code).toBe('bad_code');
    expect((await enter(first.request, first.code)).code).toBe('code_over');
    expect((await settings()).emailUsed).toBe(true);

    const second = await asked();
    expect((await enter(second.request, second.code)).status).toBe(200);
    expect((await useCode(second.link)).code).toBe('bad_code');
    // The whole link may be pasted where a code goes.
    expect((await useCode((await asked()).link)).status).toBe(200);
  });

  it('signs a browser in with a cookie, and remembers the browser', async () => {
    const { request, code } = await asked();
    const res = await enter(request, code, {}, {});
    const names = res.cookies.map((c) => c.split('=')[0]);
    expect(new Set(names)).toEqual(new Set(['carrel_browser', 'carrel_session']));
    const cookie = res.cookies.map((c) => c.split(';')[0]).join('; ');
    expect((await call('GET', 'me', undefined, { cookie })).status).toBe(200);
  });

  it('gets one session out of a code entered twice at once', async () => {
    const { request, code, link } = await asked();
    const all = await Promise.all([
      enter(request, code),
      enter(request, code),
      useCode(link),
      useCode(link),
    ]);
    expect(all.filter((r) => r.status === 200)).toHaveLength(1);
  });

  it('has links made from the server’s own address, whatever a request says', async () => {
    const { got } = await asked({
      headers: {
        host: 'evil.example.net',
        'x-forwarded-host': 'evil.example.net',
        forwarded: 'host=evil.example.net',
        'x-forwarded-proto': 'gopher',
      },
    });
    expect(linkOf(got)).toMatch(/^https:\/\/books\.example\.com\/code#/);
    expect(got.raw).not.toMatch(/evil|gopher/);
  });

  it('can’t be asked for by a page of another site', async () => {
    const headers = { origin: 'https://other.test', 'sec-fetch-site': 'cross-site' };
    expect((await askFor(owner.email, { headers })).code).toBe('other_site');
    const { request, code } = await asked();
    expect((await enter(request, code, { headers })).code).toBe('other_site');
    expect((await enter(request, code)).status).toBe(200);
  });

  it('leaves nothing of itself in the log or the database', async () => {
    const { request, code, link } = await asked();
    await enter(request, otherThan(code));
    const rows = JSON.stringify(await ctx.sql`select * from sign_in_codes`);
    const long = link.split('#')[1]!;
    for (const secret of [code, request, long, long.replaceAll('-', '')]) {
      expect(rows).not.toContain(secret);
      expect(logged).not.toContain(secret);
    }
    await enter(request, code);
    expect(logged).toContain('signed in with a code from an email');
    expect(logged).not.toContain(owner.email);
  });
});

describe('the 6-digit code', () => {
  it('is useless in another browser, or on the page for one-time codes', async () => {
    const mine = await asked();
    const { request: theirs } = await asked({ from: '198.51.100.7' });
    const res = await enter(theirs, mine.code, { from: '198.51.100.7' });
    expect(res).toMatchObject({ status: 400, code: 'wrong_code' });
    expect((await enter('made-up', mine.code)).code).toBe('code_over');
    const typed = await useCode(mine.code);
    expect(typed.code).toBe('bad_code');
    expect(typed.message).toContain('6-digit code only works on the screen');
    expect((await enter(mine.request, mine.code)).status).toBe(200);
  });

  it('takes five tries, also when they come all at once', async () => {
    const { request, code, link } = await asked();
    const wrong = Array.from({ length: 9 }, () => enter(request, otherThan(code)));
    const all = await Promise.all(wrong);
    expect(all.filter((r) => r.code === 'wrong_code')).toHaveLength(5);
    expect(all.filter((r) => r.code === 'code_over')).toHaveLength(4);
    expect((await enter(request, code, { from: '203.0.113.2' })).code).toBe('code_over');
    // The link can't be guessed, so it still works.
    expect((await useCode(link)).status).toBe(200);
  });

  it('can’t be tried many times from one place, whatever for', async () => {
    const from = '198.51.100.7';
    const tries = Array.from({ length: 12 }, (_, i) => enter(`made-up-${i}`, '123456', { from }));
    const all = await Promise.all(tries);
    expect(all.filter((r) => r.code === 'code_over')).toHaveLength(10);
    expect(all.filter((r) => r.code === 'rate_limited')).toHaveLength(2);
  });

  it('is over after a quarter of an hour, like the link', async () => {
    const { request, code, link } = await asked();
    await ctx.sql`update sign_in_codes set expires_at = now() + interval '1 second'
      where expires_at > now() + interval '14 minutes 50 seconds'
        and expires_at < now() + interval '15 minutes 1 second'`;
    await ctx.sql`update sign_in_codes set expires_at = expires_at - interval '1 second'`;
    expect((await enter(request, code)).code).toBe('code_over');
    expect((await useCode(link)).code).toBe('bad_code');
    await pruneSignIn(system(ctx));
    expect(await ctx.sql`select 1 from sign_in_codes`).toHaveLength(0);
  });

  it('isn’t cancelled by asking again, on the same screen or another', async () => {
    const first = await asked();
    const again = await asked({ request: first.request });
    const elsewhere = await asked({ from: '203.0.113.9' });
    expect(again.request).toBe(first.request);
    expect(elsewhere.request).not.toBe(first.request);
    // Both emails' codes work on the first screen, whichever arrives.
    expect((await enter(first.request, first.code)).status).toBe(200);
    expect((await enter(first.request, again.code)).status).toBe(200);
    expect((await enter(elsewhere.request, elsewhere.code)).status).toBe(200);
  });

  it('works when two people ask at the same time', async () => {
    const [a, b] = await Promise.all([askFor(owner.email), askFor(owner.email)]);
    await mail.next(2);
    const codes = mail.received.map(codeOf);
    const tries = await Promise.all(
      [a, b].flatMap((r) => codes.map((code) => enter(r.json.request, code))),
    );
    expect(tries.filter((r) => r.status === 200)).toHaveLength(2);
  });

  it('for one address isn’t for another with the same `request`', async () => {
    const mine = (await askFor(other.email)).json.request;
    const res = await askFor(owner.email, { request: mine });
    expect(res.json.request).not.toBe(mine);
    await mail.next();
    expect((await enter(mine, codeOf(mail.received[0]!))).code).toBe('wrong_code');
  });

  it('goes on with an earlier `request` only for the same address, person and use', async () => {
    const send = (email: string, request: string | undefined, p = owner) =>
      call('POST', 'auth/email', { email, request }, as(p)).then((r) => r.json.request as string);
    const nobody = (await askFor('nobody@example.test')).json.request;
    const again = (email: string) => askFor(email, { request: nobody }).then((r) => r.json.request);
    expect(await again('nobody@example.test')).toBe(nobody);
    expect(await again('nobody-else@example.test')).not.toBe(nobody);

    const { request, code } = await asked();
    expect(await send(owner.email, request)).not.toBe(request);
    const mine = await send('new@example.test', undefined);
    expect(await send('new@example.test', mine)).toBe(mine);
    expect(await send('new@example.test', mine, other)).not.toBe(mine);
    // A code to sign in with confirms nothing.
    const confirmed = await call('POST', 'auth/email/confirm', { request, code }, as());
    expect(confirmed.code).toBe('code_over');
    expect((await enter(request, code)).status).toBe(200);
  });
});

// ---------------------------------------------------------------------------- who has an account

describe('from outside', () => {
  it('an address without an account, or never confirmed, gets the same answers and no email', async () => {
    const steps = async (email: string) => {
      const seen: unknown[] = [];
      const see = (r: Awaited<ReturnType<typeof call>>) =>
        seen.push([r.status, r.code, r.message, Object.keys(r.json), r.cookies]);
      const from = '198.51.100.20';
      const on = server();
      const res = await askFor(email, { from, on });
      see(res);
      expect(res.json.request).toMatch(/^[\w-]{43}$/);
      const again = await askFor(email, { from, on, request: res.json.request });
      see(again);
      expect(again.json.request).toBe(res.json.request);
      for (let i = 0; i < 7; i++) see(await enter(res.json.request, 'x', { from, on }));
      for (let i = 0; i < 3; i++) see(await askFor(email, { from, on }));
      return seen;
    };
    const known = await steps(owner.email);
    expect(await steps('nobody@example.test')).toEqual(known);
    expect(await steps(other.email)).toEqual(known);
    await quiet();
    expect(new Set(mail.received.flatMap((m) => m.to))).toEqual(new Set([owner.email]));
  });

  it('the answer doesn’t wait for the mail server, whatever that does', async () => {
    for (const mode of [{ silent: true }, { delayMs: 200 }, { answer: { 'RCPT TO': '550 No' } }]) {
      mail.reset(mode);
      const on = server();
      const started = performance.now();
      const res = await askFor(owner.email, { on });
      expect(res.status).toBe(200);
      expect(mail.connections).toBe(0);
      expect(performance.now() - started).toBeLessThan(200);
      await vi.waitFor(() => expect(mail.connections).toBe(1));
    }
  });

  it('a failure shows to the owner, until an email goes through', async () => {
    mail.reset({ answer: { AUTH: '535 the-mail-password' } });
    expect((await askFor(owner.email)).status).toBe(200);
    await vi.waitFor(async () =>
      expect((await settings()).problem).toContain('SMTP_USER and SMTP_PASSWORD'),
    );
    expect((await settings(other)).problem).toBeUndefined();
    expect(logged).toContain('email not sent');
    expect(logged).not.toContain('the-mail-password');
    mail.reset();
    await asked();
    await vi.waitFor(async () => expect((await settings()).problem).toBeUndefined());
  });

  it('letter case doesn’t matter, and look-alikes and more than one address are refused', async () => {
    await ctx.sql`update users set email = 'Kim.Ishmael@Example.test' where id = ${owner.id}`;
    expect((await askFor(' kim.ISHMAEL@example.TEST ')).status).toBe(200);
    expect((await mail.next()).to[0]!.toLowerCase()).toBe('kim.ishmael@example.test');
    const refused = [
      '\u212Aim.ishmael@example.test',
      'kim.\u0131shmael@example.test',
      'kim.ishm\u0430el@example.test',
      'kim.ishmael@example.test\r\nBcc: x@example.net',
      'kim.ishmael@example.test\nx@example.net',
      'kim.ishmael@example.test,x@example.net',
      'kim.ishmael@example.test x@example.net',
      '<kim.ishmael@example.test>',
      'Kim <kim.ishmael@example.test>',
      '"kim.ishmael@example.test>, x"@example.net',
      'kim.ishmael@example.test\0',
      `${'k'.repeat(300)}@example.test`,
      '',
    ];
    for (const email of refused)
      expect((await askFor(email)).status, JSON.stringify(email)).toBe(400);
    expect(
      (await call('POST', 'auth/login/email', { email: [owner.email, 'x@example.net'] })).status,
    ).toBe(400);
    await quiet();
    expect(mail.received).toHaveLength(1);
    expect(mail.received[0]!.to).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------- limits

describe('asking again and again', () => {
  const stranger = (i: number) => ({ from: `198.51.100.${i}` });
  const many = async (n: number, how: (i: number) => Ask, email = owner.email) => {
    const all = [];
    for (let i = 0; i < n; i++) all.push((await askFor(email, how(i))).status);
    return all.filter((s) => s === 200).length;
  };

  it('strangers can send an address a few emails, from wherever they ask, and its owner still gets in', async () => {
    // A browser the owner has signed in with before, and a home where Carrel is used.
    const { request, code } = await asked(stranger(1));
    const cookie = (await enter(request, code, stranger(1), {})).cookies
      .find((c) => c.startsWith('carrel_browser='))!
      .split(';')[0]!;
    app = server();
    mail.reset();
    expect(await many(20, stranger)).toBe(3);
    const refused = await askFor(owner.email, stranger(50));
    expect(refused).toMatchObject({ status: 429, code: 'too_many_emails' });
    expect(refused.message).toContain('Use the newest one');
    expect((await askFor(owner.email, { ...stranger(51), cookie })).status).toBe(200);
    await call('GET', 'me', undefined, { ...as(), from: '192.0.2.1' });
    expect((await askFor(owner.email, { from: '192.0.2.1' })).status).toBe(200);
    // A cookie that is made up, or from someone else's browser, changes nothing.
    const { cookies } = await call('POST', 'auth/login', {
      email: other.email,
      password: PASSWORD,
    });
    const theirs = cookies.find((c) => c.startsWith('carrel_browser='))!.split(';')[0]!;
    for (const wrong of ['carrel_browser=x.y', theirs])
      expect((await askFor(owner.email, { ...stranger(53), cookie: wrong })).status).toBe(429);
    // Those have a limit too.
    expect(await many(9, () => ({ ...stranger(52), cookie }))).toBe(4);
    expect(await many(9, () => ({ from: '192.0.2.1' }))).toBe(4);
    await mail.next(3 + 5 + 5);
    await quiet();
    expect(mail.received).toHaveLength(13);
  });

  it('strangers can send no more than ten a day', async () => {
    let sent = 0;
    for (let quarter = 0; quarter < 12; quarter++) {
      sent += await many(4, (i) => stranger(quarter * 4 + i));
      vi.mocked(Date.now).mockRestore?.();
      later((quarter + 1) * 15 * 60_000 + 1000);
    }
    expect(sent).toBe(10);
    await mail.next(10);
  });

  it('one caller can’t ask for many addresses', async () => {
    const all = [];
    for (let i = 0; i < 14; i++)
      all.push((await askFor(`someone-${i}@example.test`, stranger(1))).status);
    expect(all.filter((s) => s === 200)).toHaveLength(10);
    expect(all.at(-1)).toBe(429);
    await asked(stranger(2));
  });

  it('is counted by the caller’s own address behind a proxy', async () => {
    app = server({ trustedProxies: 1 });
    const via = (ip: string) => ({
      from: '10.0.0.2',
      headers: { 'x-forwarded-for': `9.9.9.9, ${ip}` },
    });
    for (let i = 0; i < 10; i++) await askFor(`someone-${i}@example.test`, via('198.51.100.1'));
    expect((await askFor('x@example.test', via('198.51.100.1'))).status).toBe(429);
    expect((await askFor('x@example.test', via('198.51.100.2'))).status).toBe(200);
  });

  it('strangers can’t use up the server’s emails for the day', async () => {
    await ctx.sql`update users set email_confirmed_at = now()`;
    // Many accounts, each asked for less often than its own limit.
    const people = Array.from({ length: 30 }, (_, i) => `sailor-${i}@example.test`);
    await ctx.sql`insert into users (name, email, password_hash, role, email_confirmed_at)
      select 'Sailor', e, 'x', 'member', now() from unnest(${people}::text[]) e`;
    try {
      let n = 0;
      for (let round = 0; round < 3; round++)
        for (const p of people) {
          const res = await askFor(p, { from: `198.51.${Math.floor(n / 200)}.${n % 200}` });
          expect(res.status).toBe(200);
          n++;
        }
      await mail.next(MOST_FOR_STRANGERS);
      await quiet();
      expect(mail.received).toHaveLength(MOST_FOR_STRANGERS);
      expect(logged).toContain('enough for 24 hours');
      // Where Carrel is in use there is still some left, and so there is in the app.
      await call('GET', 'me', undefined, { ...as(), from: '192.0.2.1' });
      await askFor(owner.email, { from: '192.0.2.1' });
      expect((await mail.next(MOST_FOR_STRANGERS + 1)).to).toEqual([owner.email]);
      expect((await call('POST', 'auth/email', { email: owner.email }, as())).status).toBe(200);
    } finally {
      await ctx.sql`delete from users where name = 'Sailor'`;
    }
  });

  it('strangers can’t guess code after code, and the link still works', async () => {
    let wrong = 0;
    const tryAll = async (i: number) => {
      const from = stranger(i);
      const { json } = await askFor(owner.email, from);
      for (let n = 0; n < 5; n++) {
        const res = await enter(json.request, 'x', from);
        if (res.code === 'wrong_code') wrong++;
        else return res;
      }
      return null;
    };
    for (let i = 0; i < 3; i++) await tryAll(i);
    vi.mocked(Date.now).mockRestore?.();
    later(16 * 60_000);
    await tryAll(3);
    const stopped = await tryAll(4);
    expect(wrong).toBe(20);
    expect(stopped).toMatchObject({ status: 429, code: 'too_many_failures' });
    expect(stopped!.message).toContain('Open the link');
    await mail.next(5);
    const { request, code, link } = await asked(stranger(5));
    expect((await enter(request, code, stranger(5))).status).toBe(429);
    expect((await useCode(link, stranger(5))).status).toBe(200);
    // Not where Carrel is in use.
    await call('GET', 'me', undefined, { ...as(), from: '192.0.2.1' });
    const home = await asked({ from: '192.0.2.1' });
    expect((await enter(home.request, home.code, { from: '192.0.2.1' })).status).toBe(200);
  });

  it('is refused when it is large', async () => {
    const res = await app.request('/api/v1/auth/login/email', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': '20000' },
      body: JSON.stringify({ email: owner.email, x: 'x'.repeat(20_000) }),
    });
    expect(res.status).toBe(413);
  });
});

// ---------------------------------------------------------------------------- one's own address

describe('one’s own address', () => {
  const send = (email: string, a: Ask = as()) => call('POST', 'auth/email', { email }, a);
  const confirm = (request: string, code: string, a: Ask = as()) =>
    call('POST', 'auth/email/confirm', { request, code }, a);

  it('is confirmed with a code, and only then gets emails to sign in with', async () => {
    await ctx.sql`update users set email_confirmed_at = null`;
    const status = async () => (await call('GET', 'status')).json.signIn;
    expect(await status()).toEqual({ password: true, email: false });
    const { json } = await send(owner.email);
    const got = await mail.next();
    // It says nothing that signs in.
    expect(textOf(got)).not.toContain('/code');
    expect((await enter(json.request, codeOf(got))).code).toBe('code_over');
    expect((await useCode(codeOf(got))).code).toBe('bad_code');
    expect((await confirm(json.request, otherThan(codeOf(got)))).code).toBe('wrong_code');
    // Nor for someone else.
    expect((await confirm(json.request, codeOf(got), as(other))).code).toBe('wrong_code');
    expect(await settings()).toMatchObject({ emailConfirmed: false });
    expect((await confirm(json.request, codeOf(got))).status).toBe(200);
    expect(await settings()).toMatchObject({ emailConfirmed: true, emailUsed: false });
    expect(await status()).toEqual({ password: true, email: true });
    // Nobody is told: it's the same address.
    await quiet();
    expect(mail.received).toHaveLength(1);
    await asked();
  });

  it('changes when the new one is confirmed; the old one is told, and is no way in any more', async () => {
    const unused = await asked();
    await ctx.sql`update users set email_used_at = now() where id = ${owner.id}`;
    const { json } = await send('New@example.test');
    const got = await mail.next(2);
    expect(got.to).toEqual(['new@example.test']);
    expect((await settings()).email).toBe(owner.email);
    expect((await askFor('new@example.test')).status).toBe(200);
    expect((await confirm(json.request, codeOf(got))).status).toBe(200);
    expect(await settings()).toMatchObject({
      email: 'new@example.test',
      emailConfirmed: true,
      emailUsed: false,
    });
    const told = await mail.next(3);
    expect(told.to).toEqual([owner.email]);
    expect(headerOf(told, 'Subject')).toContain('was changed');
    expect(told.raw).not.toContain('new@example.test');
    expect((await enter(unused.request, unused.code)).status).toBe(400);
    expect((await useCode(unused.link)).status).toBe(400);
    app = server();
    await askFor(owner.email);
    await quiet();
    expect(mail.received).toHaveLength(3);
    expect((await login({}, { email: 'new@example.test' })).status).toBe(200);
  });

  it('takes someone who signed in lately to change, but not to test', async () => {
    await ctx.sql`update sessions set created_at = now() - interval '61 minutes'`;
    expect(await send('new@example.test')).toMatchObject({ status: 403, code: 'sign_in_again' });
    expect((await send(owner.email.toUpperCase())).status).toBe(200);
    const link = await makeRecoveryCode(system(ctx), owner.id);
    const { json } = await useCode(link);
    expect((await send('new@example.test', { bearer: json.token })).status).toBe(200);
  });

  it('can’t become one that someone else has, and only their mailbox learns that', async () => {
    const { status, json } = await send(other.email);
    expect(status).toBe(200);
    const res = await confirm(json.request, codeOf(await mail.next()));
    expect(res).toMatchObject({ status: 409, code: 'email_taken' });
    expect((await settings()).email).toBe(owner.email);
  });

  it('is no way in with a code from before, also when that was made as the address changed', async () => {
    for (const change of ["email = 'new@example.test'", 'email_confirmed_at = null']) {
      const { request, code, link } = await asked();
      await ctx.sql.unsafe(`update users set ${change} where id = '${owner.id}'`);
      expect((await enter(request, code)).code).toBe('code_over');
      expect((await useCode(link)).code).toBe('bad_code');
      await ctx.sql`update users set email = ${owner.email}, email_confirmed_at = now() where id = ${owner.id}`;
    }
    // What confirms an address signs nobody in.
    const about = { kind: 'address', email: owner.email, userId: owner.id } as const;
    expect((await useCode((await makeEmailCode(ctx, about)).long)).code).toBe('bad_code');
  });

  it('two new ones: the code of the first confirmed counts, and ends the other’s', async () => {
    const a = (await send('a@example.test')).json.request;
    const b = (await send('b@example.test')).json.request;
    const [first, second] = [codeOf(await mail.next(1)), codeOf(await mail.next(2))];
    expect((await confirm(b, second)).status).toBe(200);
    expect((await confirm(a, first)).code).toBe('code_over');
    expect((await settings()).email).toBe('b@example.test');
    await mail.next(3);
  });

  it('says at once why an email couldn’t be sent, to the owner', async () => {
    mail.reset({ answer: { 'MAIL FROM': '550 the-mail-password' } });
    const mine = await send(owner.email);
    expect(mine).toMatchObject({ status: 502, code: 'email_failed' });
    expect(mine.message).toContain('MAIL_FROM');
    expect(mine.message).not.toContain('the-mail-password');
    const theirs = await send(other.email, as(other));
    expect(theirs.status).toBe(502);
    expect(theirs.message).not.toContain('MAIL_FROM');
  });

  it('counts towards the server’s emails for the day', async () => {
    const config = { ...ctx.config, publicUrl: ORIGIN, mail: mail.config() };
    const mailer = new Mailer(config.mail);
    for (let i = 1; i < MOST_A_DAY; i++) mailer.take('known');
    const on = createApp({ ...ctx, config, mailer });
    const test = () => call('POST', 'auth/email', { email: owner.email }, { ...as(), on });
    expect((await test()).status).toBe(200);
    expect(await test()).toMatchObject({ status: 429, code: 'too_many_emails' });
  });

  it('has a limit, for each person', async () => {
    const all = [];
    for (let i = 0; i < 7; i++) all.push((await send(`new-${i}@example.test`)).status);
    expect(all).toEqual([200, 200, 200, 200, 200, 429, 429]);
    expect((await send(other.email, as(other))).status).toBe(200);
  });

  it('isn’t for agents, or for pages of another site', async () => {
    expect((await send(owner.email, { bearer: owner.writeToken })).status).toBe(403);
    const cross = {
      cookie: `carrel_session=${owner.session}`,
      headers: { origin: 'https://other.test', 'sec-fetch-site': 'cross-site' },
    };
    expect((await send(owner.email, cross)).code).toBe('other_site');
    expect((await call('PUT', 'auth/passwords', { on: false }, cross)).code).toBe('other_site');
  });
});

// ---------------------------------------------------------------------------- passwords off

describe('turning passwords off', () => {
  const turn = (on: boolean, a: Ask = as()) => call('PUT', 'auth/passwords', { on }, a);
  const off = async () => {
    await ctx.sql`update users set email_used_at = now() where id = ${owner.id}`;
    expect((await turn(false)).status).toBe(200);
  };

  it('needs an address that is confirmed and has been signed in with, and the owner', async () => {
    expect(await turn(false)).toMatchObject({ status: 409, code: 'email_not_tried' });
    await ctx.sql`update users set email_used_at = now(), email_confirmed_at = null`;
    expect((await turn(false)).code).toBe('email_not_tried');
    await ctx.sql`update users set email_confirmed_at = now()`;
    expect((await turn(false, { ...as(), on: server({ mail: undefined }) })).code).toBe('no_email');
    expect((await turn(false, as(other))).status).toBe(403);
    expect((await turn(false, { bearer: owner.writeToken })).status).toBe(403);
    expect((await login()).status).toBe(200);
    expect((await turn(false)).status).toBe(200);
    expect(await settings()).toMatchObject({ passwords: false, passwordsOff: true });
    expect((await turn(true, as(other))).status).toBe(403);
  });

  it('refuses them everywhere, and leaves who is signed in, agents and email', async () => {
    await off();
    expect((await call('GET', 'status')).json.signIn).toEqual({ password: false, email: true });
    const res = await login();
    expect(res).toMatchObject({ status: 403, code: 'passwords_off' });
    // The same for a wrong one, and for nobody's: it isn't looked at.
    expect((await login({}, { password: 'x' })).message).toBe(res.message);
    expect((await login({}, { email: 'nobody@example.test' })).message).toBe(res.message);
    const body = { currentPassword: PASSWORD, newPassword: 'another-password' };
    expect((await call('POST', 'auth/password', body, as())).code).toBe('passwords_off');
    // A code isn't used up by asking for a new password with it.
    const code = await makeRecoveryCode(system(ctx), owner.id);
    const both = await call('POST', 'auth/code', { code, newPassword: 'another-password' });
    expect(both.code).toBe('passwords_off');
    expect((await useCode(code)).status).toBe(200);
    expect((await call('GET', 'me', undefined, as())).status).toBe(200);
    expect((await call('GET', 'books', undefined, { bearer: owner.readToken })).status).toBe(200);
    const mine = await asked();
    expect((await enter(mine.request, mine.code)).status).toBe(200);
    expect((await turn(true)).status).toBe(200);
    expect((await login()).status).toBe(200);
  });

  it('tells an older Android app how to go on, where it shows it', async () => {
    await off();
    // It shows the server's own words only for a 403.
    for (const headers of [{}, { [API_LEVEL_HEADER]: '1' }, { [API_LEVEL_HEADER]: '2' }] as Record<
      string,
      string
    >[]) {
      const res = await login({ headers });
      expect(res.status).toBe(403);
      expect(res.message).toMatch(/Close Carrel and open it again.*one-time code/);
    }
    const now = await login({ headers: { [API_LEVEL_HEADER]: '3' } });
    expect(now.message).toMatch(/Get a code by email/);
    const web = await login({}, { kind: 'web' });
    expect(web.message).toMatch(/Get a code by email/);
  });

  it('counts only while the server has settings for email', async () => {
    await off();
    for (const lost of [{ mail: undefined }, { mail: undefined, mailProblem: 'Email is off.' }]) {
      const on = server(lost);
      expect((await login({ on })).status).toBe(200);
      expect((await call('GET', 'status', undefined, { on })).json.signIn.password).toBe(true);
      expect(await settings(owner, { on })).toMatchObject({ passwords: true, passwordsOff: true });
    }
    // Back again: off again.
    expect((await login({ on: server() })).status).toBe(403);
  });

  it('while the mail server is down: a link from the server, and the command turns them on', async () => {
    await off();
    mail.reset({ silent: true });
    expect((await login()).status).toBe(403);
    const run = (...args: string[]) =>
      promisify(execFile)(
        process.execPath,
        ['--import', 'vite-plus/register', 'src/index.ts', ...args],
        {
          cwd: path.join(import.meta.dirname, '..'),
          env: { ...process.env, DATABASE_URL: ctx.config.databaseUrl, PUBLIC_URL: ORIGIN },
        },
      );
    const { stdout } = await run('sign-in-link');
    const link = /https:\/\/books\.example\.com\/code#\S+/.exec(stdout)![0];
    expect(stdout).not.toContain('choose a new password');
    const { json } = await useCode(link);
    expect((await call('GET', 'me', undefined, { bearer: json.token })).status).toBe(200);
    expect((await run('passwords-on')).stdout).toContain('Passwords work again');
    expect((await login()).status).toBe(200);
    expect((await run('sign-in-link')).stdout).toContain('choose a new password');
  });

  it('stays off when the address changes later, and the new one is a way in', async () => {
    await off();
    const { json } = await call('POST', 'auth/email', { email: 'new@example.test' }, as());
    const code = codeOf(await mail.next());
    await call('POST', 'auth/email/confirm', { request: json.request, code }, as());
    expect((await login({}, { email: 'new@example.test' })).status).toBe(403);
    const res = await askFor('new@example.test');
    await vi.waitFor(() => expect(mail.received).toHaveLength(3));
    const mine = mail.received.find((m) => m.raw.includes('Sign in to Carrel'))!;
    expect((await enter(res.json.request, codeOf(mine))).status).toBe(200);
  });
});

// ---------------------------------------------------------------------------- and the rest

describe('a new password, or signing out elsewhere', () => {
  const agents = async (p = owner) =>
    (await call('GET', 'books', undefined, { bearer: p.readToken })).status;
  const change = (more: object = {}) =>
    call(
      'POST',
      'auth/password',
      { currentPassword: PASSWORD, newPassword: 'the-new-password', ...more },
      as(),
    );

  it('ends codes in emails', async () => {
    const { request, code, link } = await asked();
    expect((await change()).status).toBe(200);
    expect((await enter(request, code)).code).toBe('code_over');
    expect((await useCode(link)).code).toBe('bad_code');
  });

  it('leaves agents connected, unless asked to disconnect them; never someone else’s', async () => {
    await ctx.sql`insert into oauth_codes
      (code_hash, user_id, client_id, client_name, redirect_uri, code_challenge, scope, expires_at)
      values (${hashToken('x')}, ${owner.id}, 'https://app.example', 'App', 'https://app.example/cb', 'x', 'read', now() + interval '1 minute')`;
    const pending = async () => (await ctx.sql`select 1 from oauth_codes`).length;
    expect((await change()).status).toBe(200);
    expect((await call('POST', 'auth/sign-out-others', undefined, as())).status).toBe(200);
    expect((await call('POST', 'auth/sign-out-others', {}, as())).status).toBe(200);
    expect([await agents(), await pending()]).toEqual([200, 1]);
    const wrong = await change({ disconnectAgents: true });
    expect(wrong.code).toBe('wrong_password');
    expect(await agents()).toBe(200);
    const right = await change({ currentPassword: 'the-new-password', disconnectAgents: true });
    expect(right.status).toBe(200);
    expect([await agents(), await pending()]).toEqual([401, 0]);
    expect(await agents(other)).toBe(200);
    expect((await call('GET', 'me', undefined, as())).status).toBe(200);
  });

  it('can disconnect agents when signing out other devices', async () => {
    const res = await call('POST', 'auth/sign-out-others', { disconnectAgents: true }, as());
    expect(res.status).toBe(200);
    expect(await agents()).toBe(401);
    expect(await agents(other)).toBe(200);
  });
});
