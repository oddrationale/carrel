/**
 * No book file is lost when people's files move apart: when a shared book stops being shared, is deleted for good,
 * joined into a private one or split, or one file is removed. Each of these is stopped at every step on the way,
 * and must then have changed nothing, and work when it's done again. Here with files in the bucket, and on their way there or back.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type postgres from 'postgres';
import { describe, expect, it, vi } from 'vite-plus/test';
import { FileMoves } from '../src/services/file-moves.js';
import { moveToBucket, moveToDisk } from '../src/services/storage.js';
import { mergeBooks, separateEdition } from '../src/services/move-editions.js';
import { stopSharingBook } from '../src/services/sharing.js';
import { finds, ownBookOf, shelfOf, sweep, toBucket } from './added-world.js';
import { asOther, asOwner, ctx, library, owner, sendEpub, settle } from './access-world.js';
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

  it('leave alone a file of the same name in the book theirs is joined into just then', async () => {
    await start('in the bucket');
    // Two files of the owner's with one name, each in its own book and still on disk.
    const sameName = async (book: string, text: string) =>
      (
        await asOwner('POST', `/books/${book}/editions`, {
          files: [{ upload: await sendEpub(asOwner, text) }],
          title: 'Twice',
        })
      ).id as string;
    const here = await sameName(library.book, 'Stubb');
    const there = await sameName(library.other, 'Flask');
    await settle();
    const places = await ctx.sql<{ rel_path: string }[]>`
      select rel_path from files where edition_id in (${here}::uuid, ${there}::uuid)`;
    expect(places.map((f) => f.rel_path)).toEqual(['Twice.epub', 'Twice.epub']);
    // The books are joined at the worst moment: the row of the first says it's in the bucket, and its file is
    // still to be cleared from the disk.
    let joined: Promise<void> | undefined;
    const join = () => (joined ??= mergeBooks(owner.ctx, library.book, library.other));
    const marking = (strings: unknown) =>
      Array.isArray(strings) && strings.join('').includes('update files set object_key');
    const sql = new Proxy(ctx.sql, {
      apply: (target, self, args: [unknown, ...unknown[]]) => {
        const asked = Reflect.apply(target as never, self, args) as Promise<unknown>;
        if (!marking(args[0])) return asked;
        return asked.then(async (rows) => {
          await join();
          return rows;
        });
      },
      get: (target, key) =>
        key !== 'begin'
          ? Reflect.get(target, key)
          : async (work: (tx: postgres.TransactionSql) => unknown) => {
              let marked = false;
              const out = await target.begin((tx) =>
                work(
                  new Proxy(tx, {
                    apply: (t, s, a: [unknown, ...unknown[]]) => {
                      marked ||= marking(a[0]);
                      return Reflect.apply(t as never, s, a);
                    },
                  }),
                ),
              );
              if (marked) await join();
              return out;
            },
    });
    await moveToBucket({ ...system(ctx), sql }, { settleMs: -1000 });
    expect(joined).toBeDefined();
    await joined;
    await toBucket();
    await inOnePiece();
    expect(await titles()).toEqual([...OWNERS, ...THEIRS, ...REST, 'Twice', 'Twice'].sort());
  });

  it('coming back to disk don’t take the place of a file that got their name just then', async () => {
    await start('in the bucket');
    const [f] = await ctx.sql<{ id: string; sha256: string; at: string }[]>`
      select f.id, f.sha256, b.folder || '/' || f.rel_path as at from files f
        join editions e on e.id = f.edition_id join books b on b.id = e.book_id
      where f.object_key is not null order by f.created_at, f.id limit 1`;
    const at = path.join(ctx.config.libraryDir, f!.at);
    expect(existsSync(at)).toBe(false);
    // Another file gets the name while this one is on its way down: after the look, before the book is held.
    let came = false;
    const sql = new Proxy(ctx.sql, {
      get: (target, key) =>
        key !== 'begin' || came
          ? Reflect.get(target, key)
          : (work: (tx: postgres.TransactionSql) => unknown) => {
              came = true;
              mkdirSync(path.dirname(at), { recursive: true });
              writeFileSync(at, 'Someone else’s file.');
              return target.begin(work);
            },
    });
    const first = await moveToDisk({ ...system(ctx), sql });
    expect(first.failed).toBe(1);
    expect(readFileSync(at, 'utf8')).toBe('Someone else’s file.');
    // The next time it finds the name taken, and comes back beside it.
    expect((await moveToDisk(system(ctx))).failed).toBe(0);
    expect(readFileSync(at, 'utf8')).toBe('Someone else’s file.');
    const [now] = await ctx.sql<{ at: string; object_key: string | null }[]>`
      select b.folder || '/' || f.rel_path as at, f.object_key from files f
        join editions e on e.id = f.edition_id join books b on b.id = e.book_id where f.id = ${f!.id}::uuid`;
    expect(now!.object_key).toBeNull();
    expect(now!.at).not.toBe(f!.at);
    const back = readFileSync(path.join(ctx.config.libraryDir, now!.at));
    expect(createHash('sha256').update(back).digest('hex')).toBe(f!.sha256);
  });

  it('coming back to disk stay in the bucket when they become a book of their own just then', async () => {
    await start('in the bucket');
    const [f] = await ctx.sql<{ id: string; edition: string; book: string }[]>`
      select f.id, f.edition_id as edition, e.book_id as book from files f
        join editions e on e.id = f.edition_id
      where f.object_key is not null and e.book_id = ${library.book}::uuid and e.added_by is null
        and e.id <> ${library.ebook}::uuid
      order by f.created_at, f.id limit 1`;
    // The file is down and checked; it leaves its book, whose folder stays, before the row can say it's here.
    let came = false;
    const sql = new Proxy(ctx.sql, {
      get: (target, key) =>
        key !== 'begin'
          ? Reflect.get(target, key)
          : async (work: (tx: postgres.TransactionSql) => unknown) => {
              const [next] = await ctx.sql<{ id: string }[]>`
                select id from files where object_key is not null order by created_at, id limit 1`;
              if (!came && next?.id === f!.id) {
                came = true;
                await separateEdition(owner.ctx, f!.edition);
              }
              return target.begin(work);
            },
    });
    const all = (await ctx.sql`select 1 from files where object_key is not null`).length;
    expect(await moveToDisk({ ...system(ctx), sql })).toMatchObject({ moved: all - 1, failed: 1 });
    expect(came).toBe(true);
    const [still] = await ctx.sql<{ object_key: string | null; book: string }[]>`
      select f.object_key, e.book_id as book from files f join editions e on e.id = f.edition_id
      where f.id = ${f!.id}::uuid`;
    expect(still!.book).not.toBe(f!.book);
    expect(still!.object_key).not.toBeNull();
    await inOnePiece();
    // The next time it comes back to the book it is in now.
    expect(await moveToDisk(system(ctx))).toMatchObject({ moved: 1, failed: 0 });
    await sweep();
    await inOnePiece();
    expect(s3.objects.size).toBe(0);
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
