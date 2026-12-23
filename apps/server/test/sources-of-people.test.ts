/**
 * Source folders that go to a chosen person's library, and that two people's can't overlap, whatever leads there.
 * (What a scan does with each person's files: scan-people.test.ts.)
 */
import { mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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
import { listBooks } from '../src/services/books.js';
import type { PersonCtx } from '../src/services/context.js';
import { bringBack, removePerson } from '../src/services/people.js';
import { deleteBook } from '../src/services/catalog.js';
import * as walking from '../src/worker/scan.js';
import * as importing from '../src/worker/import.js';
import { runScan } from '../src/worker/index.js';
import {
  asOther,
  asOwner,
  ctx,
  other,
  owner,
  reset,
  startWorld,
  stopWorld,
  third,
} from './access-world.js';
import { epub } from './make-epub.js';
import { system, type TestPerson } from './people.js';

beforeAll(() => startWorld('sources_of_people'));
afterAll(stopWorld);
afterEach(() => vi.restoreAllMocks());

const dir = (...p: string[]) => path.join(ctx.config.sourcesDir, ...p);
const put = (at: string, title: string) =>
  writeFileSync(dir(at), epub(title, 'A. Sailor', [`${title}.`]));
beforeEach(async () => {
  await reset();
  await ctx.sql`delete from sources`;
  await ctx.sql`delete from source_files`;
  rmSync(ctx.config.sourcesDir, { recursive: true, force: true });
  for (const d of ['pip/novels', 'pippin', 'daggoo', 'shared/deep/deeper'])
    mkdirSync(dir(d), { recursive: true });
});

const add = async (at: string, p: TestPerson | null) =>
  (await asOwner('POST', '/sources', { path: at, ...(p ? { personId: p.id } : {}) })) as any;
const refused = (at: string, p: TestPerson | null) =>
  add(at, p).then(
    () => 'added',
    (e: Error) => JSON.parse(e.message.slice(4)).error.code as string,
  );
const scan = (id: string | null = null) => runScan(system(ctx), null, id);
const titles = async (c: PersonCtx) =>
  (await listBooks(c, {})).items
    .map((b) => b.title)
    .filter((t) => !t.startsWith('Zanzibar'))
    .sort();

describe('a folder for someone', () => {
  it('fills their library, and nobody else hears of it but whoever runs the server', async () => {
    put('pip/sea.epub', 'The Sea');
    const s = await add('pip', other);
    expect(s.person).toEqual({ id: other.id, name: other.name, removed: false });
    await scan();
    expect(await titles(other.ctx)).toEqual(['The Sea']);
    expect(await titles(owner.ctx)).toEqual([]);
    const listed = (await asOwner('GET', '/sources')) as any[];
    expect(listed.map((x) => [x.person.name, x.bookCount])).toEqual([['Pip', 1]]);
    // Without anyone chosen it's for whoever adds it.
    expect((await add('daggoo', null)).person.id).toBe(owner.id);
    await expect(asOther('GET', '/sources')).rejects.toThrow('403');
    await expect(asOther('POST', '/sources', { path: 'shared' })).rejects.toThrow('403');
  });

  it('is only for someone who is here', async () => {
    expect(await refused('pip', { ...other, id: '00000000-0000-4000-8000-000000000000' })).toBe(
      'not_found',
    );
    await removePerson(owner.ctx, other.id);
    expect(await refused('pip', other)).toBe('not_found');
  });

  it('waits while they are removed, also halfway through, and goes on when they are back', async () => {
    for (const t of ['A', 'B', 'C']) put(`pip/${t}.epub`, `Sea ${t}`);
    const s = await add('pip', other);
    // They are removed while the first file is being added.
    const real = importing.importUnit;
    const spy = vi.spyOn(importing, 'importUnit').mockImplementation(async (...args) => {
      const r = await real(...args);
      await removePerson(owner.ctx, other.id);
      return r;
    });
    await scan(s.id);
    expect(spy).toHaveBeenCalledTimes(1);
    // Nothing is wrong with it, and it isn't looked at again.
    const state = async () => ({
      ...(await ctx.sql`select status, error, last_scan_at from sources where id = ${s.id}`)[0]!,
    });
    const waiting = await state();
    expect(waiting).toMatchObject({ status: 'idle', error: null });
    expect(await scan(s.id)).toMatchObject({ imported: 0 });
    expect(await state()).toEqual(waiting);
    vi.restoreAllMocks();
    await expect(asOwner('POST', '/sources/scan', { sourceId: s.id })).rejects.toThrow(
      'person_removed',
    );
    await bringBack(owner.ctx, other.id);
    expect(await scan(s.id)).toMatchObject({ imported: 2, skipped: 1 });
    expect(await titles(other.ctx)).toEqual(['Sea A', 'Sea B', 'Sea C']);
  });
});

describe('two people’s folders', () => {
  it('can’t be the same or inside each other, in either direction', async () => {
    await add('pip', other);
    expect(await refused('pip', third)).toBe('already_exists');
    expect(await refused('pip/novels', third)).toBe('overlaps');
    expect(await refused('.', third)).toBe('overlaps');
    expect(await refused('daggoo/../pip/novels', third)).toBe('overlaps');
    expect(await refused('./pip/', null)).toBe('already_exists');
    expect(await refused(dir('pip/novels'), null)).toBe('overlaps');
    // A name that only begins the same is another folder. And one's own can be inside each other.
    expect(await refused('pippin', third)).toBe('added');
    expect(await refused('pip/novels', other)).toBe('added');
  });

  it('can’t be led into each other by links', async () => {
    symlinkSync(dir('pip'), dir('elsewhere'));
    symlinkSync(dir('shared/deep'), dir('short'));
    await add('pip', other);
    expect(await refused('elsewhere', third)).toBe('already_exists');
    expect(await refused('elsewhere/novels', third)).toBe('overlaps');
    await add('short', other);
    expect(await refused('shared', third)).toBe('overlaps');
    expect(await refused('shared/deep/deeper', third)).toBe('overlaps');
  });

  it('are still each other’s way while one of them is removed', async () => {
    await add('pip', other);
    await removePerson(owner.ctx, other.id);
    expect(await refused('pip/novels', third)).toBe('overlaps');
  });

  it('added at once can’t both get in', async () => {
    for (let i = 0; i < 5; i++) {
      await ctx.sql`delete from sources`;
      const both = await Promise.all([refused('pip', other), refused('pip/novels', third)]);
      expect(both.sort()).toEqual(['added', 'overlaps']);
    }
  });

  it('that a link brought together later add nothing until they are apart', async () => {
    put('pip/sea.epub', 'The Sea');
    const a = await add('pip', other);
    const b = await add('daggoo', third);
    // Daggoo's folder becomes a link to Pip's.
    renameSync(dir('daggoo'), dir('was'));
    symlinkSync(dir('pip'), dir('daggoo'));
    for (const s of [a, b]) await scan(s.id);
    expect(await titles(third.ctx)).toEqual([]);
    expect(await titles(other.ctx)).toEqual([]);
    const listed = (await asOwner('GET', '/sources')) as any[];
    expect(listed.map((s) => s.status)).toEqual(['error', 'error']);
    expect(listed[1].error).toContain('overlaps with “pip”, whose books go to Pip');
    rmSync(dir('daggoo'));
    renameSync(dir('was'), dir('daggoo'));
    await scan();
    expect(await titles(other.ctx)).toEqual(['The Sea']);
    expect(await titles(third.ctx)).toEqual([]);
  });

  it('leaves a replacement link outside Sources alone, including between listing and importing', async () => {
    const outside = ctx.config.workDir;
    const src = await add('pip', other);
    put('pip/sea.epub', 'Inside');
    writeFileSync(path.join(outside, 'sea.epub'), epub('Outside', 'A. Sailor', ['Outside.']));
    const walk = walking.walkUnits;
    vi.spyOn(walking, 'walkUnits').mockImplementationOnce(async (root) => {
      const units = await walk(root);
      renameSync(dir('pip'), dir('was'));
      symlinkSync(outside, dir('pip'));
      return units;
    });
    await scan(src.id);
    await scan(src.id);
    expect(await titles(other.ctx)).toEqual([]);
    expect((await asOwner('GET', '/sources'))[0].status).toBe('error');
  });

  it('distinguishes case only on disks where the directories are different', async () => {
    await add('pip', other);
    try {
      mkdirSync(dir('PIP'));
    } catch {
      expect(await refused('PIP', third)).not.toBe('added');
      return;
    }
    expect(await refused('PIP', third)).toBe('added');
  });

  it('a link inside a folder isn’t followed', async () => {
    put('pip/sea.epub', 'The Sea');
    symlinkSync(dir('pip'), dir('daggoo/more'));
    symlinkSync(dir('pip/sea.epub'), dir('daggoo/sea.epub'));
    await add('daggoo', third);
    await scan();
    expect(await titles(third.ctx)).toEqual([]);
  });
});

describe('a source that is removed and added again', () => {
  it('stops a scan of the old assignment before it reads for the new one', async () => {
    put('pip/sea.epub', 'The Sea');
    const src = await add('pip', other);
    const walk = walking.walkUnits;
    vi.spyOn(walking, 'walkUnits').mockImplementationOnce(async (root) => {
      const units = await walk(root);
      await asOwner('DELETE', `/sources/${src.id}`);
      await add('pip', third);
      return units;
    });
    await scan(src.id);
    await scan();
    expect(await titles(other.ctx)).toEqual([]);
    expect(await titles(third.ctx)).toEqual(['The Sea']);
  });

  it('finds its books again, without a second copy or a question', async () => {
    put('pip/sea.epub', 'The Sea');
    const s = await add('.', null);
    await scan();
    expect(await titles(owner.ctx)).toEqual(['The Sea']);
    await asOwner('DELETE', `/sources/${s.id}`);
    // Narrower now, so there is room for someone else's beside it.
    const again = await add('pip', null);
    expect(await refused('daggoo', other)).toBe('added');
    expect(await scan(again.id)).toMatchObject({ imported: 0 });
    expect(await titles(owner.ctx)).toEqual(['The Sea']);
    const looks = await ctx.sql`select title from needs_look where title = 'The Sea'`;
    expect(looks).toHaveLength(0);
    expect(((await asOwner('GET', '/sources')) as any[])[0].bookCount).toBe(1);
  });

  it('for someone else brings them their own, also what the one before deleted for good', async () => {
    put('pip/sea.epub', 'The Sea');
    const s = await add('pip', other);
    await scan();
    const [b] = await ctx.sql<{ id: string }[]>`select id from books where owner_id = ${other.id}`;
    await asOther('DELETE', `/books/${b!.id}`);
    await deleteBook(ctx, b!.id);
    // Pip deleted it for good: it doesn't come back to them.
    expect(await scan()).toMatchObject({ imported: 0 });
    expect(await titles(other.ctx)).toEqual([]);
    await asOwner('DELETE', `/sources/${s.id}`);
    await add('pip', third);
    await scan();
    expect(await titles(third.ctx)).toEqual(['The Sea']);
    expect(await titles(other.ctx)).toEqual([]);
  });

  it('still leaves out what whoever runs the server deleted before there were others', async () => {
    put('pip/sea.epub', 'The Sea');
    await add('pip', null);
    await scan();
    const [b] = await ctx.sql<{ id: string }[]>`select id from books where title = 'The Sea'`;
    await asOwner('DELETE', `/books/${b!.id}`);
    await deleteBook(ctx, b!.id);
    await ctx.sql`update source_files set removed_for = null`;
    expect(await scan()).toMatchObject({ imported: 0 });
    expect(await titles(owner.ctx)).toEqual([]);
  });
});
