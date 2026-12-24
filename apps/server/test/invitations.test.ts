/**
 * Inviting someone: who can, what an invitation gives and what it never does, and the ways one can be misused.
 * (Everyone here is made up, and email goes to a server in this process.)
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { createApp } from '../src/api/app.js';
import { INVITATION_DAYS } from '../src/services/invitations.js';
import { ROUTES, SAMPLED_TOOLS } from './access-samples.js';
import {
  ask,
  connectAs,
  ctx,
  everyRow,
  library,
  other,
  owner,
  ownerToken,
  reset,
  routes,
  sampleOf,
  startWorld,
  stopWorld,
  third,
} from './access-world.js';
import { codeOf, FakeMail, headerOf, htmlOf, linkOf, textOf } from './fake-mail.js';
import { MARK } from './full-library.js';
import { allSent } from './sent-later.js';

vi.mock('../src/api/send-mail.js', async (real) =>
  (await import('./sent-later.js')).tracked(await real()),
);

const PASSWORD = 'a-harpoon-or-two';
const ORIGIN = 'https://books.example.com';
const QUEEQUEG = 'queequeg@example.test';
const mail = new FakeMail();
let app: ReturnType<typeof createApp>;
let logged = '';

beforeAll(async () => {
  await Promise.all([startWorld('invitations'), mail.start()]);
});
afterAll(async () => {
  mail.stop();
  await stopWorld();
});
beforeEach(async () => {
  vi.restoreAllMocks();
  await ctx.sql`delete from users where name not in ('Ishmael', 'Pip', 'Daggoo')`;
  await reset();
  await allSent();
  mail.reset();
  await ctx.sql`delete from sign_in_codes`;
  await ctx.sql`update users set email_confirmed_at = now(), email_used_at = now()`;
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
const withoutMail = () => void (app = server({ mail: undefined }));

interface Ask {
  bearer?: string;
  headers?: Record<string, string>;
  from?: string;
}
let place = 0;
async function call(method: string, url: string, body?: unknown, a: Ask = {}) {
  const res = await app.request(
    `/api/v1/${url}`,
    {
      method,
      headers: {
        ...(a.bearer ? { authorization: `Bearer ${a.bearer}` } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...a.headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    // (From somewhere else each time, to stay clear of the limits, which have tests of their own.)
    {
      incoming: {
        socket: { remoteAddress: a.from ?? `10.1.${place >> 8}.${place++ & 255}` },
      },
    },
  );
  const text = await res.text();
  const json = text ? JSON.parse(text) : undefined;
  return {
    status: res.status,
    code: json?.error?.code as string | undefined,
    message: json?.error?.message as string | undefined,
    json,
    text,
    cookies: res.headers.getSetCookie(),
  };
}
const as = (p: { session: string } = owner) => ({ bearer: p.session });
const send = (body: object, a: Ask = as()) => call('POST', 'invitations', body, a);
async function invited(body: object = {}): Promise<{ id: string; code: string }> {
  const r = await send({ name: 'Queequeg', email: QUEEQUEG, ...body });
  expect(r.status, r.text).toBe(200);
  return { id: r.json.invitation.id, code: r.json.code?.code };
}
const look = (code: string, a: Ask = {}) => call('POST', 'auth/invitation', { code }, a);
const accept = (code: string, more: object = {}, a: Ask = {}) =>
  call(
    'POST',
    'auth/invitation/accept',
    { code, name: 'Queequeg', email: QUEEQUEG, password: PASSWORD, kind: 'device', ...more },
    a,
  );
const askCode = (code: string, email: string, a: Ask & { request?: string } = {}) =>
  call('POST', 'auth/invitation/email', { code, email, request: a.request }, a);
/** The code from an email to this address, for whoever has the invitation */
async function proof(code: string, email: string) {
  const n = mail.received.length + 1;
  const r = await askCode(code, email);
  expect(r.status, r.text).toBe(200);
  const got = await mail.next(n);
  expect(got.to).toEqual([email]);
  return { request: r.json.request as string, code: codeOf(got) };
}
const people = async () => (await call('GET', 'people', undefined, as())).json;
const count = async () =>
  (await ctx.sql<{ n: number }[]>`select count(*)::int as n from users`)[0]!.n;
const account = async (email = QUEEQUEG) =>
  (
    await ctx.sql`select id, name, role, email_confirmed_at is not null as confirmed from users where email = ${email}`
  )[0];
const passwordsOff = () =>
  ctx.sql`insert into settings (key, value) values ('passwords', '"off"') on conflict (key) do update set value = excluded.value`;
const USELESS = { status: 400, code: 'bad_code' };

// ---------------------------------------------------------------------------- the usual way

describe('an invitation', () => {
  it('is a code and a link, shown once, that make an account with an empty library', async () => {
    const r = await send({ name: ' Queequeg ', email: 'Queequeg@Example.test' });
    expect(r.json.invitation).toEqual({
      id: expect.any(String),
      name: 'Queequeg',
      email: QUEEQUEG,
      mailed: false,
      invitedAt: expect.any(String),
      expiresAt: expect.any(String),
    });
    const { code, link, expiresAt } = r.json.code;
    expect(link).toBe(`${ORIGIN}/invite#${code}`);
    expect(code).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/);
    const days = (Date.parse(expiresAt) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(INVITATION_DAYS - 0.01);
    expect(days).toBeLessThanOrEqual(INVITATION_DAYS);
    const listed = await people();
    expect(listed.invitations).toEqual([r.json.invitation]);
    expect(JSON.stringify(listed)).not.toContain(code);
    const rows = await ctx.sql`select * from sign_in_codes`;
    expect(JSON.stringify(rows)).not.toContain(code.replaceAll('-', ''));

    expect((await look(code)).json).toEqual({
      serverName: 'Carrel',
      name: 'Queequeg',
      email: QUEEQUEG,
      emailNeedsNoCode: true,
      password: true,
      canSend: true,
    });
    const done = await accept(code, { name: 'Queequeg of Kokovoko' });
    expect(done.status, done.text).toBe(200);
    expect(done.json.user).toEqual({
      id: expect.any(String),
      name: 'Queequeg of Kokovoko',
      email: QUEEQUEG,
      role: 'member',
    });
    // Nobody has shown that they get this address's email: it was only written down by someone else.
    expect(await account()).toMatchObject({ role: 'member', confirmed: false });
    const me = { bearer: done.json.token };
    expect((await call('GET', 'library/home', undefined, me)).json).toMatchObject({ total: 0 });
    expect((await call('GET', 'people', undefined, me)).status).toBe(403);
    expect((await call('GET', 'auth/devices', undefined, me)).json.items).toHaveLength(1);
    expect((await people()).invitations).toEqual([]);
    const login = { email: QUEEQUEG, password: PASSWORD, kind: 'device' };
    expect((await call('POST', 'auth/login', login)).status).toBe(200);
    expect(logged).not.toContain(code);
    expect(logged).not.toContain(QUEEQUEG);
  });

  it('works when it’s typed another way, or the whole link is pasted', async () => {
    const { code } = await invited();
    expect((await look(` ${code.toLowerCase().replaceAll('-', ' ')} `)).status).toBe(200);
    expect((await look(`${ORIGIN}/invite#${code}`)).status).toBe(200);
    expect((await accept(`${ORIGIN}/invite#${code}`)).status).toBe(200);
  });

  it('a browser is signed in with a cookie, like any other way', async () => {
    const { code } = await invited();
    const r = await accept(code, { kind: 'web' });
    expect(r.cookies.find((c) => c.startsWith('carrel_session='))).toMatch(
      /HttpOnly; SameSite=Lax/,
    );
  });

  it('looking at it, or a preview of its link, doesn’t use it', async () => {
    const { code } = await invited();
    for (let i = 0; i < 15; i++) expect((await look(code, { from: '10.9.9.9' })).status).toBe(200);
    // (What is after # never gets to the server.)
    await app.request('/invite');
    expect((await accept(code)).status).toBe(200);
  });

  it('never makes an owner, whatever is asked for', async () => {
    const r = await send({ name: 'Queequeg', email: QUEEQUEG, role: 'owner' });
    const done = await accept(r.json.code.code, { role: 'owner', id: owner.id });
    expect(done.json.user.role).toBe('member');
    const owners = await ctx.sql`select id from users where role = 'owner'`;
    expect(owners.map((u) => u.id)).toEqual([owner.id]);
  });

  it('is made only by whoever runs the server, in the app, on its own pages', async () => {
    const before = await everyRow();
    expect((await send({ name: 'X', email: QUEEQUEG }, as(other))).status).toBe(403);
    expect((await send({ name: 'X', email: QUEEQUEG }, { bearer: owner.writeToken })).status).toBe(
      403,
    );
    expect((await send({ name: 'X', email: QUEEQUEG }, {})).status).toBe(401);
    const cross = {
      headers: {
        cookie: `carrel_session=${owner.session}`,
        origin: 'https://other.test',
        'sec-fetch-site': 'cross-site',
      },
    };
    expect((await send({ name: 'X', email: QUEEQUEG }, cross)).code).toBe('other_site');
    expect(await everyRow()).toEqual(before);
    const { code } = await invited();
    for (const r of [await look(code, cross), await accept(code, {}, cross)])
      expect(r.code).toBe('other_site');
    expect((await askCode(code, QUEEQUEG, cross)).code).toBe('other_site');
  });
});

// ---------------------------------------------------------------------------- not any more

describe('an invitation that doesn’t work', () => {
  it('answers the same whether it was used, taken back, is too old, or never was', async () => {
    const used = await invited({ email: 'a@example.test' });
    expect((await accept(used.code, { email: 'a@example.test' })).status).toBe(200);
    const back = await invited({ email: 'b@example.test' });
    expect((await call('DELETE', `invitations/${back.id}`, undefined, as())).status).toBe(200);
    expect((await call('DELETE', `invitations/${back.id}`, undefined, as())).status).toBe(404);
    const old = await invited({ email: 'c@example.test' });
    await ctx.sql`update sign_in_codes set expires_at = now() - interval '1 second' where id = ${old.id}`;
    expect((await people()).invitations).toEqual([]);
    // (A code of another kind isn't one either.)
    const device = (await call('POST', 'auth/device-code', undefined, as())).json;
    // (Nor can it be taken back like one.)
    const [d] = await ctx.sql`select id from sign_in_codes where kind = 'device'`;
    expect((await call('DELETE', `invitations/${d!.id}`, undefined, as())).status).toBe(404);
    expect((await ctx.sql`select 1 from sign_in_codes where id = ${d!.id}`).count).toBe(1);
    const n = await count();
    const answers = new Set<string>();
    for (const code of [used.code, back.code, old.code, device.code, 'ABCD-EFGH-JKMN', 'x', '#'])
      for (const r of [await look(code), await accept(code), await askCode(code, QUEEQUEG)]) {
        expect(r).toMatchObject(USELESS);
        answers.add(r.text);
      }
    expect(answers.size).toBe(1);
    expect(await count()).toBe(n);
    expect(mail.received).toEqual([]);
  });

  it('used twice at once, makes one account', async () => {
    const { code } = await invited();
    const all = await Promise.all([1, 2, 3, 4].map((i) => accept(code, { name: `Q ${i}` })));
    expect(all.filter((r) => r.status === 200)).toHaveLength(1);
    for (const r of all.filter((x) => x.status !== 200)) expect(r).toMatchObject(USELESS);
    expect(await count()).toBe(4);
  });

  it('used at once for several addresses, makes one account too', async () => {
    const { code } = await invited();
    const n = await count();
    const all: [string, Awaited<ReturnType<typeof proof>>][] = [];
    for (const email of ['a@example.test', 'b@example.test', 'c@example.test'])
      all.push([email, await proof(code, email)]);
    const answers = await Promise.all(
      all.map(([email, emailCode]) => accept(code, { email, emailCode })),
    );
    expect(answers.map((r) => r.status).sort((a, b) => a - b)).toEqual([200, 400, 400]);
    for (const r of answers) if (r.status !== 200) expect(r).toMatchObject(USELESS);
    expect(await count()).toBe(n + 1);
  });

  it('forwarded, is whoever’s comes first, and then nobody’s', async () => {
    const { code } = await invited({ email: undefined });
    const [stubb, flask] = ['stubb@example.test', 'flask@example.test'];
    const [s, f] = [await proof(code, stubb), await proof(code, flask)];
    expect((await accept(code, { email: flask, emailCode: f })).status).toBe(200);
    expect(await accept(code, { email: stubb, emailCode: s })).toMatchObject(USELESS);
    expect(await account(stubb)).toBeUndefined();
  });

  it('isn’t a way to sign in, and says where it goes', async () => {
    const { code } = await invited();
    const r = await call('POST', 'auth/code', { code, kind: 'device' });
    expect(r).toMatchObject({ status: 400, code: 'is_invitation' });
    expect(r.message).toContain(`${ORIGIN}/invite`);
    expect(r.message).not.toContain(code);
    expect((await accept(code)).status).toBe(200);
  });

  it('tries at guessing one are few', async () => {
    const { code } = await invited();
    const from = '10.8.8.8';
    for (let i = 0; i < 10; i++) expect(await look(`wrong ${i}`, { from })).toMatchObject(USELESS);
    expect((await look(code, { from })).status).toBe(429);
    expect((await accept(code, {}, { from })).status).toBe(429);
    expect((await askCode(code, QUEEQUEG, { from })).status).toBe(429);
    expect((await look(code)).status).toBe(200);
  });

  it('there can be twenty at once', async () => {
    for (let i = 0; i < 20; i++) await invited({ email: `q${i}@example.test` });
    expect(await send({ name: 'One more', email: QUEEQUEG })).toMatchObject({
      status: 409,
      code: 'too_many',
    });
    await ctx.sql`update sign_in_codes set expires_at = now() where email = 'q0@example.test'`;
    await invited();
  });
});

// ---------------------------------------------------------------------------- addresses

describe('the address of an invitation', () => {
  it('can’t be someone’s who has an account, removed or not', async () => {
    expect(await send({ name: 'Pip', email: other.email.toUpperCase() })).toMatchObject({
      status: 409,
      code: 'email_taken',
      message: expect.stringContaining('Pip already has an account'),
    });
    await call('DELETE', `people/${other.id}`, undefined, as());
    const r = await send({ name: 'Pip', email: other.email });
    expect(r).toMatchObject({ status: 409, code: 'email_taken' });
    expect(r.message).toContain('bring them back');
  });

  it('gets one invitation at a time, also when two are made at once', async () => {
    const both = await Promise.all([1, 2].map(() => send({ name: 'Q', email: QUEEQUEG })));
    expect(both.map((r) => r.status).sort((a, b) => a - b)).toEqual([200, 409]);
    expect(both.find((r) => r.status === 409)!.code).toBe('already_invited');
    expect((await people()).invitations).toHaveLength(1);
  });

  it('requires the email proof to still be there at the moment the invitation is consumed', async () => {
    const { code } = await invited({ email: undefined });
    const emailCode = await proof(code, QUEEQUEG);
    // Lose the proof after it has checked out, just before its final use.
    await ctx.sql.unsafe(`create function lose_proof() returns trigger language plpgsql as $$ begin
      delete from sign_in_codes where kind = 'invited'; return old; end $$;
      create trigger lose_proof after delete on sign_in_codes for each row
        when (old.kind = 'invitation') execute function lose_proof()`);
    try {
      expect(await accept(code, { emailCode })).toMatchObject({ status: 400, code: 'code_over' });
      expect(await account()).toBeUndefined();
      expect((await look(code)).status).toBe(200);
    } finally {
      await ctx.sql.unsafe('drop trigger lose_proof on sign_in_codes; drop function lose_proof()');
    }
    expect((await accept(code, { emailCode })).status).toBe(200);
  });

  it('checks the expiry again after waiting for sign-in settings', async () => {
    const { code, id } = await invited();
    let joining!: ReturnType<typeof accept>;
    await ctx.sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(727003)`;
      joining = accept(code);
      await vi.waitFor(
        async () => {
          expect(
            await tx`select 1 from pg_stat_activity a where pg_backend_pid() = any(pg_blocking_pids(a.pid))`,
          ).toHaveLength(1);
        },
        { timeout: 10000 },
      );
      await tx`update sign_in_codes set expires_at = clock_timestamp() where id = ${id}`;
    });
    expect(await joining).toMatchObject(USELESS);
    expect(await account()).toBeUndefined();
  });

  it('checks the expiry after waiting for the invitation row itself', async () => {
    const { code, id } = await invited();
    await ctx.sql`update sign_in_codes set expires_at=clock_timestamp()+interval '2 seconds' where id=${id}`;
    let joining!: ReturnType<typeof accept>;
    await ctx.sql.begin(async (tx) => {
      await tx`select id from sign_in_codes where id=${id} for update`;
      joining = accept(code);
      await vi.waitFor(
        async () => {
          expect(
            await tx`select 1 from pg_stat_activity a where pg_backend_pid() = any(pg_blocking_pids(a.pid))`,
          ).toHaveLength(1);
        },
        { timeout: 10000 },
      );
      await tx`select pg_sleep(2.05)`;
    });
    expect(await joining).toMatchObject(USELESS);
    expect(await account()).toBeUndefined();
  });

  it('can be another one, which has to be shown', async () => {
    const { code } = await invited();
    const email = 'q@example.test';
    expect(await accept(code, { email })).toMatchObject({ status: 400, code: 'email_code_needed' });
    const mine = await proof(code, email);
    // Not with a wrong code, one for another address, or one for something else.
    const wrong = String((Number(mine.code) + 1) % 1_000_000).padStart(6, '0');
    expect((await accept(code, { email, emailCode: { ...mine, code: wrong } })).code).toBe(
      'wrong_code',
    );
    expect((await accept(code, { email: 'r@example.test', emailCode: mine })).code).toBe(
      'wrong_code',
    );
    const login = (await call('POST', 'auth/login/email', { email })).json.request;
    expect(
      (await accept(code, { email, emailCode: { request: login, code: mine.code } })).code,
    ).toBe('code_over');
    expect(await count()).toBe(3);
    const done = await accept(code, { email, emailCode: mine });
    expect(done.status, done.text).toBe(200);
    expect(await account(email)).toMatchObject({ confirmed: true, role: 'member' });
    // Both are used up.
    expect((await ctx.sql`select kind from sign_in_codes where kind <> 'email'`).length).toBe(0);
  });

  it('a code for it confirms nothing else: nobody is signed in by it', async () => {
    const { code } = await invited({ email: undefined });
    const p = await proof(code, other.email);
    expect((await call('POST', 'auth/login/email/code', { ...p, kind: 'device' })).status).toBe(
      400,
    );
    expect((await call('POST', 'auth/email/confirm', p, as(other))).status).toBe(400);
    expect((await call('POST', 'auth/code', { code: p.code })).status).toBe(400);
  });

  it('that has an account is told only to whoever gets its email', async () => {
    const { code } = await invited({ email: undefined });
    // Asking for a code to it, and accepting without one, say nothing.
    const [taken, free] = [await askCode(code, other.email), await askCode(code, QUEEQUEG)];
    expect([taken.status, free.status]).toEqual([200, 200]);
    expect(Object.keys(taken.json)).toEqual(Object.keys(free.json));
    const [a, b] = [await accept(code, { email: other.email }), await accept(code)];
    expect(a.text).toBe(b.text);
    const emailCode = { request: taken.json.request, code: codeOf(await mail.next(1)) };
    const before = await ctx.sql`select * from users order by id`;
    expect(await accept(code, { email: other.email, emailCode })).toMatchObject({
      status: 409,
      code: 'email_taken',
    });
    // That account is as it was, and the invitation is still good for another address.
    expect([...(await ctx.sql`select * from users order by id`)]).toEqual([...before]);
    const mine = await proof(code, 'q@example.test');
    expect((await accept(code, { email: 'q@example.test', emailCode: mine })).status).toBe(200);
  });

  it('taken since it was made, takes nothing over and says nothing', async () => {
    const { code } = await invited();
    await ctx.sql`update users set email = ${QUEEQUEG} where id = ${other.id}`;
    const before = await ctx.sql`select * from users order by id`;
    expect(await accept(code)).toMatchObject(USELESS);
    expect([...(await ctx.sql`select * from users order by id`)]).toEqual([...before]);
    await ctx.sql`update users set email = ${other.email} where id = ${other.id}`;
  });

  it('two invitations for one person: the second to be accepted makes no second account', async () => {
    const [a, b] = [
      await invited({ email: undefined, name: 'A' }),
      await invited({ email: undefined, name: 'B' }),
    ];
    const [pa, pb] = [await proof(a.code, QUEEQUEG), await proof(b.code, QUEEQUEG)];
    const both = await Promise.all([
      accept(a.code, { emailCode: pa }),
      accept(b.code, { emailCode: pb }),
    ]);
    expect(both.map((r) => r.status).sort((a, b) => a - b)).toEqual([200, 409]);
    expect(await count()).toBe(4);
  });

  it('one that goes to an address is over once its person came in with another', async () => {
    const a = await invited({ email: undefined, name: 'A' });
    const b = await invited({ name: 'B' });
    await invited({ email: 'pip@example.org', name: 'Pip' });
    expect((await accept(a.code, { emailCode: await proof(a.code, QUEEQUEG) })).status).toBe(200);
    expect((await people()).invitations.map((i: { name: string }) => i.name)).toEqual(['Pip']);
    expect(await look(b.code)).toMatchObject(USELESS);
  });
});

// ---------------------------------------------------------------------------- email

describe('mailed', () => {
  it('goes to the address and to nobody else’s eyes, and shows that the address is theirs', async () => {
    const r = await send({ name: 'Queequeg', email: QUEEQUEG, send: true });
    expect(r.status, r.text).toBe(200);
    expect(r.json).toEqual({ invitation: expect.objectContaining({ mailed: true }) });
    const got = await mail.next(1);
    expect(got.to).toEqual([QUEEQUEG]);
    expect(headerOf(got, 'Subject')).toBe('Your invitation to Carrel');
    const link = linkOf(got);
    const code = link.split('#')[1]!;
    expect(link).toBe(`${ORIGIN}/invite#${code}`);
    expect(textOf(got)).toContain(`it’s ${code}`);
    expect(htmlOf(got)).toContain(`href="${link}"`);
    // Who invited them, and who is here, isn't in it.
    for (const s of [owner.name, owner.email, other.name, 'Queequeg', MARK])
      expect(textOf(got)).not.toContain(s);
    expect((await accept(code)).status).toBe(200);
    expect(await account()).toMatchObject({ confirmed: true });
  });

  it('to one address, doesn’t confirm another', async () => {
    await send({ name: 'Queequeg', email: QUEEQUEG, send: true });
    const code = linkOf(await mail.next(1)).split('#')[1]!;
    expect((await accept(code, { email: 'q@example.test' })).code).toBe('email_code_needed');
  });

  it('when the mail server doesn’t take it: said so, and there is no invitation', async () => {
    mail.reset({ answer: { 'RCPT TO': '550 No such mailbox' } });
    const r = await send({ name: 'Queequeg', email: QUEEQUEG, send: true });
    expect(r).toMatchObject({ status: 502, code: 'email_failed' });
    expect((await people()).invitations).toEqual([]);
    mail.reset();
    expect((await send({ name: 'Queequeg', email: QUEEQUEG, send: true })).status).toBe(200);
  });

  it('needs an address, and a server that can send', async () => {
    expect((await send({ name: 'Q', send: true })).code).toBe('email_needed');
    withoutMail();
    expect((await send({ name: 'Q', email: QUEEQUEG, send: true })).code).toBe('no_email');
    expect((await people()).invitations).toEqual([]);
  });

  it('emails that someone with an invitation can have sent are few', async () => {
    const { code } = await invited({ email: undefined });
    const sent: number[] = [];
    for (let i = 0; i < 7; i++) sent.push((await askCode(code, `q${i}@example.test`)).status);
    expect(sent).toEqual([200, 200, 200, 200, 200, 429, 429]);
    // To one address from several invitations too.
    const more: number[] = [];
    for (let i = 0; i < 4; i++)
      more.push((await askCode((await invited({ email: undefined })).code, QUEEQUEG)).status);
    expect(more).toEqual([200, 200, 200, 429]);
  });
});

describe('without settings for email', () => {
  beforeEach(withoutMail);

  it('everything works with the address that whoever invites them writes', async () => {
    expect((await people()).canSend).toBe(false);
    expect((await send({ name: 'Queequeg' })).code).toBe('email_needed');
    const { code } = await invited();
    expect((await look(code)).json).toMatchObject({
      canSend: false,
      password: true,
      emailNeedsNoCode: true,
    });
    // Another address can't be shown here, and whether it's taken isn't said.
    const [a, b] = [
      await accept(code, { email: other.email }),
      await accept(code, { email: 'nobody@example.test' }),
    ];
    expect(a).toMatchObject({ status: 400, code: 'email_code_needed' });
    expect(a.text).toBe(b.text);
    expect((await askCode(code, QUEEQUEG)).code).toBe('no_email');
    expect((await accept(code)).status).toBe(200);
    expect(await account()).toMatchObject({ confirmed: false });
  });

  it('needs a password', async () => {
    const { code } = await invited();
    expect((await accept(code, { password: undefined })).code).toBe('password_needed');
    expect((await accept(code, { password: 'short' })).status).toBe(400);
    await passwordsOff();
    // (That counts only while email works.)
    expect((await accept(code, { password: undefined })).code).toBe('password_needed');
    expect((await accept(code)).status).toBe(200);
  });
});

// ---------------------------------------------------------------------------- passwords off

describe('with passwords turned off', () => {
  beforeEach(async () => {
    await passwordsOff();
  });

  it('needs an address that is shown to be theirs, and takes no password', async () => {
    const { code } = await invited();
    expect((await look(code)).json).toMatchObject({ password: false, emailNeedsNoCode: false });
    expect(await accept(code)).toMatchObject({ status: 403, code: 'passwords_off' });
    expect((await accept(code, { password: undefined })).code).toBe('email_code_needed');
    const emailCode = await proof(code, QUEEQUEG);
    expect((await accept(code, { password: undefined, emailCode })).status).toBe(200);
    expect(await account()).toMatchObject({ confirmed: true });
    // There is a way in by email, and none by password once those are back on.
    await ctx.sql`delete from settings`;
    for (const password of ['', PASSWORD, 'null', 'undefined'])
      expect(
        (await call('POST', 'auth/login', { email: QUEEQUEG, password, kind: 'device' })).status,
      ).toBeGreaterThanOrEqual(400);
  });

  it('a mailed one is enough', async () => {
    await send({ name: 'Queequeg', email: QUEEQUEG, send: true });
    const code = linkOf(await mail.next(1)).split('#')[1]!;
    expect((await look(code)).json).toMatchObject({ password: false, emailNeedsNoCode: true });
    expect((await accept(code, { password: undefined })).status).toBe(200);
  });

  it('turned off in the moment someone accepts, nobody is left without a way in', async () => {
    for (let i = 0; i < 6; i++) {
      await ctx.sql`delete from settings`;
      const email = `q${i}@example.test`;
      const { code } = await invited({ email });
      const [joined, off] = await Promise.all([
        accept(code, { email }),
        call('PUT', 'auth/passwords', { on: false }, as()),
      ]);
      // Whichever came second saw the first.
      const both = [joined.status, off.status];
      expect(both).not.toEqual([200, 200]);
      expect(both).toContain(200);
      await ctx.sql`delete from users where email = ${email}`;
    }
  });
});

// ---------------------------------------------------------------------------- with only an invitation

describe('someone who only has an invitation', () => {
  it('sees nothing of the people or books here, and is nobody everywhere else', async () => {
    const { code } = await invited();
    const seen = [await look(code), await accept(code, { password: undefined })];
    for (const { text } of seen)
      for (const s of [MARK, owner.name, owner.email, owner.id, other.name, third.name, other.id])
        expect(text).not.toContain(s);

    const before = await everyRow();
    expect(routes.length).toBe(Object.keys(ROUTES).length);
    for (const r of routes) {
      const s = sampleOf(r, library, ownerToken);
      const plus = s.path.includes('?') ? '&' : '?';
      const nobody = await ask(r, s);
      expect(nobody.status, r.key).toBe(401);
      const wrong = await ask(r, s, { bearer: 'not-a-session' });
      expect(await ask(r, s, { bearer: code }), r.key).toEqual(wrong);
      for (const q of ['t', 'k']) {
        const url = (key: string) => `/api/v1${s.path}${plus}${q}=${key}`;
        const a = await ask(r, s, { url: url(encodeURIComponent(code)) });
        expect(a, `${r.key} ${q}`).toEqual(await ask(r, s, { url: url('nothing') }));
        expect(a.status).toBe(401);
      }
    }
    await expect(connectAs(code)).rejects.toThrow();
    expect(SAMPLED_TOOLS.length).toBeGreaterThan(20);
    expect(await everyRow()).toEqual(before);
  });
});
