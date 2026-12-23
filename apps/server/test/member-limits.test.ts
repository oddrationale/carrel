/**
 * Adding books from the browser, and what keeps one member from filling the disk or keeping the worker busy for
 * everyone: how much of theirs can wait, a disk that is nearly full, and whose turn it is.
 */
import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vite-plus/test';
import { MOST_WAITING, resumeLibraryJobs, startLibraryJob } from '../src/services/library-jobs.js';
import { LIMITS, uploadDirOf } from '../src/services/uploads.js';
import {
  app,
  asOther,
  asOwner,
  asThird,
  ctx,
  other,
  owner,
  reset,
  sendEpub,
  startWorld,
  stopWorld,
  third,
} from './access-world.js';
import { epub } from './make-epub.js';
import { system, type TestPerson } from './people.js';

beforeAll(() => startWorld('member_limits'));
afterAll(stopWorld);
beforeEach(reset);
const usual = { ...LIMITS };
afterEach(() => {
  Object.assign(LIMITS, usual);
  vi.restoreAllMocks();
});

type As = typeof asOther;
const upload = (as: As, bytes: number, name = 'a.epub') =>
  as('POST', `/uploads?name=${name}`, Buffer.alloc(bytes, 1)) as Promise<{ id: string }>;
const codeOf = (p: Promise<unknown>) =>
  p.then(
    () => 'fine',
    (e: Error) => `${e.message.slice(0, 3)} ${JSON.parse(e.message.slice(4)).error.code}`,
  );
const onDisk = () => readdirSync(uploadDirOf(ctx)).filter((f) => !f.endsWith('.json')).length;

describe('adding a book', () => {
  it('puts it in the library of whoever sends it, and joins one of theirs it belongs to', async () => {
    const files = [await sendEpub(asOther, 'The Sea')];
    const { book } = await asOther('POST', '/books', { files });
    expect(book).toEqual({ id: expect.any(String), title: 'The Sea', joined: false });
    const [b] = await ctx.sql`select owner_id from books where id = ${book.id}`;
    expect(b!.owner_id).toBe(other.id);
    await expect(asOwner('GET', `/books/${book.id}`)).rejects.toThrow('404');
    // A second format of it.
    const again = epub('The Sea', 'Pip', ['Mine, the second printing.']);
    const id = (await asOther('POST', '/uploads?name=again.epub', again)).id;
    const second = await asOther('POST', '/books', { files: [id] });
    expect(second.book).toEqual({ id: book.id, title: 'The Sea', joined: true });
  });

  it('says so when they have it, or have it in the trash; that someone else has it is nobody’s news', async () => {
    const send = async (as: As) => as('POST', '/books', { files: [await sendEpub(as, 'The Sea')] });
    const { book } = await send(asOther);
    expect(await codeOf(send(asOther))).toBe('409 duplicate');
    expect((await send(asOwner)).book.joined).toBe(false);
    await asOther('DELETE', `/books/${book.id}`);
    expect(await codeOf(send(asOther))).toBe('409 in_trash');
  });

  it('takes only what they sent themselves', async () => {
    const files = [await sendEpub(asOwner, 'The Sea')];
    const refused = await codeOf(asOther('POST', '/books', { files }));
    const nothing = await codeOf(
      asOther('POST', '/books', { files: ['00000000-0000-4000-8000-000000000000'] }),
    );
    expect(refused).toBe(nothing);
    expect(refused).toBe('404 not_found');
    expect(await codeOf(asOther('POST', '/books', { files: [] }))).toContain('400');
  });

  it('hands large work to a job of theirs', async () => {
    const files = [];
    for (let i = 0; i < 11; i++) files.push((await upload(asOther, 10, `${i}.mp3`)).id);
    const { job, book } = await asOther('POST', '/books', { files });
    expect(book).toBeUndefined();
    expect(job).toMatchObject({ kind: 'import', status: 'queued' });
    const [j] = await ctx.sql`select user_id from jobs where id = ${job.id}`;
    expect(j!.user_id).toBe(other.id);
    await expect(asThird('GET', `/jobs/${job.id}`)).rejects.toThrow('404');
  });
});

describe('what a member can have waiting to be added', () => {
  it('has an end, for each member apart, and adding makes room', async () => {
    LIMITS.waitingBytes = 5000;
    await upload(asOther, 3000);
    const before = onDisk();
    expect(await codeOf(upload(asOther, 3000))).toBe('413 too_much_waiting');
    expect(onDisk()).toBe(before);
    expect(await codeOf(upload(asThird, 3000))).toBe('fine');
    // What didn't fit isn't counted.
    expect(await codeOf(upload(asOther, 1900))).toBe('fine');
    expect(await codeOf(upload(asOther, 200))).toBe('413 too_much_waiting');
    rmSync(uploadDirOf(ctx), { recursive: true });
    expect(await codeOf(upload(asOther, 4900))).toBe('fine');
  });

  it('what is added while they send more makes room for that too', async () => {
    LIMITS.waitingBytes = 5000;
    await upload(asOther, 3000);
    // A slow one, and meanwhile the first is added.
    let more!: ReadableStreamDefaultController<Uint8Array>;
    const slow = app.request('/api/v1/uploads?name=b.epub', {
      method: 'POST',
      headers: { authorization: `Bearer ${other.session}` },
      body: new ReadableStream<Uint8Array>({ start: (to) => void (more = to) }),
      duplex: 'half',
    } as RequestInit);
    more.enqueue(Buffer.alloc(1500, 1));
    await vi.waitFor(() =>
      expect(
        readdirSync(uploadDirOf(ctx))
          .filter((f) => f.endsWith('.partial'))
          .map((f) => statSync(path.join(uploadDirOf(ctx), f)).size),
      ).toEqual([1500]),
    );
    for (const f of readdirSync(uploadDirOf(ctx)))
      if (!f.endsWith('.partial')) rmSync(path.join(uploadDirOf(ctx), f));
    more.enqueue(Buffer.alloc(1500, 1));
    more.close();
    expect((await slow).status).toBe(201);
  });

  it('counts what they are sending at the same time', async () => {
    LIMITS.waitingBytes = 5000;
    const started = onDisk();
    const sent = await Promise.all([1, 2, 3, 4].map(() => codeOf(upload(asOther, 2000))));
    const fine = sent.filter((s) => s === 'fine').length;
    expect(fine).toBeLessThanOrEqual(2);
    expect(onDisk()).toBe(started + fine);
    // Those that stopped give their room back.
    expect(await codeOf(upload(asThird, 4000))).toBe('fine');
    if (fine < 2) expect(await codeOf(upload(asOther, 2000))).toBe('fine');
  });

  it('has no end for whoever runs the server', async () => {
    LIMITS.waitingBytes = 10;
    LIMITS.freeBytes = Number.MAX_SAFE_INTEGER;
    expect(await codeOf(upload(asOwner, 3000))).toBe('fine');
  });

  it('stops when the disk is nearly full', async () => {
    LIMITS.freeBytes = Number.MAX_SAFE_INTEGER;
    const before = onDisk();
    expect(await codeOf(upload(asOther, 10))).toBe('507 disk_full');
    expect(onDisk()).toBe(before);
  });

  it('leaves room when copying an upload into the library too', async () => {
    const files = [await sendEpub(asOther, 'The Sea')];
    LIMITS.freeBytes = Number.MAX_SAFE_INTEGER;
    expect(await codeOf(asOther('POST', '/books', { files }))).toBe('507 disk_full');
    Object.assign(LIMITS, usual);
    expect((await asOther('POST', '/books', { files })).book.title).toBe('The Sea');
  });

  it('isn’t miscounted by files that nobody can read', async () => {
    LIMITS.waitingBytes = 5000;
    mkdirSync(uploadDirOf(ctx), { recursive: true });
    writeFileSync(path.join(uploadDirOf(ctx), 'broken.json'), '{');
    expect(await codeOf(upload(asOther, 3000))).toBe('fine');
  });
});

describe('jobs', () => {
  const sent: { jobId: string; priority: number }[] = [];
  const queueing = (p: TestPerson) => ({
    ...p.ctx,
    enqueue: async (_: string, data: object, opts?: { priority?: number }) => {
      sent.push({ jobId: (data as any).jobId, priority: opts?.priority ?? 0 });
      return null;
    },
  });
  beforeEach(async () => {
    sent.length = 0;
    await ctx.sql`delete from jobs`;
  });
  const start = async (p: TestPerson, as: As) =>
    startLibraryJob(queueing(p), {
      op: 'add_book',
      req: { files: [(await upload(as, 10)).id], provenance: { madeBy: 'owner' }, label: 'x' },
    });
  /** Whose jobs the worker takes, in order: by priority, and then by age (pg-boss). */
  const turns = async () => {
    const rows = await ctx.sql<{ id: string; user_id: string }[]>`select id, user_id from jobs`;
    const name = (id: string) =>
      [owner, other, third].find((p) => p.id === rows.find((r) => r.id === id)!.user_id)!.name;
    return [...sent.entries()]
      .sort(([i, a], [j, b]) => b.priority - a.priority || i - j)
      .map(([, s]) => name(s.jobId));
  };

  it('gives the last place to only one of several jobs arriving together', async () => {
    await ctx.sql`insert into jobs(kind,status,label,user_id)
      select 'import','queued','Book',${other.id} from generate_series(1,${MOST_WAITING - 1})`;
    const id = (await upload(asOther, 10)).id;
    const jobs = await Promise.allSettled(
      Array.from({ length: 6 }, () =>
        startLibraryJob(queueing(other), {
          op: 'add_book',
          req: { files: [id], provenance: { madeBy: 'owner' }, label: 'Book' },
        }),
      ),
    );
    expect(jobs.filter((j) => j.status === 'fulfilled')).toHaveLength(1);
    for (const j of jobs)
      if (j.status === 'rejected') expect(j.reason).toMatchObject({ code: 'too_many_jobs' });
  });

  it('take turns: whoever runs the server first, then each member’s first before anyone’s second', async () => {
    for (let i = 0; i < 3; i++) await start(other, asOther);
    await start(third, asThird);
    await start(owner, asOwner);
    await start(third, asThird);
    const order = ['Ishmael', 'Pip', 'Daggoo', 'Pip', 'Daggoo', 'Pip'];
    expect(await turns()).toEqual(order);
    // The same after the worker starts again.
    sent.length = 0;
    await resumeLibraryJobs({ ...system(ctx), enqueue: queueing(owner).enqueue } as any);
    const after = await turns();
    expect(after[0]).toBe('Ishmael');
    expect(after.slice(1, 3).sort()).toEqual(['Daggoo', 'Pip']);
    expect(after.at(-1)).toBe('Pip');
  });

  it('of a member have an end, so the list stays short for everyone', async () => {
    const wait = (p: TestPerson, n: number) => ctx.sql`
      insert into jobs (kind, status, label, user_id)
      select 'import', 'queued', 'x', ${p.id}::uuid from generate_series(1, ${n})`;
    await wait(other, MOST_WAITING - 1);
    await start(other, asOther);
    await expect(start(other, asOther)).rejects.toMatchObject({
      status: 429,
      code: 'too_many_jobs',
    });
    await start(third, asThird);
    await wait(owner, MOST_WAITING + 5);
    await start(owner, asOwner);
    // Those that are done don't count.
    await ctx.sql`update jobs set status = 'done' where user_id = ${other.id}`;
    await start(other, asOther);
  });
});

describe('a request', () => {
  it('with a very long text is refused before it’s read, except for a file', async () => {
    const send = (url: string, bytes: number, as = other) =>
      app.request(`/api/v1${url}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${as.session}`,
          'content-type': 'application/json',
          'content-length': String(bytes),
        },
        body: Buffer.alloc(bytes, 32),
      });
    expect((await send('/shelves', 65 * 1024 * 1024)).status).toBe(413);
    expect((await send('/uploads?name=a.epub', 65 * 1024 * 1024)).status).toBe(201);
    expect((await send('/auth/invitation', 17 * 1024)).status).toBe(413);
    expect((await send('/shelves', 100)).status).toBe(400);
  });
});
