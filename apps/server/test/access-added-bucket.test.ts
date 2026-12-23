/**
 * No book file is lost when people's files move apart: when a shared book stops being shared, is deleted for good,
 * joined into a private one or split, or one file is removed. Each of these is stopped at every step on the way,
 * and must then have changed nothing, and work when it's done again. Here with files in the bucket, and on their way there or back.
 */
import { rmSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vite-plus/test';
import { FileMoves } from '../src/services/file-moves.js';
import { moveToBucket, moveToDisk } from '../src/services/storage.js';
import { stopSharingBook } from '../src/services/sharing.js';
import { finds, ownBookOf, shelfOf, sweep, toBucket } from './added-world.js';
import { asOther, asOwner, ctx, library, owner, settle } from './access-world.js';
import {
  added,
  CHANGES,
  OWNERS,
  REST,
  inOnePiece,
  s3,
  start,
  stoppedAnywhere,
  THEIRS,
  titles,
  useWorld,
} from './files-apart.js';
import { MARK } from './full-library.js';
import { system } from './people.js';

useWorld('added_bucket');

stoppedAnywhere('in the bucket');

describe('files on their way to the bucket or back', () => {
  it('while a book stops being shared, is deleted or joined end up whole in one place', async () => {
    for (const { what, first, who, run, left } of CHANGES)
      for (const back of [false, true]) {
        await start(back ? 'in the bucket' : 'on disk');
        ctx.config.libraryS3 = { ...s3.config(), prefix: 'library/' };
        await first?.();
        const mover = back
          ? moveToDisk(system(ctx))
          : moveToBucket(system(ctx), { settleMs: -1000 });
        await Promise.all([mover, run(who())]);
        await inOnePiece(true);
        expect(await titles(), what).toEqual([...left].sort());
        if (back) await moveToDisk(system(ctx));
        else await toBucket();
        await sweep();
        await inOnePiece(true);
        expect(s3.objects.size, what).toBe(back ? 0 : left.length);
      }
  });

  it('wait for a book to have changed, so none is left behind where it was', async () => {
    await start('on disk');
    ctx.config.libraryS3 = { ...s3.config(), prefix: 'library/' };
    const real = Reflect.get(FileMoves.prototype, 'place') as FileMoves['place'];
    let mover: Promise<unknown> | undefined;
    const waits = async () => {
      const [w] = await ctx.sql<{ n: number }[]>`select count(*)::int as n from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock'`;
      expect(w!.n).toBeGreaterThan(0);
    };
    vi.spyOn(FileMoves.prototype, 'place').mockImplementation(async function (
      this: FileMoves,
      ...args
    ) {
      // The mover comes along when the book is halfway.
      mover ??= moveToBucket(system(ctx), { settleMs: -1000 });
      await vi.waitFor(waits, { timeout: 20_000, interval: 20 });
      return Reflect.apply(real, this, args) as Promise<string>;
    });
    await stopSharingBook(owner.ctx, library.book);
    await mover;
    await inOnePiece();
    await toBucket();
    await inOnePiece();
  });

  it('need no folder on disk to change books', async () => {
    await start('in the bucket');
    await asOther('DELETE', `/derived/${added.notes}`);
    await settle();
    const [b] = await ctx.sql<{ folder: string }[]>`
      select folder from books where id = ${library.book}::uuid`;
    rmSync(path.join(ctx.config.libraryDir, b!.folder), { recursive: true });
    await stopSharingBook(owner.ctx, library.book);
    await sweep();
    expect(s3.objects.size).toBe(OWNERS.length + THEIRS.length + REST.length);
    expect((await finds(asOther, await ownBookOf(asOther))).files).toEqual(THEIRS);
  });

  it('are each their own again when a book in the bucket goes', async () => {
    await start('in the bucket');
    await asOwner('DELETE', `/books/${library.book}`);
    // (There was another one of theirs in it.)
    await asOwner('DELETE', '/trash');
    await sweep();
    expect(await shelfOf(asOther)).toMatchObject({
      books: expect.arrayContaining([`${MARK} Nights`]),
    });
    expect(s3.objects.size).toBe(THEIRS.length + 1);
    await inOnePiece();
  });
});
