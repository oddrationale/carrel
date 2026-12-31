/**
 * Every route and every agent tool, used by someone else than the owner of the library, and by nobody.
 * They may get nothing of the owner's, change nothing of it, and hear nothing about it.
 */
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vite-plus/test';
import { authMiddleware } from '../src/api/auth.js';
import type { AppEnv } from '../src/api/common.js';
import { needs, OWNER, OWNER_WRITE } from '../src/api/needs.js';
import { type LiveEvent } from '../src/lib/events.js';
import { RecentAddresses } from '../src/lib/recent-addresses.js';
import type { HttpError } from '../src/lib/http.js';
import {
  audienceOfBook,
  audienceOfDerived,
  audienceOfEdition,
  mayHear,
} from '../src/services/access.js';
import { backupFile, backupStatus, listBackups, requestBackup } from '../src/services/backups.js';
import { libraryHome, listBooks } from '../src/services/books.js';
import { listNeedsLook, listShelves } from '../src/services/catalog.js';
import { forPerson, type PersonCtx, type Role } from '../src/services/context.js';
import { getDerived } from '../src/services/derived.js';
import { invite, listInvitations, takeBackInvitation } from '../src/services/invitations.js';
import { runLibraryJob } from '../src/services/library-jobs.js';
import { bringBack, listPeople, removePerson, setAskCarrelAccess } from '../src/services/people.js';
import {
  deleteReport,
  listReports,
  reportScreenshot,
  setReportDone,
} from '../src/services/reports.js';
import { getProgress } from '../src/services/progress.js';
import { search } from '../src/services/search.js';
import { DEFAULT_SETTINGS, getSettings } from '../src/services/settings.js';
import { makeHelpCode, turnPasswordsOff } from '../src/services/sign-in.js';
import {
  addSource,
  browse,
  deleteSource,
  getSource,
  listSources,
  requestScan,
} from '../src/services/sources.js';
import { storageStatus } from '../src/services/storage.js';
import { getDeck, patchCard, reviewCard, undoReview } from '../src/services/study.js';
import { emptyTrash, trashBook } from '../src/services/trash.js';
import { signLink } from '../src/services/tokens.js';
import { getUpload } from '../src/services/uploads.js';
import { ROUTES, samplesOf } from './access-samples.js';
import {
  agentOf,
  agentSays,
  answers,
  app,
  ask,
  asOther,
  asOwner,
  asThird,
  connectAs,
  ctx,
  everything,
  expectNothingOf,
  ids,
  library,
  other,
  owner,
  ownerToken,
  reset,
  routes,
  sampleOf,
  settle,
  startWorld,
  stopWorld,
  third,
  tools,
  use,
  useAgreed,
  WHOSE,
} from './access-world.js';
import { addNarration, emptyLibrary, MARK, type FullLibrary } from './full-library.js';
import { IN_A_TEST, system, withAccess, type TestPerson } from './people.js';

beforeAll(() => startWorld('access'));
afterAll(stopWorld);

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
    await ctx.sql`update sessions set created_at = now() - interval '2 hours'`;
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
      for (const { r, s } of lists)
        out[s.path] = (await ask(r, s, { bearer: other.session })).text
          // When this session was last used is written a moment after its first use, whatever the library holds.
          .replace(/"lastUsedAt":"[^"]+"/g, '"lastUsedAt":"…"');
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

  it('checks links like any other, and takes no session in the address', async () => {
    const mine = await agentOf(other);
    const before = await everything();
    for (const r of routes) {
      const s = sampleOf(r);
      const plus = s.path.includes('?') ? '&' : '?';
      const inUrl = await ask(r, s, { url: `/api/v1${s.path}${plus}t=${other.session}` });
      expect(inUrl.status, r.key).toBe(401);
      const resource = s.path.split(/[/?]/)[2]!;
      // Uploads and the skills are links to no one thing.
      const anyOne = r.needs!.link === 'upload' || r.needs!.link === 'skills';
      const link = (token: string, purpose = r.needs!.link ?? 'file') =>
        `/api/v1${s.path}${plus}k=${signLink(ctx, token, purpose, anyOne ? '*' : resource).key}`;
      const theirs = await ask(r, s, { url: link(mine.id) });
      expect(answers(r.needs!.link ? s.other : 401), r.key).toContain(theirs.status);
      expectNothingOf(before, inUrl.text + theirs.text, r.key);
      if (!r.needs!.link) continue;
      const works = await ask(r, s, { url: link(ownerToken) });
      expect(answers(s.owner ?? 200), r.key).toContain(works.status);
      const wrong = r.needs!.link === 'file' ? 'content' : 'file';
      expect((await ask(r, s, { url: link(ownerToken, wrong) })).status, r.key).toBe(401);
      // One made for something else of the same kind.
      if (anyOne) continue;
      const elsewhere = `/api/v1${s.path}${plus}k=${signLink(ctx, ownerToken, r.needs!.link, library.other).key}`;
      expect((await ask(r, s, { url: elsewhere })).status, r.key).toBe(401);
    }
    expect(await everything()).toEqual(before);
  });

  it('works for the owner, and nobody else hears of it but when a book is shared', async () => {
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
    expect(heard.map((e) => (e.data as any).reason)).toEqual(['book_shared']);
    expect(own.length).toBeGreaterThan(20);
  });
});

// ---------------------------------------------------------------------------- agent tools

describe('every agent tool', () => {
  beforeEach(reset);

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
      for (const s of samplesOf(name, library)) {
        const a = await use(client, name, s.args);
        expect(a.isError, `${s.what}: ${a.text}`).toBe(s.other === 'error');
        expect(a.text, s.what).not.toContain('Something went wrong');
        expectNothingOf(before, a.text, s.what);
        if (needs.token === 'write') expect(await everything(), s.what).toEqual(before);
      }
    }
  });

  it('answers someone else as if the owner had no library: counts too', async () => {
    // (An upload link and a shelf are new each time.)
    const reads = (await tools())
      .flatMap((t) => samplesOf(t.name, library).map((s) => ({ ...t, ...s })))
      .filter((t) => t.needs.token === 'read' || t.other === 'nothing')
      .filter((t) => !['create_upload_link', 'add_to_shelf'].includes(t.name));
    expect(reads.length).toBeGreaterThan(10);
    const client = await connectAs(other.writeToken);
    const answers = async () => {
      const out: Record<string, string> = {};
      for (const t of reads) out[t.what] = (await use(client, t.name, t.args)).text;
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
      // (Every reset makes other uploads.)
      for (const i of samplesOf(name, library).keys()) {
        const s = samplesOf(name, library)[i]!;
        const a = await useAgreed(await connectAs(owner.writeToken), name, s.args);
        expect(a.isError, `${s.what}: ${a.text}`).toBe(s.own === 'error');
        if (needs.token !== 'read') await reset();
      }
    }
    await settle();
    for (const stop of stops) stop();
    // (But for the one time a book is shared with them.)
    expect(heard.map((e) => (e.data as any).reason)).toEqual(['book_shared']);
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
  'people.setAskCarrelAccess': (c) => {
    const agent = {
      members: true,
      url: 'https://example.test',
      api: 'https://example.test',
      secret: 'fake',
      key: 'fake',
      workspace: 'fake',
    };
    return setAskCarrelAccess({ ...c, config: { ...c.config, agent } }, ids.third, true);
  },
  'people.listPeople': (c) => listPeople(c),
  'people.removePerson': (c) => removePerson(c, ids.third),
  'people.bringBack': (c) => bringBack(c, ids.third),
  'sign-in.turnPasswordsOff': (c) =>
    turnPasswordsOff({
      ...c,
      config: {
        ...c.config,
        mail: {
          host: 'example.com',
          port: 465,
          from: { name: 'Carrel', address: 'books@example.com' },
        },
      },
    }),
  'sign-in.makeHelpCode': (c) => makeHelpCode(c, ids.third),
  'invitations.listInvitations': (c) => listInvitations(c),
  'invitations.invite': (c) => invite(c, { name: 'Queequeg', email: 'queequeg@example.test' }),
  'invitations.takeBackInvitation': (c, l) => takeBackInvitation(c, l.invitation),
  'sources.requestScan': (c) => requestScan(c),
  'storage.storageStatus': (c) => storageStatus(c),
  'backups.listBackups': (c) => listBackups(c),
  'backups.requestBackup': (c) => requestBackup(c),
  'backups.backupFile': (c, l) => backupFile(c, l.backup),
  'reports.listReports': (c) => listReports(c),
  'reports.setReportDone': (c, l) => setReportDone(c, l.report, true),
  'reports.deleteReport': (c, l) => deleteReport(c, l.report),
  'reports.reportScreenshot': (c, l) => reportScreenshot(c, l.report),
};

/** The route asks who runs the server, and so does the service. Each has to hold without the other. */
describe('what only the person who runs the server may do', () => {
  const ONLY = 'Only the admin can do this.';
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

    // Everyone has tried email, so only the role decides whether passwords may be turned off.
    await ctx.sql`update users set email_confirmed_at=now(), email_used_at=now()`;
    const before = await everything();
    for (const [name, use] of Object.entries(FOR_THE_SERVER))
      await expect(use(other.ctx, library), name).rejects.toThrow(ONLY);
    expect(await backupStatus(other.ctx, library.backup)).toBeNull();
    expect(await everything()).toEqual(before);
    for (const [name, use] of Object.entries(FOR_THE_SERVER)) {
      if (name === 'sign-in.turnPasswordsOff')
        await ctx.sql`update users set email_confirmed_at=now(), email_used_at=now()`;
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
    bare.use(authMiddleware(ctx, new RecentAddresses()));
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
    const as = (id: string, role: Role) => forPerson(ctx, { id, role }, IN_A_TEST);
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
    await expect(getDerived(pretender, library.notes)).rejects.toThrow('Item not found');
    await expect(getDeck(pretender, library.deck)).rejects.toThrow('not found');
    await expect(patchCard(pretender, library.card, {})).rejects.toThrow('not found');
    await expect(reviewCard(pretender, library.card, 'good', 1)).rejects.toThrow('not found');
    const undo = { reviewId: randomUUID(), cardId: library.card };
    await expect(undoReview(pretender, undo)).rejects.toThrow('not found');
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
    await expect(getUpload(other.ctx, library.audio)).rejects.toThrow('Upload not found');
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
    expect(done!.error).toContain('Upload not found');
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
  async function whoSees({ hidden = false } = {}): Promise<string[]> {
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
      for (const [i, a] of passing.entries())
        // (Who hid it still finds it at the book, to undo that, but not by searching.)
        expect(mentions.test(a.text), `${name}: ${a.text}`).toBe(
          sees && !(hidden && name === 'owner' && i === 2),
        );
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
    expect(await whoSees({ hidden: true })).toEqual(['owner', 'adder']);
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

    // (access-added.test.ts has them make it a book of its own.)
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
