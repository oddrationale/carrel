/**
 * Removing someone and bringing them back, the ways back in for a member, codes for another device, and what
 * turning passwords off says about the others. (What is deleted in the end: leaving.test.ts.)
 */
import { existsSync, readdirSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { createApp } from '../src/api/app.js';
import { hashPassword, hashToken } from '../src/lib/auth.js';
import { runLibraryJob } from '../src/services/library-jobs.js';
import { bringBack, removePerson } from '../src/services/people.js';
import { makeRecoveryCode } from '../src/services/sign-in.js';
import { emptyOldTrash } from '../src/services/trash.js';
import { createAccessToken, signLink } from '../src/services/tokens.js';
import { uploadDirOf } from '../src/services/uploads.js';
import { runScan } from '../src/worker/index.js';
import {
  ask,
  connectAs,
  ctx,
  everyRow,
  hearing,
  library,
  other,
  otherLibrary,
  owner,
  resetWithThree,
  routes,
  sampleOf,
  startWorld,
  stopWorld,
  third,
  tokenOf,
} from './access-world.js';
import { codeOf, FakeMail, headerOf, textOf } from './fake-mail.js';
import { system, withAccess, type TestPerson } from './people.js';
import { allSent } from './sent-later.js';

vi.mock('../src/api/send-mail.js', async (real) =>
  (await import('./sent-later.js')).tracked(await real()),
);

const PASSWORD = 'the-old-password';
const PASSWORD_HASH = hashPassword(PASSWORD);
const ORIGIN = 'https://books.example.com';
const mail = new FakeMail();
let c: typeof ctx;
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  await Promise.all([startWorld('people'), mail.start()]);
});
afterAll(async () => {
  mail.stop();
  await stopWorld();
});
beforeEach(async () => {
  vi.restoreAllMocks();
  await resetWithThree();
  await allSent();
  mail.reset();
  await ctx.sql`delete from settings`;
  await ctx.sql`update users set password_hash = ${await PASSWORD_HASH}, email = lower(name) || '@example.test',
    email_confirmed_at = now(), email_used_at = now()`;
  // Emails go at once, instead of a moment later.
  vi.spyOn(Math, 'random').mockReturnValue(0);
  for (const to of [process.stdout, process.stderr])
    vi.spyOn(to, 'write').mockImplementation(() => true);
  for (const to of ['log', 'warn', 'error'] as const)
    vi.spyOn(console, to).mockImplementation(() => {});
  server();
});

/** The same server, started again: limits at zero, and a list of open streams of its own. */
function server(config: Partial<typeof ctx.config> = {}) {
  c = {
    ...ctx,
    streams: undefined,
    config: { ...ctx.config, publicUrl: ORIGIN, mail: mail.config({ timeoutMs: 500 }), ...config },
  } as unknown as typeof ctx;
  app = createApp(c);
}

let place = 0;
async function call(method: string, url: string, body?: unknown, bearer?: string) {
  const res = await app.request(
    url.startsWith('/') ? url : `/api/v1/${url}`,
    {
      method,
      headers: {
        ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    { incoming: { socket: { remoteAddress: `10.2.${place >> 8}.${place++ & 255}` } } },
  );
  const text = await res.text();
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { status: res.status, code: json?.error?.code as string | undefined, json, text };
}
const asOwner = (method: string, url: string, body?: unknown) =>
  call(method, url, body, owner.session);
const remove = async (p: TestPerson) => {
  const r = await asOwner('DELETE', `people/${p.id}`);
  expect(r.status, r.text).toBe(200);
};
const back = (p: TestPerson) => asOwner('POST', `people/${p.id}/restore`);
const removedFor = (days: number, p = other) =>
  ctx.sql`update users set removed_at = now() - make_interval(days => ${days}) where id = ${p.id}`;
const login = (email: string, password = PASSWORD) =>
  call('POST', 'auth/login', { email, password, kind: 'device' });
const useCode = (code: string, more: object = {}) =>
  call('POST', 'auth/code', { code, kind: 'device', ...more });
const listed = async (p: TestPerson) =>
  (await asOwner('GET', 'people')).json.people.find((u: any) => u.id === p.id);
const quiet = () => new Promise((r) => setTimeout(r, 200));

// ---------------------------------------------------------------------------- the list

describe('the people on the server', () => {
  it('are listed for whoever runs it: who, when last here, and how much of the disk', async () => {
    await ctx.sql`update users set email_confirmed_at = null where id = ${third.id}`;
    await ctx.sql`delete from sessions where user_id = ${third.id}`;
    await remove(other);
    const { people, invitations, canSend } = (await asOwner('GET', 'people')).json;
    expect(people.map((p: any) => [p.name, p.role, p.emailConfirmed, !!p.lastSeenAt])).toEqual([
      ['Ishmael', 'owner', true, true],
      ['Daggoo', 'member', false, false],
      ['Pip', 'member', true, false],
    ]);
    expect(canSend).toBe(true);
    expect(invitations).toHaveLength(3);
    const [size] = await ctx.sql<{ n: number }[]>`
      select sum(f.size_bytes)::float8 as n from files f join editions e on e.id = f.edition_id
      join books b on b.id = e.book_id where b.owner_id = ${other.id}`;
    const pip = people[2];
    expect(size!.n).toBeGreaterThan(0);
    expect(pip.sizeBytes).toBe(size!.n);
    const kept = Date.parse(pip.keptUntil) - Date.parse(pip.removedAt);
    expect(kept).toBe(30 * 86_400_000);
    // Sizes, and nothing of what they have.
    expect(JSON.stringify(people)).not.toContain(otherLibrary.mark);
  });
});

// ---------------------------------------------------------------------------- removing

describe('someone who is removed', () => {
  it('is nobody at once: no route, token, link or agent tells them from a stranger', async () => {
    // Every way in there is, made before.
    const link = async (token: string, purpose: 'file' | 'upload', what: string) =>
      signLink(c, token, purpose, what).key;
    const token = await tokenOf(other);
    const fileLink = (
      await call('POST', `files/${otherLibrary.ebookFile}/link`, undefined, other.session)
    ).json.url as string;
    const agentLink = await link(token, 'file', otherLibrary.ebookFile);
    const uploadLink = await link(token, 'upload', '*');
    const recovery = await makeRecoveryCode(system(c), other.id);
    const device = (await call('POST', 'auth/device-code', undefined, other.session)).json.code;
    const asked = (await call('POST', 'auth/login/email', { email: other.email })).json.request;
    const mailed = codeOf(await mail.next(1));
    const change = await call('POST', 'auth/email', { email: 'new@example.test' }, other.session);
    expect(change.status).toBe(200);
    expect((await call('GET', fileLink.replace(ORIGIN, ''))).status).toBe(200);

    await ctx.sql`insert into oauth_codes
      (code_hash, user_id, client_id, client_name, redirect_uri, code_challenge, scope, expires_at) values
      ('theirs', ${other.id}, 'https://agent.example', 'Agent', 'https://agent.example/back', 'x', 'read', now() + interval '5 minutes')`;

    await remove(other);
    for (const t of ['sessions', 'access_tokens', 'oauth_codes', 'sign_in_codes'])
      expect(
        [...(await ctx.sql`select 1 from ${ctx.sql(t)} where user_id = ${other.id}`)],
        t,
      ).toEqual([]);
    const before = await everyRow();
    for (const r of routes) {
      const s = sampleOf(r, otherLibrary, token);
      for (const [mine, nonsense] of [
        [other.session, 'not-a-session'],
        [other.readToken, 'crl_nothing'],
        [other.writeToken, 'crl_nothing'],
      ] as const) {
        const as = (bearer: string) => call(r.method, s.path.slice(1), s.body, bearer);
        const a = await as(mine);
        expect(a.status, r.key).toBe(401);
        expect(a, r.key).toEqual(await as(nonsense));
      }
      const plus = s.path.includes('?') ? '&' : '?';
      const a = await ask(r, s, { url: `/api/v1${s.path}${plus}t=${other.session}` });
      expect(a, r.key).toEqual(await ask(r, s, { url: `/api/v1${s.path}${plus}t=nothing` }));
    }
    const stale = `/api/v1/files/${otherLibrary.ebookFile}?k=`;
    const stranger = await call('GET', `${stale}nothing`);
    for (const url of [fileLink.replace(ORIGIN, ''), stale + agentLink])
      expect(await call('GET', url)).toEqual(stranger);
    expect((await call('POST', `uploads?name=a.txt&k=${uploadLink}`, 'x')).status).toBe(401);
    await expect(connectAs(other.writeToken)).rejects.toThrow();

    const noPassword = await login('nobody@example.test');
    expect(await login(other.email)).toEqual(noPassword);
    for (const code of [recovery, device])
      expect(await useCode(code)).toEqual(await useCode('ABCD-EFGH-JKMN'));
    expect(
      (
        await call('POST', 'auth/login/email/code', {
          request: asked,
          code: mailed,
          kind: 'device',
        })
      ).status,
    ).toBe(400);
    expect(await everyRow()).toEqual(before);

    // Asking for an email answers as ever, and none goes out.
    mail.reset();
    expect((await call('POST', 'auth/login/email', { email: other.email })).status).toBe(200);
    await quiet();
    expect(mail.received).toEqual([]);
  });

  it('gets no session, token or code made in the same moment', async () => {
    for (let i = 0; i < 5; i++) {
      await back(other);
      const p = await withAccess(c, other.id);
      const code = await makeRecoveryCode(system(c), other.id);
      await Promise.all([
        login(other.email),
        useCode(code),
        call('POST', 'access-tokens', { name: 'Quick', scope: 'write' }, p.session),
        call('POST', 'auth/device-code', undefined, p.session),
        createAccessToken(p.ctx, { name: 'Quicker', scope: 'write' }).catch(() => {}),
        asOwner('DELETE', `people/${other.id}`),
      ]);
      const left = await ctx.sql`
        select 'session' as what from sessions where user_id = ${other.id}
        union all select 'token' from access_tokens where user_id = ${other.id}`;
      expect([...left]).toEqual([]);
      // (A code that was made meanwhile isn't good for anything.)
      const codes = await ctx.sql`select id from sign_in_codes where user_id = ${other.id}`;
      expect(codes.length).toBeLessThanOrEqual(1);
    }
  });

  it('is cut off from what is being sent and received', async () => {
    const open = (url: string, bearer: string) =>
      app.request(`/api/v1/${url}`, { headers: { authorization: `Bearer ${bearer}` } });
    const events = (await open('events', other.session)).body!.getReader();
    const kept = (await open('events', third.session)).body!.getReader();
    await Promise.all([events.read(), kept.read()]);
    // Listening, and an agent of theirs downloading.
    const listening = await open(`files/${otherLibrary.ebookFile}`, other.session);
    const agent = await open(`files/${otherLibrary.ebookFile}`, other.readToken);
    let more!: ReadableStreamDefaultController<Uint8Array>;
    const sent = app.request('/api/v1/uploads?name=a.epub', {
      method: 'POST',
      headers: { authorization: `Bearer ${other.session}` },
      body: new ReadableStream<Uint8Array>({ start: (to) => void (more = to) }),
      duplex: 'half',
    } as RequestInit);
    more.enqueue(Buffer.from('the first half'));
    await vi.waitFor(() => expect(c.streams!.size).toBe(5));
    const next = expect(events.read()).rejects.toThrow('has ended');
    // Without waiting for the next look, which is every five seconds.
    await remove(other);
    expect(c.streams!.size).toBe(1);
    await next;
    for (const r of [listening, agent]) await expect(r.arrayBuffer()).rejects.toThrow('has ended');
    expect((await sent).status).toBe(400);
    expect(c.streams!.size).toBe(1);
    await kept.cancel();
    const dir = uploadDirOf(c);
    expect(existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.partial')) : []).toEqual(
      [],
    );
  });

  it('has no more jobs waiting; one that had started adds to their own library, which is kept', async () => {
    const job = async (status: string, upload: string) => {
      const work = {
        op: 'add_book',
        req: { files: [upload], provenance: { madeBy: 'owner' }, label: 'Theirs' },
      };
      const [j] = await ctx.sql<{ id: string }[]>`
        insert into jobs (kind, status, label, payload, user_id) values ('import', ${status}, 'Adding',
          ${ctx.sql.json({ work } as never)}, ${other.id}) returning id`;
      return j!.id;
    };
    const waiting = await job('queued', otherLibrary.audio);
    const mine = await ctx.sql`select id, status from jobs where user_id = ${owner.id} order by id`;
    await remove(other);
    const status = async (id: string) =>
      (await ctx.sql`select status from jobs where id = ${id}`)[0]!.status;
    expect(await status(waiting)).toBe('cancelled');
    await runLibraryJob(system(c), waiting);
    expect(await status(waiting)).toBe('cancelled');
    expect([
      ...(await ctx.sql`select id, status from jobs where user_id = ${owner.id} order by id`),
    ]).toEqual([...mine]);
    // One that a stopped worker takes up again doesn't run for them.
    const late = await job('queued', otherLibrary.audio);
    const books = await ctx.sql`select id from books order by id`;
    await runLibraryJob(system(c), late);
    expect(await status(late)).toBe('failed');
    expect([...(await ctx.sql`select id from books order by id`)]).toEqual([...books]);
  });

  it('leaves everyone else as they were, and only the server’s owner hears of it', async () => {
    const rest = async () => ({
      third: await Promise.all(
        ['library/home', 'books', 'decks', 'study/stats', 'jobs', 'trash'].map(
          async (u) => (await call('GET', u, undefined, third.session)).text,
        ),
      ),
      owner: (await asOwner('GET', 'library/home')).text,
    });
    const before = await rest();
    const heard = await hearing('other', (during) =>
      during(() => removePerson(owner.ctx, other.id)),
    );
    expect(await rest()).toEqual(before);
    expect(heard.owner).toEqual([{ type: 'library', data: { reason: 'sources' } }]);
    expect([...heard.other, ...heard.third]).toEqual([]);
  });

  it('can’t be whoever runs the server, whoever asks, nor someone who isn’t here', async () => {
    expect(await asOwner('DELETE', `people/${owner.id}`)).toMatchObject({
      status: 409,
      code: 'runs_server',
    });
    expect((await asOwner('GET', 'me')).status).toBe(200);
    const nobody = '00000000-0000-4000-8000-000000000000';
    expect((await asOwner('DELETE', `people/${nobody}`)).status).toBe(404);
    expect((await asOwner('POST', `people/${nobody}/restore`)).status).toBe(404);
    expect((await asOwner('POST', `people/${nobody}/sign-in-link`)).status).toBe(404);
    // Members can't, not even themselves, and neither can agents of the owner.
    for (const id of [other.id, third.id, owner.id])
      expect((await call('DELETE', `people/${id}`, undefined, other.session)).status).toBe(403);
    expect((await call('DELETE', `people/${other.id}`, undefined, owner.writeToken)).status).toBe(
      403,
    );
  });

  it('stays removed since the first time, however often it’s asked', async () => {
    await remove(other);
    await removedFor(12);
    const before = await listed(other);
    await remove(other);
    expect(await listed(other)).toEqual(before);
  });

  it('gets no sign-in link until they are back', async () => {
    await remove(other);
    expect((await asOwner('POST', `people/${other.id}/sign-in-link`)).status).toBe(404);
  });
});

// ---------------------------------------------------------------------------- deleting one's own account

describe('deleting one’s own account', () => {
  const leave = (bearer: string) => call('DELETE', 'me', undefined, bearer);

  it('is the same as being removed: signed out everywhere, all kept, and the admin can restore it', async () => {
    const elsewhere = await withAccess(c, other.id);
    const before = await kept();
    expect((await leave(other.session)).status).toBe(200);
    for (const p of [other, elsewhere])
      for (const bearer of [p.session, p.readToken, p.writeToken])
        expect((await call('GET', 'books', undefined, bearer)).status).toBe(401);
    expect((await login(other.email)).status).toBe(401);
    // Nothing of anyone's has changed, and the others are still signed in.
    expect(await kept()).toEqual(before);
    for (const p of [owner, third])
      expect((await call('GET', 'me', undefined, p.session)).status).toBe(200);

    expect(await listed(other)).toHaveProperty('keptUntil');
    expect((await back(other)).status).toBe(200);
    expect((await login(other.email)).status).toBe(200);
    expect(await listed(other)).not.toHaveProperty('removedAt');
  });

  it('is not for the admin, agents, or a device that was signed in long ago', async () => {
    // An OAuth connection, and Ask Carrel, turned on.
    await ctx.sql`insert into oauth_tokens (token_hash, connection_id, kind, expires_at)
      values (${hashToken('crl_oauth')}, ${await tokenOf(other)}, 'access', now() + interval '1 hour')`;
    const at = 'https://example.test';
    server({
      agent: { members: true, url: at, api: at, secret: 'fake', key: 'fake', workspace: 'fake' },
    });
    await ctx.sql`update users set ask_carrel_allowed = true where id = ${other.id}`;
    const own = await createAccessToken(
      { ...other.ctx, config: c.config },
      { name: 'Ask Carrel', scope: 'write' },
      { ownAgent: true },
    );
    const before = await kept();
    expect(await leave(owner.session)).toMatchObject({ status: 409, code: 'runs_server' });
    for (const token of [other.readToken, other.writeToken, own.token, owner.writeToken])
      expect((await leave(token)).status).toBe(403);
    expect((await leave('crl_oauth')).status).toBe(401);
    await ctx.sql`update sessions set created_at = now() - interval '61 minutes'`;
    expect(await leave(other.session)).toMatchObject({ status: 403, code: 'sign_in_again' });
    expect(await kept()).toEqual(before);
    for (const p of [owner, other])
      expect((await call('GET', 'me', undefined, p.session)).status).toBe(200);
  });
});

// ---------------------------------------------------------------------------- what waits

describe('while someone is removed', () => {
  it('their trash isn’t emptied, and their folders aren’t scanned', async () => {
    await ctx.sql`update books set deleted_at = now() - interval '29 days' where deleted_at is not null`;
    await remove(other);
    // Ten days later.
    const later = new Date(Date.now() + 10 * 86_400_000);
    expect(await emptyOldTrash(system(c), later)).toBe(2);
    const trash = await ctx.sql`select owner_id from books where deleted_at is not null`;
    expect(trash.map((b) => b.owner_id)).toEqual([other.id]);

    const sources = (await asOwner('GET', 'sources')).json;
    const theirs = sources.find((s: any) => s.id === otherLibrary.source);
    expect(theirs.person).toEqual({ id: other.id, name: other.name, removed: true });
    expect(await asOwner('POST', 'sources/scan', { sourceId: theirs.id })).toMatchObject({
      status: 409,
      code: 'person_removed',
    });
    const status = async (id: string) =>
      (await ctx.sql`select last_scan_at from sources where id = ${id}`)[0]!.last_scan_at;
    await ctx.sql`update sources set last_scan_at = null`;
    await runScan(system(c), null, null);
    expect(await status(library.source)).not.toBeNull();
    expect(await status(otherLibrary.source)).toBeNull();
  });
});

// ---------------------------------------------------------------------------- bringing back

/** Everything of everyone's, without what ending the sign-ins and stopping what waits changes. */
async function kept(): Promise<Record<string, any>> {
  const {
    sessions: _s,
    access_tokens: _a,
    sign_in_codes: _c,
    users,
    jobs,
    token_activity,
    ...rest
  } = await everyRow();
  const theirs = (rows: string, change: (r: any) => object) =>
    JSON.parse(rows).map((r: any) => (r.user_id === other.id ? { ...r, ...change(r) } : r));
  return {
    ...rest,
    users: users!.replace(/"removed_at":"[^"]+"/g, '"removed_at":null'),
    // What their agents did stays on record, with the agent's name.
    token_activity: theirs(token_activity!, () => ({ token_id: null })),
    jobs: theirs(jobs!, (j) =>
      ['queued', 'cancelled'].includes(j.status) ? { status: 'stopped', finished_at: null } : {},
    ),
  };
}

describe('bringing someone back', () => {
  it('on the last day, everything is as it was, and they sign in again', async () => {
    const before = await kept();
    await remove(other);
    expect(await kept()).toEqual(before);
    await ctx.sql`update users set removed_at = now() - interval '29 days 23 hours' where id = ${other.id}`;
    expect((await back(other)).status).toBe(200);
    const { books: was, ...rest } = before;
    const { books: is, ...restNow } = await kept();
    expect(restNow).toEqual(rest);
    // Only the trash has moved on, by as long as they were away: it has as many days left as it had. (That is another
    // time in the trash, so it counts as one: `access_version`.)
    const day = (rows: string) =>
      JSON.parse(rows).map((b: any) => ({
        ...b,
        deleted_at: b.deleted_at && b.owner_id !== other.id ? b.deleted_at : !!b.deleted_at,
        access_version: b.id === otherLibrary.trashed ? null : b.access_version,
      }));
    expect(day(is!)).toEqual(day(was!));
    const at = (rows: string) =>
      Date.parse(JSON.parse(rows).find((b: any) => b.id === otherLibrary.trashed).deleted_at);
    expect(Math.round((at(is!) - at(was!)) / 3_600_000)).toBe(29 * 24 + 23);

    expect(await listed(other)).not.toHaveProperty('removedAt');
    // The old sign-ins stay ended.
    expect((await call('GET', 'me', undefined, other.session)).status).toBe(401);
    expect((await call('GET', 'me', undefined, other.writeToken)).status).toBe(401);
    const r = await login(other.email);
    expect(r.status).toBe(200);
    expect((await call('GET', `books/${otherLibrary.book}`, undefined, r.json.token)).status).toBe(
      200,
    );
    expect((await call('GET', 'trash', undefined, r.json.token)).json.items).toHaveLength(1);
  });

  it('asked twice at once, the trash moves on once', async () => {
    const deleted = async () =>
      (
        await ctx.sql`select deleted_at from books where id = ${otherLibrary.trashed}`
      )[0]!.deleted_at.getTime();
    const was = await deleted();
    await removedFor(10);
    const all = await Promise.all([1, 2, 3, 4].map(() => back(other)));
    expect(all.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    expect(Math.round(((await deleted()) - was) / 86_400_000)).toBe(10);
  });

  it('nothing that got in while they were away comes to life', async () => {
    const p = await withAccess(c, other.id);
    const code = await makeRecoveryCode(system(c), other.id);
    const { key } = signLink(c, await tokenOf(other), 'file', otherLibrary.ebookFile);
    const url = `/api/v1/files/${otherLibrary.ebookFile}?k=${key}`;
    expect((await call('GET', url)).status).toBe(200);
    await removedFor(1);
    // Nor does it work until then.
    for (const bearer of [p.session, p.readToken, p.writeToken])
      expect((await call('GET', 'books', undefined, bearer)).status).toBe(401);
    expect((await call('GET', url)).status).toBe(401);
    expect((await useCode(code)).status).toBe(400);
    expect((await back(other)).status).toBe(200);
    for (const key of [p.session, p.writeToken])
      expect((await call('GET', 'me', undefined, key)).status).toBe(401);
  });

  it('after thirty days it’s too late', async () => {
    await remove(other);
    await ctx.sql`update users set removed_at = now() - interval '30 days 1 second' where id = ${other.id}`;
    const before = await everyRow();
    expect(await back(other)).toMatchObject({ status: 409, code: 'too_late' });
    expect(await everyRow()).toEqual(before);
  });

  it('someone who isn’t removed changes nothing: they stay signed in', async () => {
    expect((await back(other)).status).toBe(200);
    expect((await call('GET', 'me', undefined, other.session)).status).toBe(200);
  });

  it('is for whoever runs the server', async () => {
    await remove(other);
    await expect(bringBack(third.ctx, other.id)).rejects.toThrow('Only the admin');
    expect(
      (await call('POST', `people/${other.id}/restore`, undefined, third.session)).status,
    ).toBe(403);
  });
});

// ---------------------------------------------------------------------------- a way back in

describe('a sign-in link for someone else', () => {
  const make = async (p = other) => {
    const r = await asOwner('POST', `people/${p.id}/sign-in-link`);
    expect(r.status, r.text).toBe(200);
    return r.json as { code: string; link: string; expiresAt: string };
  };
  const told = async (session: string) =>
    (await call('GET', 'me', undefined, session)).json.helpedAt;

  it('is never a recovery code for the owner, whatever the case of the id', async () => {
    expect((await asOwner('POST', `people/${owner.id.toUpperCase()}/sign-in-link`)).status).toBe(
      400,
    );
    expect(await told(owner.session)).toBeUndefined();
  });

  it('works for a day, once, and can come with a new password', async () => {
    const { code, link, expiresAt } = await make();
    expect(link).toBe(`${ORIGIN}/code#${code}`);
    const hours = (Date.parse(expiresAt) - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(23.9);
    expect(hours).toBeLessThanOrEqual(24);
    const r = await useCode(code, { newPassword: 'a-new-password' });
    expect(r.json.user).toMatchObject({ id: other.id, role: 'member' });
    expect((await useCode(code)).code).toBe('bad_code');
    expect((await login(other.email, 'a-new-password')).status).toBe(200);
  });

  it('is told to its person: on every device until read there, and by email', async () => {
    const [phone, laptop] = [other.session, (await login(other.email)).json.token];
    expect(await told(phone)).toBeUndefined();
    await make();
    const got = await mail.next(1);
    expect(got.to).toEqual([other.email]);
    expect(headerOf(got, 'Subject')).toBe('New sign-in link for your Carrel account');
    // (With no way in, or the link would be anyone's who reads their email.)
    expect(textOf(got)).not.toMatch(/https?:|[0-9A-Z]{4}-[0-9A-Z]{4}/);
    expect(Date.parse(await told(phone))).toBeGreaterThan(Date.now() - 10_000);
    expect((await call('POST', 'auth/help-seen', undefined, phone)).status).toBe(200);
    expect(await told(phone)).toBeUndefined();
    // Whoever used the link can't put it away for the others.
    expect(await told(laptop)).toBeDefined();
    // Another one is told again.
    await make();
    expect(await told(phone)).toBeDefined();
    // Nobody else is told.
    for (const p of [owner, third]) expect(await told(p.session)).toBeUndefined();
  });

  it('is told at once where Carrel is open, and nowhere else', async () => {
    const heard: Record<string, string> = {};
    const readers = await Promise.all(
      [owner, other, third].map(async (p) => {
        const r = (
          await app.request('/api/v1/events', { headers: { authorization: `Bearer ${p.session}` } })
        ).body!.getReader();
        await r.read();
        heard[p.id] = '';
        void (async () => {
          for (let at = await r.read(); !at.done; at = await r.read())
            heard[p.id] += Buffer.from(at.value).toString();
        })().catch(() => {});
        return r;
      }),
    );
    await make();
    await vi.waitFor(() => expect(heard[other.id]).toContain('"helped"'));
    for (const p of [owner, third]) expect(heard[p.id]).not.toContain('helped');
    await Promise.all(readers.map((r) => r.cancel()));
  });

  it('is told on a device that signs in later, for thirty days', async () => {
    const { code } = await make();
    const { token } = (await useCode(code)).json;
    expect(await told(token)).toBeDefined();
    await ctx.sql`update users set helped_at = now() - interval '29 days' where id = ${other.id}`;
    expect(await told((await login(other.email)).json.token)).toBeDefined();
    await ctx.sql`update users set helped_at = now() - interval '31 days' where id = ${other.id}`;
    expect(await told(token)).toBeUndefined();
  });

  it('is told in Carrel also when there is no confirmed address, or no email', async () => {
    await ctx.sql`update users set email_confirmed_at = null where id = ${other.id}`;
    await make();
    await quiet();
    expect(mail.received).toEqual([]);
    expect(await told(other.session)).toBeDefined();
    server({ mail: undefined });
    await make(third);
    expect(await told(third.session)).toBeDefined();
  });

  it('isn’t for oneself, nor for members to make', async () => {
    expect((await asOwner('POST', `people/${owner.id}/sign-in-link`)).status).toBe(400);
    for (const p of [owner, third, other])
      expect(
        (await call('POST', `people/${p.id}/sign-in-link`, undefined, other.session)).status,
      ).toBe(403);
    expect(await told(owner.session)).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------- another device of one's own

describe('a code for another device', () => {
  const make = async (session: string) =>
    (await call('POST', 'auth/device-code', undefined, session)).json;

  it('signs it in, once, for fifteen minutes', async () => {
    const { code, link, expiresAt } = await make(other.session);
    expect(link).toBe(`${ORIGIN}/code#${code}`);
    expect((Date.parse(expiresAt) - Date.now()) / 60_000).toBeGreaterThan(14.9);
    expect((Date.parse(expiresAt) - Date.now()) / 60_000).toBeLessThanOrEqual(15);
    const r = await useCode(code);
    expect(r.json.user.id).toBe(other.id);
    expect((await useCode(code)).code).toBe('bad_code');
    // The next one replaces the one before.
    const [a, b] = [await make(other.session), await make(other.session)];
    expect((await useCode(a.code)).code).toBe('bad_code');
    expect((await useCode(b.code)).status).toBe(200);
  });

  it('ends if the original session expires before it is used, even before pruning', async () => {
    const lastUsed = (days: number) =>
      ctx.sql`update sessions set last_seen_at = now() - make_interval(days => ${days}) where user_id = ${other.id}`;
    await lastUsed(1);
    const { code } = await make(other.session);
    // (Using a session renews it a moment after the answer. That mustn't come after what is set here.)
    await vi.waitFor(async () => {
      const renewed = await ctx.sql`select 1 from sessions
        where user_id = ${other.id} and last_seen_at > now() - interval '1 hour'`;
      expect(renewed).toHaveLength(1);
    });
    await lastUsed(91);
    expect((await useCode(code)).code).toBe('bad_code');
  });

  it('ends with the device that made it, and isn’t for agents', async () => {
    const { token } = (await login(other.email)).json;
    const { code } = await make(token);
    await call('POST', 'auth/logout', undefined, token);
    expect((await useCode(code)).code).toBe('bad_code');
    expect((await call('POST', 'auth/device-code', undefined, other.writeToken)).status).toBe(403);
  });

  it('is no way to a new password, or past showing who one is', async () => {
    const { code } = await make(other.session);
    expect((await useCode(code, { newPassword: 'a-new-password' })).code).toBe('no_new_password');
    expect((await login(other.email)).status).toBe(200);
    // Changing the address needs a sign-in from the last hour. A device signed in long ago can't get one this way.
    const change = (session: string) =>
      call('POST', 'auth/email', { email: 'new@example.test' }, session);
    await ctx.sql`update sessions set created_at = now() - interval '2 hours' where user_id = ${other.id}`;
    const { token } = (await useCode((await make(other.session)).code)).json;
    expect((await change(token)).code).toBe('sign_in_again');
    const again = (await useCode((await make(token)).code)).json.token;
    expect((await change(again)).code).toBe('sign_in_again');
    expect((await change((await login(other.email)).json.token)).status).toBe(200);
  });
});

// ---------------------------------------------------------------------------- passwords off

describe('turning passwords off, with others here', () => {
  const off = (leaveOut?: string[]) =>
    asOwner('PUT', 'auth/passwords', { on: false, ...(leaveOut ? { leaveOut } : {}) });

  it('names who couldn’t sign in any more, and does it once they are known', async () => {
    await ctx.sql`update users set email_confirmed_at = null where id <> ${owner.id}`;
    const r = await off();
    expect(r).toMatchObject({ status: 409, code: 'people_left_out' });
    expect(r.text).toContain('Pip, Daggoo');
    expect(await off([other.id])).toMatchObject({ code: 'people_left_out' });
    expect((await login(third.email)).status).toBe(200);
    expect((await off([other.id, third.id])).status).toBe(200);
    expect((await login(third.email)).status).toBe(403);
    // Whoever is left out gets in with a link from the owner.
    const { code } = (await asOwner('POST', `people/${third.id}/sign-in-link`)).json;
    expect((await useCode(code)).status).toBe(200);
  });

  it('asks nothing when everyone has a way in, or is removed', async () => {
    await ctx.sql`update users set email_confirmed_at = null where id = ${other.id}`;
    await remove(other);
    expect((await off()).status).toBe(200);
  });
});
