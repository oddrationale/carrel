/**
 * What a scan of a source folder adds to a book that is shared: nothing of it reaches others unless it is all
 * something they saw already, its cover included.
 */
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vite-plus/test';
import { loadConfig } from '../src/config.js';
import { connect, type Database } from '../src/db/index.js';
import { bookDetail, listBooks } from '../src/services/books.js';
import type { AppCtx, PersonCtx } from '../src/services/context.js';
import { hideEdition, shareBook } from '../src/services/sharing.js';
import { forgetTries } from '../src/worker/import.js';
import { runScan } from '../src/worker/index.js';
import { emptyLibrary, sound } from './full-library.js';
import { epub } from './make-epub.js';
import { addAccount, system, withAccess } from './people.js';

const DB = 'carrel_private_scans_test';
let admin: postgres.Sql;
let db: Database;
let app: AppCtx;
let root: string;
let owner: PersonCtx;
let reader: PersonCtx;

beforeAll(async () => {
  const url = new URL(inject('dbUrl'));
  admin = postgres(url.toString(), { max: 1, onnotice: () => {} });
  await admin.unsafe(`drop database if exists ${DB} with (force)`);
  await admin.unsafe(`create database ${DB} template ${inject('templateDb')}`);
  url.pathname = `/${DB}`;
  root = mkdtempSync(path.join(tmpdir(), 'carrel-private-scans-'));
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
  owner = (await withAccess(app, await addAccount(app, 'Ahab'))).ctx;
  reader = (await withAccess(app, await addAccount(app, 'Starbuck'))).ctx;
});

afterAll(async () => {
  await db?.close();
  await admin?.unsafe(`drop database if exists ${DB} with (force)`);
  await admin?.end();
  if (root) rmSync(root, { recursive: true, force: true });
});

const folder = (...p: string[]) => path.join(app.config.sourcesDir, 'ahab', ...p);
const put = (name: string, bytes: Buffer | string) => writeFileSync(folder(name), bytes);
const remove = (name: string) => rmSync(folder(name), { recursive: true });
const scan = () => runScan(system(app), null, null);

beforeEach(async () => {
  await emptyLibrary(app);
  rmSync(app.config.sourcesDir, { recursive: true, force: true });
  mkdirSync(folder(), { recursive: true });
  await app.sql`insert into sources (user_id, path, label) values (${owner.viewer.userId}::uuid, 'ahab', 'Books')`;
});

const picture = (file: string) =>
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=red:s=300x450',
    '-frames:v',
    '1',
    file,
  ]);
let jpg: Buffer;
const cover = () => {
  if (!jpg) {
    const file = path.join(root, 'picture.jpg');
    picture(file);
    jpg = readFileSync(file);
  }
  return jpg;
};

const sea = epub('The Grey Northern Ocean', 'A. Sailor', ['Wet.']);
const seaAgain = epub('The Grey Northern Ocean', 'A. Sailor', ['Wet, second printing.']);

/** A shared book of one scanned file. */
async function shared(name = 'sea.epub', bytes: Buffer = sea): Promise<string> {
  put(name, bytes);
  await scan();
  const id = (await listBooks(owner, {})).items[0]!.id;
  await shareBook(owner, id);
  return id;
}
const seen = async (who: PersonCtx, id: string) => (await bookDetail(who, id)).editions;
const added = async (id: string, not: string[]) =>
  (await seen(owner, id)).find((e) => !not.includes(e.id))!;

describe('a file a scan adds to a shared book', () => {
  it('brings no cover with it, also on later scans, until it is shown', async () => {
    const id = await shared();
    // (A folder with Calibre's metadata.opf is one book's, so its picture is that book's cover.)
    mkdirSync(folder('second'));
    put('second/sea.epub', seaAgain);
    put('second/metadata.opf', '<package><metadata/></package>');
    picture(folder('second', 'cover.jpg'));
    expect(await scan()).toMatchObject({ imported: 1 });
    expect((await bookDetail(owner, id)).onlyYou).toBe(1);
    expect((await bookDetail(reader, id)).coverUrl).toBeUndefined();
    await scan();
    expect((await bookDetail(reader, id)).coverUrl).toBeUndefined();
    const first = (await seen(reader, id))[0]!;
    await hideEdition(owner, (await added(id, [first.id])).id, false);
    await scan();
    expect((await bookDetail(reader, id)).coverUrl).toBeDefined();
  });

  it('gives the book its own cover when it is shown', async () => {
    const id = await shared();
    const first = (await seen(owner, id))[0]!;
    put(
      'covered.epub',
      epub('The Grey Northern Ocean', 'A. Sailor', ['Wet, with a picture.'], cover()),
    );
    await scan();
    expect((await bookDetail(reader, id)).coverUrl).toBeUndefined();
    await hideEdition(owner, (await added(id, [first.id])).id, false);
    expect((await bookDetail(reader, id)).coverUrl).toBeDefined();
    const [b] = await app.sql<
      { folder: string }[]
    >`select folder from books where id = ${id}::uuid`;
    expect(existsSync(path.join(app.config.libraryDir, b!.folder, 'cover.jpg'))).toBe(true);
  });

  it('stays private when only some of its files were seen by others', async () => {
    const one = sound(root, 'Ocean');
    const two = Buffer.concat([one, Buffer.from('private')]);
    const id = await shared('a.mp3', one);
    const [first] = await seen(reader, id);
    remove('a.mp3');
    put('b.mp3', two);
    expect(await scan()).toMatchObject({ imported: 1 });
    put('a.mp3', one);
    expect(await scan()).toMatchObject({ imported: 1 });
    // Both together are a new edition, which has a file that others never saw.
    expect((await seen(owner, id)).length).toBe(3);
    expect((await seen(reader, id)).map((e) => e.id)).toEqual([first!.id]);
  });

  it('stays private also when it is a newer version of one they see', async () => {
    const id = await shared();
    const first = (await seen(owner, id))[0]!;
    put('sea.epub', seaAgain);
    expect(await scan()).toMatchObject({ imported: 1 });
    // They keep the one they have, and the list tells its owner that there is something to share.
    expect((await seen(reader, id)).map((e) => e.id)).toEqual([first.id]);
    expect((await listBooks(owner, {})).items[0]).toMatchObject({ id, onlyYou: 1 });
    await hideEdition(owner, (await added(id, [first.id])).id, false);
    expect(await seen(reader, id)).toHaveLength(2);
  });

  it('stays private after a broken copy or a stopped worker in between', async () => {
    const id = await shared();
    put('sea.epub', 'incomplete');
    expect(await scan()).toMatchObject({ unreadable: 1 });
    put('sea.epub', seaAgain);
    // As a worker that stopped while reading it would leave things.
    await app.sql`update source_files set status = 'trying' where path = ${folder('sea.epub')}`;
    await forgetTries(app);
    expect(await scan()).toMatchObject({ imported: 1 });
    expect(await seen(reader, id)).toHaveLength(1);
    expect(await seen(owner, id)).toHaveLength(2);
  });

  it('stays private under the name of a track that others saw', async () => {
    const one = sound(root, 'Ocean');
    const two = Buffer.concat([one, Buffer.from('two')]);
    put('a.mp3', one);
    const id = await shared('b.mp3', two);
    remove('a.mp3');
    remove('b.mp3');
    put('c.mp3', Buffer.concat([one, Buffer.from('private')]));
    put('d.mp3', two);
    await scan();
    remove('d.mp3');
    put('a.mp3', one);
    renameSync(folder('c.mp3'), folder('b.mp3'));
    await scan();
    expect(await seen(reader, id)).toHaveLength(1);
  });
});

describe('a picture in an audiobook’s folder', () => {
  it('is no cover while the folder’s files are not all in one edition that others see', async () => {
    const one = sound(root, 'Ocean');
    const id = await shared('a.mp3', one);
    renameSync(folder('a.mp3'), path.join(root, 'aside'));
    put('b.mp3', Buffer.concat([one, Buffer.from('private')]));
    picture(folder('cover.jpg'));
    await scan();
    renameSync(path.join(root, 'aside'), folder('a.mp3'));
    await scan();
    await scan();
    expect((await bookDetail(reader, id)).coverUrl).toBeUndefined();
  });

  it('is no cover when one of the files can’t be read', async () => {
    const id = await shared('a.mp3', sound(root, 'Ocean'));
    put('b.mp3', 'unfinished');
    picture(folder('cover.jpg'));
    expect(await scan()).toMatchObject({ unreadable: 1 });
    await scan();
    expect((await bookDetail(reader, id)).coverUrl).toBeUndefined();
  });
});

describe('a video without any sound under an audiobook’s name', () => {
  it('is no audiobook', async () => {
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=red:s=20x20',
      '-frames:v',
      '1',
      '-c:v',
      'mjpeg',
      '-f',
      'mp4',
      folder('empty.m4b'),
    ]);
    expect(await scan()).toMatchObject({ unreadable: 1, imported: 0 });
    expect((await listBooks(owner, {})).items).toEqual([]);
  });
});
