/**
 * Scans and added files when several people have a library: each finds only their own books, and is told only
 * about those. (Two of them have source folders, put in the database: only whoever runs the server can add one.)
 */
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vite-plus/test';
import { loadConfig } from '../src/config.js';
import { connect, type Database } from '../src/db/index.js';
import { workStatus } from '../src/mcp/tasks.js';
import { addBook } from '../src/services/add-book.js';
import { listBooks } from '../src/services/books.js';
import { listNeedsLook } from '../src/services/catalog.js';
import type { AppCtx, PersonCtx } from '../src/services/context.js';
import { listSources, requestScan } from '../src/services/sources.js';
import { receiveUpload } from '../src/services/uploads.js';
import { runScan } from '../src/worker/index.js';
import { emptyLibrary } from './full-library.js';
import { epub } from './make-epub.js';
import { addAccount, system, withAccess } from './people.js';

const DB = 'carrel_scan_people_test';
let admin: postgres.Sql;
let db: Database;
let app: AppCtx;
let root: string;
/** Runs the server */
let ahab: PersonCtx;
let starbuck: PersonCtx;

beforeAll(async () => {
  const url = new URL(inject('dbUrl'));
  admin = postgres(url.toString(), { max: 1, onnotice: () => {} });
  await admin.unsafe(`drop database if exists ${DB} with (force)`);
  await admin.unsafe(`create database ${DB} template ${inject('templateDb')}`);
  url.pathname = `/${DB}`;
  root = mkdtempSync(path.join(tmpdir(), 'carrel-scan-people-'));
  const config = {
    ...loadConfig({}),
    databaseUrl: url.toString(),
    libraryDir: path.join(root, 'library'),
    sourcesDir: path.join(root, 'sources'),
    backupDir: path.join(root, 'backups'),
    uploadDir: path.join(root, 'uploads'),
  };
  db = connect(config.databaseUrl, { max: 2 });
  app = { sql: db.sql, config };
  ahab = (await withAccess(app, await addAccount(app, 'Ahab'))).ctx;
  starbuck = (await withAccess(app, await addAccount(app, 'Starbuck'))).ctx;
});

afterAll(async () => {
  await db?.close();
  await admin?.unsafe(`drop database if exists ${DB} with (force)`);
  await admin?.end();
  if (root) rmSync(root, { recursive: true, force: true });
});

beforeEach(async () => {
  await emptyLibrary(app);
  rmSync(app.config.sourcesDir, { recursive: true, force: true });
  for (const [name, c] of [
    ['ahab', ahab],
    ['starbuck', starbuck],
  ] as const) {
    mkdirSync(path.join(app.config.sourcesDir, name), { recursive: true });
    await app.sql`insert into sources (user_id, path, label) values (${c.viewer.userId}::uuid, ${name}, ${`${name}’s`})`;
  }
});

const put = (where: 'ahab' | 'starbuck', name: string, bytes: Buffer | string) =>
  writeFileSync(path.join(app.config.sourcesDir, where, name), bytes);
const scan = () => runScan(system(app), null, null);
const titles = async (c: PersonCtx) => (await listBooks(c, {})).items.map((b) => b.title).sort();
const looks = async (c: PersonCtx) =>
  (await listNeedsLook(c)).map((n) => `${n.title}: ${n.reason}`);
const editions = async (c: PersonCtx) =>
  (
    await app.sql<
      { n: number }[]
    >`select count(*)::int as n from editions e join books b on b.id = e.book_id
      where b.owner_id = ${c.viewer.userId}::uuid`
  )[0]!.n;

const sea = epub('The Grey Northern Ocean', 'A. Sailor', ['Wet.']);
const seaAgain = epub('The Grey Northern Ocean', 'A. Sailor', ['Wet, second printing.']);
const seaLike = epub('The Grey Northern Oceans', 'B. Sailor', ['Wetter.']);

describe('a scan', () => {
  it('imports for the person of each folder, also what someone else already has', async () => {
    put('ahab', 'sea.epub', sea);
    put('starbuck', 'sea.epub', sea);
    expect(await scan()).toMatchObject({ imported: 2, duplicate: 0 });
    expect(await titles(ahab)).toEqual(['The Grey Northern Ocean']);
    expect(await titles(starbuck)).toEqual(['The Grey Northern Ocean']);
    expect([await looks(ahab), await looks(starbuck)]).toEqual([[], []]);
    expect((await listSources(ahab)).map((s) => s.bookCount)).toEqual([1, 1]);
    expect(await scan()).toMatchObject({ imported: 0, skipped: 2 });
  });

  it('joins and asks about a person’s own books only', async () => {
    put('ahab', 'sea.epub', sea);
    await scan();
    // The same title, and one that looks like it: for someone else, both are just new.
    put('starbuck', 'again.epub', seaAgain);
    put('starbuck', 'like.epub', seaLike);
    expect(await scan()).toMatchObject({ imported: 2 });
    expect(await titles(starbuck)).toEqual(['The Grey Northern Ocean', 'The Grey Northern Oceans']);
    expect(await looks(starbuck)).toEqual([
      'The Grey Northern Oceans: Might be the same book as “The Grey Northern Ocean”',
    ]);
    expect(await looks(ahab)).toEqual([]);
    expect(await editions(ahab)).toBe(1);
    const [n] = await listNeedsLook(starbuck);
    const own = await listBooks(starbuck, {});
    expect(own.items.map((b) => b.id)).toContain(n!.candidateBookId);
  });

  it('leaves a shared book alone, and makes the person their own', async () => {
    put('ahab', 'sea.epub', sea);
    await scan();
    await app.sql`update books set shared_at = now()`;
    put('starbuck', 'sea.epub', sea);
    put('starbuck', 'again.epub', seaAgain);
    expect(await scan()).toMatchObject({ imported: 2, duplicate: 0 });
    expect(await editions(ahab)).toBe(1);
    expect(await editions(starbuck)).toBe(2);
  });

  it('keeps a new file on a shared book private, and lets a newer version of one follow it', async () => {
    put('ahab', 'sea.epub', sea);
    await scan();
    await app.sql`update books set shared_at = now()`;
    const hidden = async () =>
      (
        await app.sql<{ hidden: boolean }[]>`
          select e.hidden_at is not null as hidden from editions e order by e.created_at, e.id`
      ).map((e) => e.hidden);
    // The same file of theirs, with what it holds now: others have it already.
    put('ahab', 'sea.epub', seaAgain);
    await scan();
    expect(await hidden()).toEqual([false, false]);
    // One that wasn't in the folder before.
    put('ahab', 'other.epub', epub('The Grey Northern Ocean', 'A. Sailor', ['Wet, third.']));
    await scan();
    expect(await hidden()).toEqual([false, false, true]);
    // A newer version of that one stays as private as it was.
    put('ahab', 'other.epub', epub('The Grey Northern Ocean', 'A. Sailor', ['Wet, fourth.']));
    await scan();
    expect(await hidden()).toEqual([false, false, true, true]);
  });

  it('says nothing of what someone added to a person’s book', async () => {
    put('ahab', 'sea.epub', sea);
    await scan();
    await app.sql`update books set shared_at = now()`;
    // Starbuck keeps an edition of it to himself: a file Ahab finds later.
    const hash = (b: Buffer) => createHash('sha256').update(b).digest('hex');
    await app.sql`insert into editions (book_id, added_by, kind, format, title, content_hash)
      select id, ${starbuck.viewer.userId}::uuid, 'ebook', 'pdf', 'Kept quiet', ${hash(seaAgain)} from books`;
    await app.sql`update editions set format = 'pdf' where added_by is null`;
    put('ahab', 'again.epub', seaAgain);
    expect(await scan()).toMatchObject({ imported: 1, duplicate: 0 });
    // The only EPUB is the new one: the other formats are not a second copy of it.
    expect(await looks(ahab)).toEqual([]);
    await app.sql`update editions set format = 'epub' where added_by is not null`;
    await app.sql`delete from editions where title = 'The Grey Northern Ocean' and format = 'epub'`;
    await app.sql`delete from source_files where path like '%again.epub'`;
    expect(await scan()).toMatchObject({ imported: 1, duplicate: 0 });
    expect(await looks(ahab)).toEqual([]);
  });

  it('lists what a person’s folder has trouble with only for them', async () => {
    put('ahab', 'sea.epub', sea);
    put('starbuck', 'sea.epub', sea);
    put('starbuck', 'copy.epub', sea);
    put('starbuck', 'bad.epub', 'not a book');
    expect(await scan()).toMatchObject({ imported: 2, duplicate: 1, unreadable: 1 });
    expect(await looks(ahab)).toEqual([]);
    expect((await looks(starbuck)).sort()).toEqual([
      'The Grey Northern Ocean: Two copies of this ebook',
      'bad.epub: Couldn’t open this file',
    ]);
  });

  it('tells whoever asked about their own books, and how many went to others', async () => {
    put('ahab', 'sea.epub', sea);
    put('starbuck', 'secret.epub', epub('A Secret', 'A. Sailor', ['Shh.']));
    put('starbuck', 'copy.epub', epub('A Secret', 'A. Sailor', ['Shh.']));
    put('starbuck', 'bad.epub', 'not a book');
    const job = await requestScan(ahab);
    await runScan(system(app), job.id, null);
    const text = (await workStatus(ahab, job.id))!.result!.text;
    expect(text).toContain('Added 1 item:');
    expect(text).toContain('The Grey Northern Ocean');
    expect(text).toContain('Added 1 item from other people’s folders');
    expect(text).not.toMatch(/Secret|second cop|couldn’t be read/);
    const [row] = await app.sql<
      { result: object }[]
    >`select result from jobs where id = ${job.id}::uuid`;
    const theirs = await app.sql<
      { id: string }[]
    >`select id from books where owner_id = ${starbuck.viewer.userId}::uuid`;
    for (const b of theirs) expect(JSON.stringify(row!.result)).not.toContain(b.id);
    expect(await workStatus(starbuck, job.id)).toBeNull();
  });
});

describe('adding a file', () => {
  const add = async (c: PersonCtx, bytes: Buffer) => {
    const up = await receiveUpload(c, 'x.epub', new Blob([new Uint8Array(bytes)]).stream());
    return addBook(c, { files: [up.id], provenance: { madeBy: 'owner' }, label: 'Agent' });
  };

  it('is refused only when the person has it themselves', async () => {
    const first = await add(ahab, sea);
    const second = await add(starbuck, sea);
    expect(second).toMatchObject({ newBook: true, secondCopy: false });
    expect(second.bookId).not.toBe(first.bookId);
    await expect(add(starbuck, sea)).rejects.toThrow(`(book_id: ${second.bookId})`);
    await app.sql`update books set deleted_at = now() where id = ${second.bookId}::uuid`;
    await expect(add(starbuck, sea)).rejects.toThrow('in the trash');
    expect(await editions(ahab)).toBe(1);
  });

  /** Their context, where this happens to the library just before anything is saved. */
  const meanwhile = (c: PersonCtx, change: () => Promise<unknown>): PersonCtx => ({
    ...c,
    sql: new Proxy(app.sql, {
      get: (target, key) =>
        key !== 'begin'
          ? Reflect.get(target, key)
          : async (work: (tx: postgres.TransactionSql) => unknown) => {
              await change();
              return target.begin(work);
            },
    }) as postgres.Sql,
  });
  const inLibrary = () =>
    readdirSync(app.config.libraryDir, { recursive: true, withFileTypes: true })
      .filter((f) => f.isFile() && f.name.endsWith('.epub'))
      .map((f) => f.name);

  it.each([
    ['its folder moved', (id: string) => app.sql`update books set folder = 'x' where id = ${id}`],
    ['trashed', (id: string) => app.sql`update books set deleted_at = now() where id = ${id}`],
  ])('leaves nothing behind when the book it belongs to is %s meanwhile', async (_, change) => {
    const { bookId } = await add(ahab, sea);
    const before = inLibrary();
    expect(before).toHaveLength(1);
    await expect(
      add(
        meanwhile(ahab, () => change(bookId)),
        seaAgain,
      ),
    ).rejects.toThrow('was moved or removed');
    expect(await editions(ahab)).toBe(1);
    expect(inLibrary()).toEqual(before);
  });
});
