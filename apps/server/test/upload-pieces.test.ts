/**
 * Files that come in pieces (services/uploads.ts): what arrives is kept, whatever happens in between, and what comes out
 * is exactly the file that went in.
 */
import { serve } from '@hono/node-server';
import { createHash, randomBytes } from 'node:crypto';
import {
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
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
import { createApp } from '../src/api/app.js';
import { signLink } from '../src/services/tokens.js';
import { cleanupUploads, getUpload, LIMITS, uploadDirOf } from '../src/services/uploads.js';
import { app, ctx, other, owner, reset, startWorld, stopWorld } from './access-world.js';
import { epub } from './make-epub.js';
import { system, type TestPerson } from './people.js';

beforeAll(() => startWorld('upload_pieces'));
afterAll(stopWorld);
beforeEach(reset);
const usual = { ...LIMITS };
const usualMax = () => ctx.config.maxUploadBytes;
let max: number | undefined;
beforeEach(() => void (max = usualMax()));
afterEach(() => {
  Object.assign(LIMITS, usual);
  ctx.config.maxUploadBytes = max;
});

const KB = 1024;
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const inDir = (name: string) => path.join(uploadDirOf(ctx), name);

async function call(method: string, url: string, body?: object, who = other, on = app) {
  const raw = body instanceof Uint8Array || body instanceof ReadableStream;
  const res = await on.request(`/api/v1${url}`, {
    method,
    headers: {
      authorization: `Bearer ${who.session}`,
      ...(raw ? {} : { 'content-type': 'application/json' }),
    },
    ...(body ? { body: raw ? body : JSON.stringify(body) } : {}),
    duplex: 'half',
  } as RequestInit);
  const json: any = await res.json();
  return { status: res.status, code: json.error?.code, ...json };
}
const start = (sizeBytes: number, more: object = {}, who = other) =>
  call('POST', '/uploads/start', { name: 'a.m4b', sizeBytes, ...more }, who);
const put = (id: string, at: number, body: Buffer | ReadableStream, who = other, on = app) =>
  call('PUT', `/uploads/${id}?at=${at}`, body, who, on);
const finish = (id: string, who = other) => call('POST', `/uploads/${id}/finish`, undefined, who);
const progress = (id: string, who = other) => call('GET', `/uploads/${id}`, undefined, who);

/** A request whose bytes come when the test says so. */
function slowly() {
  let to!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start: (c) => void (to = c) });
  return {
    body,
    send: (b: Buffer) => to.enqueue(b),
    end: () => to.close(),
    cut: () => to.error(new Error('cut')),
  };
}
const arrived = (id: string, bytes: number) =>
  vi.waitFor(() => expect(statSync(inDir(`${id}.partial`)).size).toBe(bytes));

describe('a file in pieces', () => {
  it('is the same upload in the end as one that came whole', async () => {
    const book = epub('The Sea', 'Pip', ['Mine.']);
    const u = await start(book.length, { name: 'The Sea.epub' });
    expect(u).toMatchObject({ status: 200, receivedBytes: 0, finished: false });
    for (let at = 0; at < book.length; at += 500) {
      const p = await put(u.id, at, book.subarray(at, at + 500));
      expect(p.receivedBytes).toBe(Math.min(book.length, at + 500));
    }
    // Not something to add until it's finished.
    expect((await call('POST', '/books', { files: [u.id] })).code).toBe('not_complete');
    const done = await finish(u.id);
    expect(done).toMatchObject({
      id: u.id,
      name: 'The Sea.epub',
      sizeBytes: book.length,
      sha256: sha(book),
    });
    expect(readFileSync((await getUpload(other.ctx, u.id)).path).equals(book)).toBe(true);
    // The answer may have been lost, so it's given again.
    expect(await finish(u.id)).toEqual(done);
    expect(await progress(u.id)).toMatchObject({ finished: true, receivedBytes: book.length });
    expect((await put(u.id, book.length, Buffer.from('more'))).code).toBe('wrong_offset');
    expect((await call('POST', '/books', { files: [u.id] })).book.title).toBe('The Sea');
    expect((await finish(u.id)).status).toBe(404);
  });

  it('keeps what arrived of a request that was cut off, also after the server was restarted', async () => {
    const file = randomBytes(300 * KB);
    const { id } = await start(file.length);
    const cut = slowly();
    const first = put(id, 0, cut.body);
    cut.send(file.subarray(0, 100 * KB));
    await arrived(id, 100 * KB);
    cut.cut();
    expect((await first).code).toBe('upload_failed');
    const restarted = createApp({ ...ctx });
    expect((await call('GET', `/uploads/${id}`, undefined, other, restarted)).receivedBytes).toBe(
      100 * KB,
    );
    await put(id, 100 * KB, file.subarray(100 * KB), other, restarted);
    expect((await finish(id)).sha256).toBe(sha(file));
  });

  it('finishes after a server that stopped between writing it down and giving it its name', async () => {
    const file = randomBytes(1000);
    const { id } = await start(file.length);
    await put(id, 0, file);
    const meta = JSON.parse(readFileSync(inDir(`${id}.json`), 'utf8'));
    writeFileSync(inDir(`${id}.json`), JSON.stringify({ ...meta, sha256: sha(file) }));
    expect((await call('POST', '/books', { files: [id] })).status).toBe(404);
    expect((await finish(id)).sha256).toBe(sha(file));
    expect(existsSync(inDir(id))).toBe(true);
  });

  it('reads the file when it doesn’t know all that is in it, as after a restart', async () => {
    const file = randomBytes(3000);
    const { id } = await start(file.length);
    await put(id, 0, file.subarray(0, 1000));
    // (Written by the process before this one.)
    writeFileSync(inDir(`${id}.partial`), file.subarray(0, 2000));
    await put(id, 2000, file.subarray(2000));
    expect((await finish(id)).sha256).toBe(sha(file));
  });

  it('takes a piece only where the server is', async () => {
    const file = randomBytes(3000);
    const { id } = await start(file.length);
    expect((await put(id, 1000, file.subarray(1000, 2000))).code).toBe('wrong_offset');
    await put(id, 0, file.subarray(0, 1000));
    // The same again, or one before it.
    expect((await put(id, 0, randomBytes(1000))).code).toBe('wrong_offset');
    expect((await put(id, 500, randomBytes(1000))).code).toBe('wrong_offset');
    expect((await put(id, -1, file)).status).toBe(400);
    expect((await finish(id)).code).toBe('not_complete');
    await put(id, 1000, file.subarray(1000));
    expect((await finish(id)).sha256).toBe(sha(file));
  });

  it('lets a new request take over from one that hangs, and keeps what that one brought', async () => {
    const file = randomBytes(4000);
    const { id } = await start(file.length);
    const hanging = slowly();
    const old = put(id, 0, hanging.body);
    hanging.send(file.subarray(0, 1500));
    await arrived(id, 1500);
    // (Sent before the sender knew that some of it had arrived.)
    expect((await put(id, 0, file.subarray(0, 1000))).code).toBe('wrong_offset');
    expect((await old).code).toBe('wrong_offset');
    await put(id, 1500, file.subarray(1500));
    expect((await finish(id)).sha256).toBe(sha(file));
  });

  it('comes out right when everything is asked at once', async () => {
    const file = randomBytes(400 * KB);
    const { id } = await start(file.length);
    const same = await Promise.all([1, 2, 3, 4].map(() => put(id, 0, file)));
    for (const s of same) expect([200, 409]).toContain(s.status);
    const { receivedBytes } = await progress(id);
    if (receivedBytes < file.length) await put(id, receivedBytes, file.subarray(receivedBytes));
    const done = await Promise.all([1, 2, 3].map(() => finish(id)));
    for (const d of done) expect(d).toMatchObject({ status: 200, id, sha256: sha(file) });
  });

  it('refuses more than it was said to be, and forgets that piece', async () => {
    const file = randomBytes(2000);
    const { id } = await start(file.length);
    await put(id, 0, file.subarray(0, 500));
    expect((await put(id, 500, randomBytes(1501))).code).toBe('wrong_size');
    expect((await progress(id)).receivedBytes).toBe(500);
    await put(id, 500, file.subarray(500));
    expect((await finish(id)).sha256).toBe(sha(file));
  });

  it('is only for whoever sends it, also with an upload link', async () => {
    const { id } = await start(1000);
    const nothing = await progress('00000000-0000-4000-8000-000000000000');
    expect(nothing.status).toBe(404);
    expect(await progress(id, owner)).toEqual(nothing);
    expect(await put(id, 0, randomBytes(10), owner)).toEqual(nothing);
    expect(await finish(id, owner)).toEqual(nothing);
    expect((await progress('../secret')).status).toBe(404);
    expect((await progress('..%2Fsecret')).status).toBe(404);
    const tokenId = (
      await ctx.sql`select id from access_tokens where user_id = ${owner.id}
      and scope = 'write' limit 1`
    )[0]!.id as string;
    const { key } = signLink(ctx, tokenId, 'upload', '*');
    const by = async (method: string, url: string, body?: string) => {
      const res = await app.request(`/api/v1${url}${url.includes('?') ? '&' : '?'}k=${key}`, {
        method,
        headers: { 'content-type': 'application/json' },
        ...(body ? { body } : {}),
      });
      return { status: res.status, ...((await res.json()) as any) };
    };
    expect((await by('GET', `/uploads/${id}`)).status).toBe(404);
    const mine = await by('POST', '/uploads/start', '{"name":"a.mp3","sizeBytes":5}');
    await by('PUT', `/uploads/${mine.id}?at=0`, 'hello');
    expect((await by('POST', `/uploads/${mine.id}/finish`)).sizeBytes).toBe(5);
    expect((await by('GET', '/books')).status).toBe(401);
  });
});

describe('sending the same file again', () => {
  const key = '1000-1-abc';
  it('goes on with it, for the same person, file, name and size', async () => {
    const file = randomBytes(1000);
    const { id } = await start(1000, { key });
    await put(id, 0, file.subarray(0, 400));
    expect(await start(1000, { key })).toMatchObject({ id, receivedBytes: 400, finished: false });
    for (const [size, more, who] of [
      [1000, {}, other],
      [1000, { key: 'another' }, other],
      [1001, { key }, other],
      [1000, { key, name: 'b.m4b' }, other],
      [1000, { key }, owner],
    ] as [number, object, TestPerson][]) {
      const u = await start(size, more, who);
      expect(u, JSON.stringify(more)).toMatchObject({ status: 200, receivedBytes: 0 });
      expect(u.id).not.toBe(id);
    }
    await put(id, 400, file.subarray(400));
    await finish(id);
    // It's here, so nothing is sent twice.
    expect(await start(1000, { key })).toMatchObject({ id, receivedBytes: 1000, finished: true });
    // But not while a job is about to use it up.
    const work = { op: 'add_book', req: { files: [id] } };
    const [j] = await ctx.sql`insert into jobs (kind, status, label, payload, user_id)
      values ('import', 'queued', 'x', ${ctx.sql.json({ work } as never)}, ${other.id}) returning id`;
    expect((await start(1000, { key })).id).not.toBe(id);
    await ctx.sql`delete from jobs where id = ${j!.id}`;
  });
});

describe('the limits', () => {
  it('on size and room are looked at before anything is sent', async () => {
    ctx.config.maxUploadBytes = 5000;
    expect((await start(5001)).code).toBe('too_large');
    expect((await start(0)).status).toBe(400);
    LIMITS.waitingBytes = 6000;
    const { id } = await start(4000);
    // One that is still coming counts whole.
    expect((await start(3000)).code).toBe('too_much_waiting');
    const whole = () => call('POST', '/uploads?name=a.mp3', randomBytes(3000));
    expect((await whole()).code).toBe('too_much_waiting');
    expect((await start(3000, {}, owner)).status).toBe(200);
    await put(id, 0, randomBytes(4000));
    await finish(id);
    expect((await start(3000)).code).toBe('too_much_waiting');
    expect((await start(1900)).status).toBe(200);
  });

  it('on size hold for a file that was started when it was higher', async () => {
    const { id } = await start(5000, { key: 'k' });
    await put(id, 0, randomBytes(4000));
    ctx.config.maxUploadBytes = 4500;
    expect((await start(5000, { key: 'k' })).code).toBe('too_large');
    expect((await put(id, 4000, randomBytes(1000))).code).toBe('too_large');
    ctx.config.maxUploadBytes = max;
    await put(id, 4000, randomBytes(1000));
    ctx.config.maxUploadBytes = 4500;
    expect((await finish(id)).code).toBe('too_large');
  });

  it('hold for files that start at the same moment', async () => {
    LIMITS.waitingBytes = 5000;
    const all = await Promise.all([1, 2, 3, 4].map(() => start(2000)));
    expect(all.filter((u) => u.status === 200).length).toBeLessThanOrEqual(2);
  });

  it('on the disk hold for each piece, which can be sent again later', async () => {
    const { id } = await start(1000);
    const mine = await start(1000, {}, owner);
    LIMITS.freeBytes = Number.MAX_SAFE_INTEGER;
    expect((await start(1000)).code).toBe('disk_full');
    expect((await put(id, 0, randomBytes(1000))).code).toBe('disk_full');
    expect((await put(mine.id, 0, randomBytes(1000), owner)).status).toBe(200);
    Object.assign(LIMITS, usual);
    expect((await put(id, 0, randomBytes(1000))).receivedBytes).toBe(1000);
  });

  it('a piece can be large, and other requests about uploads can’t', async () => {
    const big = Buffer.alloc(65 * KB * KB, 1);
    const { id } = await start(big.length);
    expect((await put(id, 0, big)).receivedBytes).toBe(big.length);
    const res = await app.request('/api/v1/uploads/start', {
      method: 'POST',
      headers: { authorization: `Bearer ${other.session}`, 'content-length': String(big.length) },
      body: big,
    });
    expect(res.status).toBe(413);
  });
});

describe('the daily clean-up', () => {
  it('takes what nothing came in of for a day, and leaves one that is still coming', async () => {
    const slow = await start(1000);
    const left = await start(1000);
    const file = randomBytes(1000);
    await put(slow.id, 0, file.subarray(0, 500));
    await put(left.id, 0, file.subarray(0, 500));
    const old = new Date(Date.now() - 30 * 60 * 60 * 1000);
    for (const n of [`${slow.id}.json`, `${left.id}.json`, `${left.id}.partial`])
      utimesSync(inDir(n), old, old);
    await cleanupUploads(system(ctx));
    expect(readdirSync(uploadDirOf(ctx)).filter((n) => n.startsWith(left.id))).toEqual([]);
    expect((await put(left.id, 500, file.subarray(500))).status).toBe(404);
    await put(slow.id, 500, file.subarray(500));
    expect((await finish(slow.id)).sha256).toBe(sha(file));
  });

  /** Another process has its hands on this upload, until it's told to let go. */
  async function held(id: string) {
    let release!: () => void;
    const over = new Promise<void>((r) => (release = r));
    let done!: Promise<unknown>;
    await new Promise<void>((has) => {
      done = ctx.sql.begin(async (tx) => {
        await tx`select pg_advisory_xact_lock(727007, hashtext(${id}))`;
        has();
        await over;
      });
    });
    return () => (release(), done);
  }
  const waits = () =>
    vi.waitFor(async () => {
      const [r] = await ctx.sql`select count(*)::int as n from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock'`;
      expect(r!.n).toBe(1);
    });
  const halfAndOld = async (file: Buffer) => {
    const { id } = await start(file.length);
    await put(id, 0, file.subarray(0, 500));
    const old = new Date(Date.now() - 30 * 60 * 60 * 1000);
    for (const end of ['json', 'partial']) utimesSync(inDir(`${id}.${end}`), old, old);
    return id;
  };

  it('leaves one that is being gone on with after a day', async () => {
    const file = randomBytes(1000);
    const id = await halfAndOld(file);
    const slow = slowly();
    const piece = put(id, 500, slow.body);
    // (It has begun, and nothing has come yet.)
    await vi.waitFor(() =>
      expect(Date.now() - statSync(inDir(`${id}.json`)).mtimeMs).toBeLessThan(60_000),
    );
    expect(await cleanupUploads(system(ctx))).toBe(0);
    slow.send(file.subarray(500));
    slow.end();
    expect((await piece).receivedBytes).toBe(1000);
    expect((await finish(id)).sha256).toBe(sha(file));
  });

  it('looks again before it deletes, when another process was first', async () => {
    const file = randomBytes(1000);
    const id = await halfAndOld(file);
    const letGo = await held(id);
    const cleaning = cleanupUploads(system(ctx));
    await waits();
    utimesSync(inDir(`${id}.json`), new Date(), new Date());
    await letGo();
    expect(await cleaning).toBe(0);
    await put(id, 500, file.subarray(500));
    expect((await finish(id)).sha256).toBe(sha(file));
  });

  it('is waited for, and then nothing is taken in for what is gone', async () => {
    const file = randomBytes(1000);
    const id = await halfAndOld(file);
    const letGo = await held(id);
    const piece = put(id, 500, file.subarray(500));
    await waits();
    for (const end of ['json', 'partial']) rmSync(inDir(`${id}.${end}`));
    await letGo();
    expect((await piece).code).toBe('not_found');
  });
});

describe('a piece that is refused', () => {
  it('is let go of, whatever the reason', async () => {
    const { id } = await start(1000);
    const open = () => ctx.streams!.size;
    const before = open();
    const nobody = '00000000-0000-4000-8000-000000000000';
    for (const [path, code] of [
      [`/uploads/${id}?at=5`, 'wrong_offset'],
      [`/uploads/${nobody}?at=0`, 'not_found'],
    ]) {
      expect((await call('PUT', path!, slowly().body)).code).toBe(code);
      expect(open(), code).toBe(before);
    }
    expect((await call('POST', '/uploads?name=..', slowly().body)).status).toBe(400);
    expect(open()).toBe(before);
    ctx.config.maxUploadBytes = 999;
    expect((await put(id, 0, slowly().body)).code).toBe('too_large');
    expect(open()).toBe(before);
  });

  it('still gets its answer over a real connection', async () => {
    const { id } = await start(8 * KB * KB);
    let server!: ReturnType<typeof serve>;
    const port = await new Promise<number>((r) => {
      server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, (i) => r(i.port));
    });
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/v1/uploads/${id}?at=5`, {
        method: 'PUT',
        headers: { authorization: `Bearer ${other.session}` },
        body: Buffer.alloc(8 * KB * KB, 1),
      });
      expect(res.status).toBe(409);
      expect(((await res.json()) as any).error.code).toBe('wrong_offset');
    } finally {
      server.close();
    }
  });
});
