/**
 * Which files go for good with someone who was removed 30 days ago, and that they do: files they had hidden, files and
 * folders that can't be cleared at once, and names that are nearly the same. (The rest: leaving.test.ts.)
 */
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { FileMoves } from '../src/services/file-moves.js';
import { sweepFolders } from '../src/services/leaving.js';
import { listPeople, removePerson } from '../src/services/people.js';
import { hideEdition, shareDerived } from '../src/services/sharing.js';
import { moveToBucket } from '../src/services/storage.js';
import { runScan } from '../src/worker/index.js';
import { addTo, filesAreRight, finds, place, rowsAreRight, shelfOf, sweep } from './added-world.js';
import {
  asOther,
  asOwner,
  asThird,
  ctx,
  library,
  other,
  owner,
  settle,
  third,
} from './access-world.js';
import { added, s3, useWorld } from './files-apart.js';
import { epub } from './make-epub.js';
import { system } from './people.js';
import {
  folderOf,
  gift,
  own,
  ownFolder,
  prepare,
  removedFor,
  run,
  secret,
  whatStays,
} from './leaving-world.js';

useWorld('leaving_files');

describe('what they had hidden', () => {
  beforeEach(() => prepare('on disk'));

  const sizeOf = async (...editions: string[]) =>
    (
      await ctx.sql<{ size: number }[]>`
        select sum(size_bytes)::float8 as size from files where edition_id = any(${editions}::uuid[])`
    )[0]!.size;
  const editionCalled = async (title: string) =>
    (await ctx.sql<{ id: string }[]>`select id from editions where title = ${title}`)[0]!.id;

  it('is said before they are removed, as how many files and how big, never which', async () => {
    const { people } = await asOwner('GET', '/people');
    const pip = people.find((p: { id: string }) => p.id === other.id);
    // The one they hid on their own shared book, and the one they kept to themselves on the owner's. Not the file
    // they shared there that the owner hid: the owner can open that one, and it stays.
    expect(pip.onlyTheirs).toEqual({
      files: 2,
      sizeBytes: await sizeOf(secret, added.draft),
    });
    expect(JSON.stringify(people)).not.toMatch(/hidden reading|draft/i);
    // Nothing to say about someone who keeps nothing in books that stay.
    await ctx.sql`delete from editions where id = ${await editionCalled('Daggoo’s draft')}`;
    const after = await listPeople(owner.ctx);
    expect(after.find((p) => p.id === third.id)).not.toHaveProperty('onlyTheirs');
  });

  it('goes, but not what others added that they hid, and notes they shared about it stay', async () => {
    const theirs = [await editionCalled('Daggoo aloud'), await editionCalled('Ishmael aloud')];
    for (const e of theirs) await hideEdition(other.ctx, e, true);
    const { id: note } = await asOther('POST', `/books/${gift}/derived`, {
      kind: 'summary',
      title: 'Pip on a reading',
      format: 'markdown',
      body: 'As heard.',
      provenance: { madeBy: 'owner' },
      sources: [secret],
      scope: { editionId: secret, chapter: 'One' },
    });
    await shareDerived(other.ctx, note, true);
    await removedFor(31);
    expect(await run()).toBe(1);
    await settle();
    await filesAreRight({ s3 });
    await rowsAreRight();
    // Someone else's file doesn't go because Pip hid it.
    expect(await ctx.sql`select 1 from editions where id = any(${theirs}::uuid[])`).toHaveLength(2);
    const [kept] =
      await ctx.sql`select owner_id, sources, scope from derived_items where id = ${note}`;
    expect(kept!.owner_id).toBe(owner.id);
    expect(JSON.stringify(kept)).not.toContain(secret);
    const { shared } = await asThird('GET', `/books/${gift}/derived`);
    expect(shared.map((i: { title: string }) => i.title)).toContain('Pip on a reading');
  });
});

/** Where an edition's file is on disk. */
const onDisk = async (edition: string) => {
  const [f] = await ctx.sql<{ folder: string; rel: string }[]>`
    select b.folder, f.rel_path as rel from files f join editions e on e.id = f.edition_id
    join books b on b.id = e.book_id where e.id = ${edition}`;
  return path.join(ctx.config.libraryDir, f!.folder, f!.rel);
};
const jsonOf = async (book: string) =>
  readFileSync(path.join(await folderOf(book), 'book.json'), 'utf8');
const leave = async (who: typeof other) => {
  await removePerson(owner.ctx, who.id);
  await ctx.sql`update users set removed_at = now() - interval '31 days' where id = ${who.id}`;
  expect(await run()).toBe(1);
  await settle();
};

describe('deleted files that can’t be cleared at once', () => {
  beforeEach(() => prepare('on disk'));

  it('stay noted until they are gone and book.json no longer names them, and no warning names them', async () => {
    const files = [await onDisk(secret), await onDisk(added.draft)];
    const folders = [...new Set(files.map((f) => path.dirname(f)))];
    const said: string[] = [];
    const spies = (['warn', 'error'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation((...args) => void said.push(args.join(' '))),
    );
    for (const f of folders) chmodSync(f, 0o500);
    try {
      await leave(other);
      // The account is gone, and the files aren't yet.
      expect(await ctx.sql`select 1 from users where id = ${other.id}`).toHaveLength(0);
      for (const f of files) expect(existsSync(f)).toBe(true);
      await sweepFolders(system(ctx));
      expect(await ctx.sql`select 1 from removed_files where path is not null`).not.toHaveLength(0);
    } finally {
      for (const f of folders) chmodSync(f, 0o700);
      for (const spy of spies) spy.mockRestore();
    }
    expect(said.join('\n')).toContain('could not clear a file');
    expect(said.join('\n')).not.toMatch(/hidden reading|draft|The Gift|Nights|\.mp3|\.epub/i);
    await sweepFolders(system(ctx));
    for (const f of files) expect(existsSync(f)).toBe(false);
    expect(await jsonOf(gift)).not.toContain(secret);
    expect(await jsonOf(library.book)).not.toContain(added.draft);
    expect(await ctx.sql`select 1 from removed_files`).toHaveLength(0);
    // (Moving the owner's own draft out left a second name behind, which does no harm.)
    await filesAreRight({ s3, strays: true });
  });

  it('are cleared another day when the server stops as soon as the book is handed on', async () => {
    const file = await onDisk(secret);
    const spies = [
      vi.spyOn(FileMoves.prototype, 'finish').mockResolvedValue(),
      vi.spyOn(FileMoves.prototype, 'erase').mockRejectedValue(new Error('Stopped here.')),
    ];
    try {
      await leave(other);
      expect(existsSync(file)).toBe(true);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    await sweepFolders(system(ctx));
    expect(existsSync(file)).toBe(false);
    expect(await jsonOf(gift)).not.toContain(secret);
    expect(await ctx.sql`select 1 from removed_files`).toHaveLength(0);
  });

  it('are cleared from where they are when the book’s folder is renamed meanwhile', async () => {
    const file = await onDisk(secret);
    const spies = [
      vi.spyOn(FileMoves.prototype, 'finish').mockResolvedValue(),
      vi.spyOn(FileMoves.prototype, 'erase').mockRejectedValue(new Error('Stopped here.')),
    ];
    try {
      await leave(other);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    const from = await folderOf(gift);
    let sweeping: Promise<void> | undefined;
    // As an edit of the title does, while the sweep waits for the book.
    await ctx.sql.begin(async (tx) => {
      await tx`select 1 from books where id = ${gift} for update`;
      sweeping = sweepFolders(system(ctx));
      await expect
        .poll(
          async () =>
            (
              await ctx.sql`select 1 from pg_stat_activity
                where datname = current_database() and wait_event_type = 'Lock'`
            ).length,
        )
        .toBeGreaterThan(0);
      renameSync(from, `${from} again`);
      await tx`update books set folder = folder || ' again' where id = ${gift}`;
    });
    await sweeping;
    expect(existsSync(path.join(`${from} again`, path.relative(from, file)))).toBe(false);
    expect(await jsonOf(gift)).not.toContain(secret);
    expect(await ctx.sql`select 1 from removed_files`).toHaveLength(0);
  });
});

describe('a file that someone else added, when two people leave one after the other', () => {
  beforeEach(() => prepare('on disk'));

  const daggoos = async () =>
    (await ctx.sql<{ id: string }[]>`select id from editions where title = 'Daggoo aloud'`)[0]!.id;

  it.each(['the one who added it', 'whose book it is'])(
    'stays, with the book’s owner hiding it, when %s leaves first',
    async (first) => {
      const file = await daggoos();
      const at = await onDisk(file);
      await hideEdition(other.ctx, file, true);
      for (const who of first === 'whose book it is' ? [other, third] : [third, other]) {
        await leave(who);
        // Nothing says it goes with whoever has the book now.
        const still = (await listPeople(owner.ctx)).find((p) => p.id === other.id);
        if (still && !still.removedAt) expect(still.onlyTheirs?.files).toBe(2);
      }
      expect(existsSync(at)).toBe(true);
      // The next one with the book sees it, still hidden, and nothing that either had kept to themselves.
      expect((await finds(asOwner, gift)).files).toEqual([
        'Daggoo aloud (hidden)',
        'Ishmael aloud',
        'The Gift',
      ]);
      await expect(asOwner('GET', `/editions/${secret}`)).rejects.toThrow('404');
      expect(
        await ctx.sql`select title from editions where title in ('Pip’s hidden reading', 'Pip’s draft', 'Daggoo’s draft')`,
      ).toHaveLength(0);
      await filesAreRight({ s3 });
    },
  );
});

describe('what others had with a file that is deleted', () => {
  beforeEach(() => prepare('on disk'));

  it('stays, but for their place in it, which goes as when a file is removed by itself', async () => {
    const places = async (edition: string) =>
      (
        await ctx.sql`select 1 from progress where user_id = ${third.id} and edition_id = ${edition}`
      ).length;
    // While both could be opened.
    await hideEdition(other.ctx, secret, false);
    const [aloud] = await ctx.sql<
      { id: string }[]
    >`select id from editions where title = 'Ishmael aloud'`;
    for (const e of [secret, aloud!.id]) await asThird('PUT', `/progress/${e}`, place(e, 0.3));
    await asThird('POST', '/cards', {
      bookId: gift,
      question: 'Daggoo heard?',
      answer: 'Yes',
      source: { label: 'One', locator: { editionId: secret, fraction: 0.1 } },
    });
    const { id: note } = await asThird('POST', `/books/${gift}/derived`, {
      kind: 'summary',
      title: 'Daggoo on the reading',
      format: 'markdown',
      body: 'As heard.',
      provenance: { madeBy: 'owner' },
      sources: [secret],
      scope: { editionId: secret, chapter: 'One' },
    });
    await hideEdition(other.ctx, secret, true);
    expect(await places(secret)).toBe(1);
    await leave(other);
    expect(await places(secret)).toBe(0);
    expect((await finds(asThird, gift)).cards).toContain('Daggoo heard?');
    expect((await asThird('GET', `/derived/${note}`)).title).toBe('Daggoo on the reading');
    // The same as removing a file does today.
    await asOwner('DELETE', `/editions/${aloud!.id}`);
    expect(await places(aloud!.id)).toBe(0);
  });
});

describe.each(['on disk', 'in the bucket'] as const)(
  'names that differ only in case, with files %s',
  (where) => {
    beforeEach(() => prepare(where));

    it('are two files: the hidden one goes and the other stays', async () => {
      const hidden = await addTo(asOther, gift, 'Hidden file.mp3', 'Hidden file');
      const shown = await addTo(asOther, gift, 'HIDDEN FILE.mp3', 'HIDDEN FILE');
      // (Both start hidden.)
      await hideEdition(other.ctx, shown, false);
      const [a, b] = [await onDisk(hidden), await onDisk(shown)];
      expect(a).not.toBe(b);
      expect(a.toLowerCase()).toBe(b.toLowerCase());
      if (where === 'in the bucket') {
        await moveToBucket(system(ctx), { settleMs: -1000 });
        await sweep();
      }
      await leave(other);
      expect(existsSync(a)).toBe(false);
      expect(existsSync(b)).toBe(where === 'on disk');
      expect(await ctx.sql`select 1 from removed_files`).toHaveLength(0);
      if (where === 'in the bucket') await sweep();
      await filesAreRight({ s3 });
    });
  },
);

describe('a name that the database has in other case', () => {
  beforeEach(() => prepare('on disk'));

  it('is kept when it is the same file, as on a disk that ignores case, and cleared when not', async () => {
    const named = await onDisk(secret);
    const other = path.join(path.dirname(named), path.basename(named).toUpperCase());
    expect(other).not.toBe(named);
    const clear = async () => {
      const moves = new FileMoves(ctx.config.libraryDir);
      moves.drop(other);
      await moves.finish(ctx);
    };
    linkSync(named, other);
    await clear();
    expect(existsSync(other)).toBe(true);
    rmSync(other);
    writeFileSync(other, 'another');
    await clear();
    expect(existsSync(other)).toBe(false);
    expect(existsSync(named)).toBe(true);
  });
});

describe('folders', () => {
  beforeEach(() => prepare('on disk'));

  it('of theirs that can’t be cleared at once are cleared another day', async () => {
    await removedFor(31);
    // The disk refuses.
    chmodSync(ownFolder, 0o500);
    try {
      expect(await run()).toBe(1);
      expect(existsSync(ownFolder)).toBe(true);
      expect(await ctx.sql`select folder from removed_folders`).toHaveLength(1);
      await sweepFolders(system(ctx));
      expect(existsSync(ownFolder)).toBe(true);
    } finally {
      chmodSync(ownFolder, 0o700);
    }
    await sweepFolders(system(ctx));
    await whatStays();
  });

  it('are left alone when a book has them now', async () => {
    const [b] = await ctx.sql<{ folder: string }[]>`select folder from books where id = ${own}`;
    const author = path.dirname(b!.folder);
    await ctx.sql`insert into removed_folders (folder) values (${b!.folder}), (${author}), (${b!.folder + '/.'}), ('Nobody/Here')`;
    await sweepFolders(system(ctx));
    expect(existsSync(ownFolder)).toBe(true);
    expect(await ctx.sql`select 1 from removed_folders`).toHaveLength(0);
    await filesAreRight({ s3 });
  });

  it('they had as sources stay as they are, and can be someone else’s then', async () => {
    const dir = path.join(ctx.config.sourcesDir, 'pip');
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'sea.epub');
    const bytes = epub('The Sea', 'A. Sailor', ['Wet.']);
    writeFileSync(file, bytes);
    const source = await asOwner('POST', '/sources', { path: 'pip', personId: other.id });
    expect(source.person).toEqual({ id: other.id, name: other.name, removed: false });
    await runScan(system(ctx), null, source.id);
    expect((await shelfOf(asOther)).books).toContain('The Sea');
    await removedFor(31);
    expect(await run()).toBe(1);
    expect(existsSync(file)).toBe(true);
    expect((await asOwner('GET', '/sources')).map((s: any) => s.id)).not.toContain(source.id);
    expect(await ctx.sql`select 1 from source_files where path like ${`${dir}%`}`).toHaveLength(0);
    // The same folder, for the third.
    const again = await asOwner('POST', '/sources', { path: 'pip', personId: third.id });
    await runScan(system(ctx), null, again.id);
    expect((await shelfOf(asThird)).books).toContain('The Sea');
    expect((await shelfOf(asOwner)).books).not.toContain('The Sea');
  });
});

describe('when the server dies before the files are cleared', () => {
  it('every file is where the library says, and their own folders are cleared later', async () => {
    await prepare('on disk');
    await removedFor(31);
    vi.spyOn(FileMoves.prototype as any, 'clear').mockResolvedValue(undefined);
    expect(await run()).toBe(1);
    vi.restoreAllMocks();
    await sweepFolders(system(ctx));
    await filesAreRight({ strays: true, s3 });
    await rowsAreRight();
    expect(existsSync(ownFolder)).toBe(false);
  });
});
