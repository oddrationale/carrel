/**
 * Ebooks that would take too much memory or time to read, and files that stop the worker: they are
 * refused with a plain message, and nothing else suffers.
 */
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { strToU8, zipSync, type Zippable } from 'fflate';
import { PDFDocument } from 'pdf-lib';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vite-plus/test';
import { createApp } from '../src/api/app.js';
import { loadConfig } from '../src/config.js';
import { connect, runMigrations, type Database } from '../src/db/index.js';
import type { AppCtx } from '../src/services/context.js';
import { owner, system } from './people.js';
import { addBook } from '../src/services/add-book.js';
import { runScan } from '../src/worker/index.js';
import {
  resumeLibraryJobs,
  runLibraryJob,
  uncountRunningJobs,
} from '../src/services/library-jobs.js';
import { parseEpub } from '../src/worker/epub.js';
import { forgetTries } from '../src/worker/import.js';
import { PARSE_LIMITS, parseFile, SPARE, TooBigError, waitingParser } from '../src/worker/parse.js';
import { Zip, type ZipLimits } from '../src/worker/zip.js';

const DB = 'carrel_ebook_limits_test';
const KB = 1024;
const SMALL: ZipLimits = { entries: 20, file: 20 * KB, total: 50 * KB };

let root: string;
const at = (name: string) => path.join(root, name);

interface Chapters {
  title?: string;
  /** Chapter bodies */
  chapters?: string[];
  /** Times each chapter is in the spine */
  repeat?: number;
  extra?: Zippable;
}

function epub({ title = 'A Book', chapters = ['<p>Hello.</p>'], repeat = 1, extra }: Chapters) {
  const ids = chapters.map((_, i) => `c${i}`);
  const spine = Array.from({ length: repeat }, () => ids).flat();
  return Buffer.from(
    zipSync({
      mimetype: [strToU8('application/epub+zip'), { level: 0 }],
      'META-INF/container.xml': strToU8(
        '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>',
      ),
      'book.opf': strToU8(
        `<package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${title}</dc:title><dc:creator>A. Writer</dc:creator></metadata><manifest>${ids.map((id) => `<item id="${id}" href="${id}.xhtml" media-type="application/xhtml+xml"/>`).join('')}</manifest><spine>${spine.map((id) => `<itemref idref="${id}"/>`).join('')}</spine></package>`,
      ),
      ...Object.fromEntries(
        chapters.map((c, i) => [
          `c${i}.xhtml`,
          strToU8(`<html xmlns="http://www.w3.org/1999/xhtml"><body>${c}</body></html>`),
        ]),
      ),
      ...extra,
    }),
  );
}

function save(name: string, data: Buffer): string {
  writeFileSync(at(name), data);
  return at(name);
}

/** Make a zip say that a file in it is smaller than it is. */
function understate(zip: Buffer, name: string, size: number): Buffer {
  const out = Buffer.from(zip);
  for (let p = out.indexOf('PK\x01\x02', 0, 'latin1'); p >= 0;) {
    const length = out.readUInt16LE(p + 28);
    if (out.toString('latin1', p + 46, p + 46 + length) === name) {
      out.writeUInt32LE(size, p + 24);
      return out;
    }
    p = out.indexOf('PK\x01\x02', p + 46, 'latin1');
  }
  throw new Error('not in the zip');
}

beforeAll(() => {
  root = mkdtempSync(path.join(tmpdir(), 'carrel-limits-test-'));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('limits on what an EPUB unpacks to', () => {
  const big = `<p>${'a'.repeat(30 * KB)}</p>`;

  it('refuses a text file that says it is too big', () => {
    expect(() => parseEpub(save('file.epub', epub({ chapters: [big] })), SMALL)).toThrow(
      TooBigError,
    );
  });

  it('refuses a text file that is bigger than it says', () => {
    const file = save('lies.epub', understate(epub({ chapters: [big] }), 'c0.xhtml', 100));
    // It passes the check of the sizes in the zip, and is stopped while unpacking.
    const zip = new Zip(file, SMALL);
    expect(() => zip.read('c0.xhtml')).toThrow(TooBigError);
    zip.close();
    expect(() => parseEpub(file, SMALL)).toThrow(TooBigError);
  });

  it('refuses too much text altogether, also when the same file is used again and again', () => {
    const part = `<p>${'a'.repeat(15 * KB)}</p>`;
    const many = save('total.epub', epub({ chapters: [part, part, part, part] }));
    expect(() => parseEpub(many, SMALL)).toThrow(TooBigError);
    const repeated = save('repeated.epub', epub({ chapters: [part], repeat: 5 }));
    expect(() => parseEpub(repeated, SMALL)).toThrow(TooBigError);
    expect(parseEpub(save('one.epub', epub({ chapters: [part] })), SMALL).segments).toHaveLength(1);
  });

  it('refuses too many files', () => {
    const extra = Object.fromEntries(
      Array.from({ length: 30 }, (_, i) => [`i/${i}.txt`, strToU8('x')]),
    );
    expect(() => parseEpub(save('entries.epub', epub({ extra })), SMALL)).toThrow(TooBigError);
  });

  it('doesn’t count pictures, which are never unpacked', () => {
    const extra = Object.fromEntries(
      Array.from({ length: 10 }, (_, i) => [`i/${i}.jpg`, new Uint8Array(200 * KB)]),
    );
    const r = parseEpub(save('pictures.epub', epub({ title: 'Plates', extra })), SMALL);
    expect(r.meta.title).toBe('Plates');
    expect(r.segments[0]!.text).toBe('Hello.');
  });

  it('refuses a damaged zip', () => {
    const whole = epub({});
    expect(() => parseEpub(save('not.epub', Buffer.from('not a zip')))).toThrow('Not a zip');
    expect(() => parseEpub(save('cut.epub', whole.subarray(200)))).toThrow();
  });
});

describe('reading in a process of its own', () => {
  it('gives back what was read', async () => {
    const file = save('fine.epub', epub({ title: 'Fine' }));
    expect((await parseFile('epub', file)).meta).toMatchObject({
      title: 'Fine',
      authors: ['A. Writer'],
    });
    expect((await parseFile('structure', file)).get('c0.xhtml')?.paras).toEqual(['Hello.']);
    const doc = await PDFDocument.create();
    doc.addPage();
    doc.setTitle('Pages');
    const pdf = save('fine.pdf', Buffer.from(await doc.save()));
    expect(await parseFile('pdf', pdf)).toMatchObject({ title: 'Pages', pageCount: 1 });
  });

  it('stops it at a limit, and the next book is fine', async () => {
    const file = save('long.epub', epub({ chapters: ['<p>word </p>'.repeat(200_000)] }));
    const over = (l: Partial<typeof PARSE_LIMITS>) =>
      expect(parseFile('epub', file, { ...PARSE_LIMITS, ...l })).rejects.toThrow(TooBigError);
    await Promise.all([
      over({ memory: 60 * KB * KB }),
      over({ ms: 50 }),
      over({ result: 100 * KB }),
      over({ zip: SMALL }),
    ]);
    expect((await parseFile('epub', file)).segments).toHaveLength(200_000);
  });

  it('says what is wrong with a file that can’t be read', async () => {
    const e = await parseFile('epub', save('bad.epub', Buffer.from('nope'))).catch((e) => e);
    expect(e).toBeInstanceOf(Error);
    expect(e).not.toBeInstanceOf(TooBigError);
  });
});

describe('the process that waits for the next book', () => {
  const gone = (pid: number) => {
    try {
      process.kill(pid, 0);
      return false;
    } catch {
      return true;
    }
  };
  const small = () => save('one.epub', epub({ title: 'One' }));

  it('reads one book, ends, and another takes its place', async () => {
    const file = small();
    await parseFile('epub', file);
    const waiting = waitingParser()!;
    expect(gone(waiting)).toBe(false);
    expect((await parseFile('epub', file)).meta.title).toBe('One');
    expect(gone(waiting)).toBe(true);
    expect(waitingParser()).toBeDefined();
    expect(waitingParser()).not.toBe(waiting);
  });

  it('holds its book to the same limits', async () => {
    const file = save('long.epub', epub({ chapters: ['<p>word </p>'.repeat(200_000)] }));
    const refused = async (l: Partial<typeof PARSE_LIMITS>) => {
      const waiting = waitingParser()!;
      await expect(parseFile('epub', file, { ...PARSE_LIMITS, ...l })).rejects.toThrow(TooBigError);
      expect(gone(waiting)).toBe(true);
    };
    for (const l of [{ ms: 50 }, { result: 100 * KB }, { zip: SMALL }]) {
      await parseFile('epub', small());
      await refused(l);
    }
    // One that was started with less memory: the first refusal leaves one waiting for the second.
    const memory = 60 * KB * KB;
    await expect(parseFile('epub', file, { ...PARSE_LIMITS, memory })).rejects.toThrow(TooBigError);
    await refused({ memory });
  });

  it('that the system stopped isn’t held against the next book', async () => {
    const file = small();
    await parseFile('epub', file);
    process.kill(waitingParser()!, 'SIGKILL');
    expect((await parseFile('epub', file)).meta.title).toBe('One');
  });

  it('ends when no book comes', async () => {
    const { idleMs } = SPARE;
    SPARE.idleMs = 100;
    try {
      await parseFile('epub', small());
      const waiting = waitingParser()!;
      await vi.waitFor(() => expect(gone(waiting)).toBe(true), { timeout: 5000 });
      expect(waitingParser()).toBeUndefined();
    } finally {
      SPARE.idleMs = idleMs;
    }
  });

  it('neither keeps the program from ending nor outlives it, and shutting down ends it', async () => {
    const parser = JSON.stringify(new URL('../src/worker/parse.ts', import.meta.url).href);
    const file = JSON.stringify(small());
    const run = async (code: string) => {
      const { stdout } = await promisify(execFile)(
        process.execPath,
        ['--import', 'vite-plus/register', '--input-type=module', '-e', code],
        // (Well under the time a process waits for a book.)
        { cwd: fileURLToPath(new URL('..', import.meta.url)), timeout: SPARE.idleMs - 10_000 },
      );
      return stdout.trim().split('\n');
    };
    const [left] = await run(`const p = await import(${parser});
      await p.parseFile('epub', ${file});
      console.log(p.waitingParser());`);
    expect(Number(left)).toBeGreaterThan(0);
    await vi.waitFor(() => expect(gone(Number(left))).toBe(true), { timeout: 5000 });
    const shut = await run(`const p = await import(${parser});
      await p.parseFile('epub', ${file});
      p.closeParser();
      console.log(p.waitingParser() ?? 'none');
      await p.parseFile('epub', ${file});
      console.log(p.waitingParser() ?? 'none');`);
    expect(shut).toEqual(['none', 'none']);
  });
});

describe('adding ebooks', () => {
  let admin: postgres.Sql;
  let db: Database;
  let ctx: AppCtx;
  let app: ReturnType<typeof createApp>;
  let token = '';
  const limits = { ...PARSE_LIMITS };

  beforeAll(async () => {
    const dbUrl = inject('dbUrl');
    admin = postgres(dbUrl, { max: 1, onnotice: () => {} });
    await admin.unsafe(`drop database if exists ${DB} with (force)`);
    await admin.unsafe(`create database ${DB}`);
    const url = new URL(dbUrl);
    url.pathname = `/${DB}`;
    mkdirSync(at('sources'));
    const config = {
      ...loadConfig({}),
      databaseUrl: url.toString(),
      libraryDir: at('library'),
      sourcesDir: at('sources'),
      uploadDir: at('uploads'),
      workDir: at('work'),
    };
    await runMigrations(config.databaseUrl, config.migrationsDir);
    db = connect(config.databaseUrl, { max: 4 });
    ctx = { sql: db.sql, config };
    app = createApp(ctx);
    const post = async (url: string, body: unknown) =>
      (await (
        await app.request(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
      ).json()) as any;
    const login = { email: 'o@example.com', password: 'a-long-password' };
    await post('/api/v1/setup', { name: 'Owner', code: ctx.setupCode, ...login });
    token = (await post('/api/v1/auth/login', { ...login, kind: 'device', deviceName: 'test' }))
      .token;
    expect(token).toBeTruthy();
    await ctx.sql`insert into sources (user_id, path, label) values ((select id from users where role = 'owner'), '.', 'Books') on conflict do nothing`;
  });

  afterAll(async () => {
    await db?.close();
    await admin?.unsafe(`drop database if exists ${DB} with (force)`);
    await admin?.end();
  });

  beforeEach(async () => {
    Object.assign(PARSE_LIMITS, limits);
    rmSync(at('sources'), { recursive: true });
    mkdirSync(at('sources'));
    await ctx.sql`delete from source_files`;
    await ctx.sql`delete from needs_look`;
    await ctx.sql`delete from books`;
  });

  const auth = () => ({ authorization: `Bearer ${token}` });

  const provenance = { madeBy: 'import' as const };

  async function upload(name: string, data: Buffer): Promise<string> {
    const res = await app.request(`/api/v1/uploads?name=${name}`, {
      method: 'POST',
      headers: { ...auth(), 'content-type': 'application/octet-stream' },
      body: new Uint8Array(data),
    });
    return ((await res.json()) as any).id;
  }

  const state = async (name: string) =>
    (await ctx.sql`select status from source_files where path = ${at(`sources/${name}`)}`)[0]
      ?.status;
  const looks = async () =>
    (await ctx.sql<{ reason: string }[]>`select reason from needs_look`).map((r) => r.reason);

  it('refuses an upload that is too big to read, and still answers', async () => {
    PARSE_LIMITS.zip = SMALL;
    const add = async (id: string) =>
      addBook(await owner(ctx), { files: [id], provenance, label: 'Test' });
    const big = epub({ chapters: [`<p>${'a'.repeat(30 * KB)}</p>`] });
    await expect(add(await upload('big.epub', big))).rejects.toMatchObject({
      status: 400,
      message: '“big.epub” is too big for Carrel to open.',
    });
    const { bookId } = await add(await upload('good.epub', epub({ title: 'Good' })));
    const edition = await app.request(`/api/v1/books/${bookId}/editions`, {
      method: 'POST',
      headers: { ...auth(), 'content-type': 'application/json' },
      body: JSON.stringify({ files: [{ upload: await upload('bigger.epub', big) }] }),
    });
    expect(edition.status).toBe(400);
    expect(((await edition.json()) as any).error.message).toBe(
      '“bigger.epub” is too big for Carrel to open.',
    );
    expect((await app.request('/api/v1/books', { headers: auth() })).status).toBe(200);
  });

  it('adds a PDF that is too big to read without its details', async () => {
    PARSE_LIMITS.pdf = 10;
    const doc = await PDFDocument.create();
    doc.addPage();
    doc.setTitle('Inside');
    writeFileSync(at('sources/Atlas.pdf'), await doc.save());
    expect(await runScan(system(ctx), null, null)).toMatchObject({ imported: 1, unreadable: 0 });
    const [b] = await ctx.sql`select title from books`;
    expect(b!.title).toBe('Atlas');
  });

  it('says so when a file in a source folder is too big', async () => {
    PARSE_LIMITS.zip = SMALL;
    writeFileSync(at('sources/big.epub'), epub({ chapters: [`<p>${'a'.repeat(30 * KB)}</p>`] }));
    expect(await runScan(system(ctx), null, null)).toMatchObject({ imported: 0, unreadable: 1 });
    expect(await looks()).toEqual(['Too big for Carrel to open']);
    expect(await runScan(system(ctx), null, null)).toMatchObject({ skipped: 1, unreadable: 0 });
  });

  /** What a worker leaves behind when it dies while reading the file. */
  async function crashOn(name: string, times: number) {
    const { size, mtimeMs } = statSync(at(`sources/${name}`));
    const [src] = await ctx.sql`select id from sources`;
    await ctx.sql`delete from source_files`;
    await ctx.sql`insert into source_files (source_id, path, size_bytes, mtime_ms, sha256, status)
      values (${src!.id}::uuid, ${at(`sources/${name}`)}, ${size}, ${mtimeMs}, 'x', ${times === 1 ? 'trying' : 'trying_again'})`;
  }

  it('tries a file that stopped the worker once more, then leaves it alone until it changes', async () => {
    writeFileSync(at('sources/a.epub'), epub({ title: 'First' }));
    // Once can be bad luck, so it's tried again.
    await crashOn('a.epub', 1);
    expect(await runScan(system(ctx), null, null)).toMatchObject({ imported: 1 });
    expect(await state('a.epub')).toBe('imported');

    writeFileSync(at('sources/a.epub'), epub({ title: 'Second' }));
    await crashOn('a.epub', 2);
    expect(await runScan(system(ctx), null, null)).toMatchObject({ imported: 0, unreadable: 1 });
    expect(await looks()).toEqual(['Couldn’t open this file']);
    expect(await runScan(system(ctx), null, null)).toMatchObject({ imported: 0, skipped: 1 });

    writeFileSync(at('sources/a.epub'), epub({ title: 'Second, mended' }));
    expect(await runScan(system(ctx), null, null)).toMatchObject({ imported: 1 });
  });

  it('notes the try before it reads the file, and forgets it when asked to stop', async () => {
    writeFileSync(at('sources/slow.epub'), epub({ title: 'Slow' }));
    // Looks at the database each time the scan asks for something: the note is there before the book.
    const seen = new Set<string>();
    const sql = new Proxy(ctx.sql, {
      apply(target, self, args) {
        const q = Reflect.apply(target as never, self, args);
        void state('slow.epub').then((s) => s && seen.add(s));
        return q;
      },
    });
    await runScan(system({ ...ctx, sql }), null, null);
    expect([...seen][0]).toBe('trying');
    await crashOn('slow.epub', 2);
    await forgetTries(ctx);
    expect(await state('slow.epub')).toBeUndefined();
  });

  it('fails a job that stopped the worker twice, but not one that was asked to stop', async () => {
    const queued: string[] = [];
    const jobs: AppCtx = {
      ...ctx,
      enqueue: async (_name: string, data: unknown) => {
        queued.push((data as { jobId: string }).jobId);
        return null;
      },
    };
    const [user] = await ctx.sql`select id from users`;
    const work = { op: 'add_book', req: { files: [], provenance, label: 'Test' } };
    const [job] = await ctx.sql<{ id: string }[]>`
      insert into jobs (kind, status, label, payload, user_id)
      values ('import', 'queued', 'Adding', ${ctx.sql.json({ work } as never)}, ${user!.id}::uuid)
      returning id`;
    const id = job!.id;
    const row = async () =>
      (await ctx.sql`select status, error, payload from jobs where id = ${id}::uuid`)[0]!;
    /** Start the job, and leave it as if the worker had died. */
    const crash = async () => {
      await runLibraryJob(system(jobs), id);
      expect((await row()).status).not.toBe('queued');
      await ctx.sql`update jobs set status = 'running', error = null where id = ${id}::uuid`;
    };

    await crash();
    await resumeLibraryJobs(system(jobs));
    expect(queued).toEqual([id]);
    // A normal stop, such as an update, doesn't count.
    await crash();
    await uncountRunningJobs(system(jobs));
    await resumeLibraryJobs(system(jobs));
    expect(queued).toEqual([id, id]);
    await crash();
    await resumeLibraryJobs(system(jobs));
    expect(queued).toEqual([id, id]);
    expect(await row()).toMatchObject({
      status: 'failed',
      error: expect.stringContaining('stopped twice'),
    });
    await runLibraryJob(system(jobs), id);
    expect((await row()).status).toBe('failed');
  });
});
