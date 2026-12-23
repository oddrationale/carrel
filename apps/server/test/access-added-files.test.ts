/**
 * No book file is lost when people's files move apart: when a shared book stops being shared, is deleted for good,
 * joined into a private one or split, or one file is removed. Each of these is stopped at every step on the way,
 * and must then have changed nothing, and work when it's done again. Here with files on disk.
 */
import { createHash } from 'node:crypto';
import {
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import type postgres from 'postgres';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { removeEdition, removeReplacedAudio } from '../src/services/editions.js';
import { FileMoves, placeNew } from '../src/services/file-moves.js';
import { finishFolderMoves, moveBookFolder } from '../src/services/library.js';
import { mergeBooks, separateEdition } from '../src/services/move-editions.js';
import { stopSharingBook } from '../src/services/sharing.js';
import { withStoredFile } from '../src/services/storage.js';
import { deleteFromTrash } from '../src/services/trash.js';
import { finds, ownBookOf } from './added-world.js';
import {
  asOther,
  asOwner,
  ctx,
  everyRow,
  library,
  other,
  owner,
  sendEpub,
  settle,
} from './access-world.js';
import {
  added,
  CHANGES,
  inOnePiece,
  start,
  stoppedAnywhere,
  THEIRS,
  titles,
  useWorld,
} from './files-apart.js';
import { system } from './people.js';

/** Some disks have no second names for files. */
const disk = vi.hoisted(() => ({ links: true }));
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>();
  return {
    ...fs,
    link: (from: string, to: string) =>
      disk.links
        ? fs.link(from, to)
        : Promise.reject(Object.assign(new Error('EPERM: no links'), { code: 'EPERM' })),
  };
});

useWorld('added_files');
afterEach(() => {
  disk.links = true;
});

stoppedAnywhere('on disk');

describe('a disk', () => {
  beforeEach(async () => {
    await start('on disk');
    await settle();
  });

  it('that isn’t there changes nothing, and nobody loses a file to it', async () => {
    const [b] = await ctx.sql<{ folder: string }[]>`
      select folder from books where id = ${library.book}::uuid`;
    const at = path.join(ctx.config.libraryDir, b!.folder);
    renameSync(at, `${at} away`);
    const before = await everyRow();
    await expect(stopSharingBook(owner.ctx, library.book)).rejects.toThrow(
      'folder of a book is missing',
    );
    await expect(separateEdition(other.ctx, added.audio)).rejects.toThrow('is missing');
    expect(await everyRow()).toEqual(before);
    await asOwner('DELETE', `/books/${library.book}`);
    await expect(deleteFromTrash(owner.ctx, library.book)).rejects.toThrow('is missing');
    renameSync(`${at} away`, at);
    await deleteFromTrash(owner.ctx, library.book);
    expect((await finds(asOther, await ownBookOf(asOther))).files).toEqual(THEIRS);
    await inOnePiece();
  });

  it('without second names for files gets copies', async () => {
    disk.links = false;
    for (const { first, who, run, left } of CHANGES) {
      await start('on disk');
      await first?.();
      await run(who());
      await inOnePiece();
      expect(await titles()).toEqual([...left].sort());
    }
  });

  it('without second names keeps files apart that get the same name at the same moment', async () => {
    disk.links = false;
    const dir = path.join(ctx.config.workDir, 'same-moment');
    mkdirSync(path.join(dir, 'from'), { recursive: true });
    const texts = ['Stubb', 'Flask', 'Starbuck'];
    for (const t of texts) writeFileSync(path.join(dir, 'from', t), `${t} wrote this.`);
    const placed = await Promise.all(
      texts.map((t) => placeNew(path.join(dir, 'from', t), path.join(dir, 'to'), 'Twice.epub')),
    );
    expect(placed.map((f) => path.basename(f)).sort()).toEqual([
      'Twice 2.epub',
      'Twice 3.epub',
      'Twice.epub',
    ]);
    for (const [i, f] of placed.entries())
      expect(readFileSync(f, 'utf8')).toBe(`${texts[i]} wrote this.`);
    expect(readdirSync(path.join(dir, 'to'))).toHaveLength(3);
  });

  it('that lost one file doesn’t give its row another file of that name in the book it joins', async () => {
    const sameName = async (book: string, text: string) =>
      (
        await asOwner('POST', `/books/${book}/editions`, {
          files: [{ upload: await sendEpub(asOwner, text) }],
          title: 'Twice',
        })
      ).id as string;
    const lost = await sameName(library.book, 'Stubb');
    const kept = await sameName(library.other, 'Flask');
    await settle();
    const placeOf = async (edition: string) => {
      const [f] = await ctx.sql<{ at: string }[]>`
        select b.folder || '/' || f.rel_path as at from files f join editions e on e.id = f.edition_id
          join books b on b.id = e.book_id where e.id = ${edition}::uuid`;
      return path.join(ctx.config.libraryDir, f!.at);
    };
    expect(path.basename(await placeOf(lost))).toBe(path.basename(await placeOf(kept)));
    const whole = createHash('sha256')
      .update(readFileSync(await placeOf(kept)))
      .digest('hex');
    renameSync(await placeOf(lost), path.join(ctx.config.workDir, 'lost-twice.epub'));
    await mergeBooks(owner.ctx, library.book, library.other);
    // Two rows never name one file: taking the lost one out would take the other's file with it.
    expect(await placeOf(lost)).not.toBe(await placeOf(kept));
    await removeEdition(owner.ctx, lost);
    expect(
      createHash('sha256')
        .update(readFileSync(await placeOf(kept)))
        .digest('hex'),
    ).toBe(whole);
  });

  it('goes on where a move stopped halfway: the same place, and no second copy', async () => {
    const root = path.join(ctx.config.workDir, 'halfway');
    for (const d of ['from', 'to']) mkdirSync(path.join(root, d), { recursive: true });
    writeFileSync(path.join(root, 'from', 'Once.epub'), 'Queequeg wrote this.');
    // As a move leaves it that made the new place and never heard that it was saved.
    linkSync(path.join(root, 'from', 'Once.epub'), path.join(root, 'to', 'Once.epub'));
    const moves = new FileMoves(root);
    expect(await moves.place('from', 'to', 'Once.epub', 'spare')).toBe('Once.epub');
    await moves.finish();
    expect(readdirSync(path.join(root, 'to'))).toEqual(['Once.epub']);
    expect(readFileSync(path.join(root, 'to', 'Once.epub'), 'utf8')).toBe('Queequeg wrote this.');
    expect(existsSync(path.join(root, 'from', 'Once.epub'))).toBe(false);
    // Another file of that name is something else: then it gets a place of its own, and both stay whole.
    writeFileSync(path.join(root, 'from', 'Once.epub'), 'Tashtego wrote this.');
    const again = new FileMoves(root);
    expect(await again.place('from', 'to', 'Once.epub', 'spare')).toBe('spare/Once.epub');
    await again.finish();
    expect(readFileSync(path.join(root, 'to', 'Once.epub'), 'utf8')).toBe('Queequeg wrote this.');
    expect(readFileSync(path.join(root, 'to', 'spare', 'Once.epub'), 'utf8')).toBe(
      'Tashtego wrote this.',
    );
  });

  it('leaves a book its folder when its last file goes, and takes only the folders inside it', async () => {
    const root = path.join(ctx.config.workDir, 'emptied');
    mkdirSync(path.join(root, 'Author', 'From', 'part'), { recursive: true });
    mkdirSync(path.join(root, 'Author', 'To'), { recursive: true });
    writeFileSync(path.join(root, 'Author', 'From', 'part', 'One.mp3'), 'Daggoo read this.');
    const moves = new FileMoves(root);
    expect(await moves.place('Author/From', 'Author/To', 'part/One.mp3', 'spare')).toBe(
      'part/One.mp3',
    );
    await moves.finish();
    // (The book is still there, and a book without its folder looks like a disk that is missing.)
    expect(readdirSync(path.join(root, 'Author', 'From'))).toEqual([]);
    expect(readFileSync(path.join(root, 'Author', 'To', 'part', 'One.mp3'), 'utf8')).toBe(
      'Daggoo read this.',
    );
  });

  it('clears replaced audio that is in the bucket without touching a file that has its name on disk', async () => {
    const [f] = await ctx.sql<{ id: string; at: string }[]>`
      select f.id, b.folder || '/' || f.rel_path as at from files f join editions e on e.id = f.edition_id
        join books b on b.id = e.book_id where e.id = ${library.audiobook}::uuid order by f.id limit 1`;
    // (The replaced one went to the bucket, and a newer file got its name.)
    await ctx.sql`
      insert into files (edition_id, name, rel_path, size_bytes, mime, sha256, track_index, replaced_at, object_key)
      select edition_id, name, rel_path, size_bytes, mime, sha256, track_index, now(), 'library/replaced-before'
      from files where id = ${f!.id}::uuid`;
    await removeReplacedAudio(owner.ctx, library.audiobook);
    expect(
      await ctx.sql`select 1 from files where edition_id = ${library.audiobook}::uuid and replaced_at is not null`,
    ).toHaveLength(0);
    expect(existsSync(path.join(ctx.config.libraryDir, f!.at))).toBe(true);
    await inOnePiece();
  });

  it('gives someone who is just reading a file all of it, though it moves', async () => {
    const [f] = await ctx.sql<{ id: string; sha256: string }[]>`
      select id, sha256 from files where edition_id = ${added.copy}::uuid`;
    let asked = 0;
    const read = await withStoredFile(other.ctx, f!.id, async (file) => {
      if (!asked++) await stopSharingBook(owner.ctx, library.book);
      return createHash('sha256').update(readFileSync(file)).digest('hex');
    });
    expect(read).toBe(f!.sha256);
    expect(asked).toBe(2);
  });

  it('that lost one file gives up nothing else for it', async () => {
    const [f] = await ctx.sql<{ at: string }[]>`
      select b.folder || '/' || f.rel_path as at from files f join editions e on e.id = f.edition_id
        join books b on b.id = e.book_id where e.id = ${added.copy}::uuid`;
    const at = path.join(ctx.config.libraryDir, f!.at);
    renameSync(at, path.join(ctx.config.workDir, 'lost.epub'));
    await stopSharingBook(owner.ctx, library.book);
    expect((await finds(asOther, await ownBookOf(asOther))).files).toEqual(THEIRS);
    await removeEdition(other.ctx, added.copy);
    await inOnePiece();
  });

  it('where the folder of a book was moved just before the server stopped is put right when it starts', async () => {
    const [b] = await ctx.sql<{ folder: string }[]>`
      select folder from books where id = ${library.book}::uuid`;
    // (The title was changed; the folder has its new name, and the library doesn't say so yet.)
    await ctx.sql`update books set title = 'Pequod' where id = ${library.book}::uuid`;
    const next = path.join(path.dirname(b!.folder), `Pequod [${library.book}]`);
    const abs = (f: string) => path.join(ctx.config.libraryDir, f);
    renameSync(abs(b!.folder), abs(next));
    expect(await finishFolderMoves(system(ctx))).toBe(1);
    const [now] = await ctx.sql<{ folder: string }[]>`
      select folder from books where id = ${library.book}::uuid`;
    expect(existsSync(abs(now!.folder))).toBe(true);
    await inOnePiece();
    expect(await finishFolderMoves(system(ctx))).toBe(0);
  });

  it('where a book’s folder gets a new name stays where the library says, saved or not', async () => {
    const abs = (f: string) => path.join(ctx.config.libraryDir, f);
    const folder = async () =>
      (
        await ctx.sql<
          { folder: string }[]
        >`select folder from books where id = ${library.book}::uuid`
      )[0]!.folder;
    const before = await folder();
    // Not saved: the folder has its old name again.
    await ctx.sql`update books set title = 'Rachel' where id = ${library.book}::uuid`;
    await ctx.sql`create or replace function stop_here() returns trigger language plpgsql as
      $$ begin if new.folder is distinct from old.folder then raise exception 'Not saved.'; end if; return new; end $$`;
    await ctx.sql`create trigger stop_here before update on books for each row execute function stop_here()`;
    try {
      await moveBookFolder(ctx, library.book);
    } finally {
      await ctx.sql`drop trigger stop_here on books`;
    }
    expect(await folder()).toBe(before);
    expect(existsSync(abs(before))).toBe(true);
    await inOnePiece();
    // Saved, but nobody hears so: the folder keeps its new name.
    const unheard = new Proxy(ctx.sql, {
      get: (target, key) =>
        key !== 'begin'
          ? Reflect.get(target, key)
          : async (work: (tx: postgres.TransactionSql) => unknown) => {
              await target.begin(work);
              throw new Error('The connection is gone.');
            },
    });
    await moveBookFolder({ ...ctx, sql: unheard }, library.book);
    expect(path.basename(await folder())).toBe(`Rachel [${library.book}]`);
    expect(existsSync(abs(await folder()))).toBe(true);
    expect(existsSync(abs(before))).toBe(false);
    await inOnePiece();
  });
});
