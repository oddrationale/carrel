/**
 * No book file is lost when people's files move apart: when a shared book stops being shared, is deleted for good,
 * joined into a private one or split, or one file is removed. Each of these is stopped at every step on the way,
 * and must then have changed nothing, and work when it's done again. Here with files on disk.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, renameSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { removeEdition } from '../src/services/editions.js';
import { finishFolderMoves } from '../src/services/library.js';
import { separateEdition } from '../src/services/move-editions.js';
import { stopSharingBook } from '../src/services/sharing.js';
import { withStoredFile } from '../src/services/storage.js';
import { deleteFromTrash } from '../src/services/trash.js';
import { finds, ownBookOf } from './added-world.js';
import { asOther, asOwner, ctx, everyRow, library, other, owner, settle } from './access-world.js';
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
});
