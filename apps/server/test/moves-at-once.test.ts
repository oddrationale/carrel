/**
 * Moving and removing editions while something else happens to the same books: all of it is done or nothing, and
 * nobody hears more of it than they can see. (With files that others added: access-added*.test.ts.)
 */
import { renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import type postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { addToShelf, patchBook, removeFromShelf } from '../src/services/catalog.js';
import type { PersonCtx } from '../src/services/context.js';
import { removeEdition } from '../src/services/editions.js';
import { startLibraryJob } from '../src/services/library-jobs.js';
import { announceJob, listJobs, seeJob } from '../src/services/sources.js';
import { moveIntoBook, separateEdition } from '../src/services/move-editions.js';
import { shareBook } from '../src/services/sharing.js';
import { trashBook } from '../src/services/trash.js';
import {
  agentSays,
  asOther,
  asOwner,
  ctx,
  everyRow,
  hearing,
  ids,
  library,
  other,
  owner,
  resetWithThree,
  sendEpub,
  startWorld,
  stopWorld,
} from './access-world.js';
import { filesAreRight, inTurn, waiting } from './added-world.js';

beforeAll(() => startWorld('moves_at_once'));
afterAll(stopWorld);
beforeEach(resetWithThree);

const editionsOf = async (book: string) =>
  (await ctx.sql<{ id: string }[]>`select id from editions where book_id = ${book}::uuid`).map(
    (e) => e.id,
  );
const code = (e: unknown) => (e as { code?: string }).code;
/** A job of someone's that adds a file to a book, and hasn't started. */
const adding = async (person: string, book: string, status = 'queued') => {
  const work = { op: 'add_edition', bookId: book, req: { files: [] } };
  const [job] = await ctx.sql<{ id: string }[]>`
    insert into jobs (kind, status, label, user_id, book_id, payload) values ('import', ${status}, 'Adding a file',
      ${person}::uuid, ${book}::uuid, ${ctx.sql.json({ work })}) returning id`;
  return job!.id;
};
/** Two books that might be the same. */
const alike = async (book: string, candidate: string) => {
  const [n] = await ctx.sql<{ id: string }[]>`
    insert into needs_look (user_id, book_id, candidate_book_id, kind, title, reason, source_label, action)
    values (${ids.owner}::uuid, ${book}::uuid, ${candidate}::uuid, 'uncertain_match', 'Alike', 'Might be the same', 'x', 'merge')
    returning id`;
  return n!.id;
};
const join = (item: string) => asOwner('POST', `/needs-a-look/${item}`, { action: 'merge' });
const noJobs = () => ctx.sql`delete from jobs`;

describe('moving several books', () => {
  beforeEach(async () => {
    await asOwner('POST', `/trash/${library.trashed}/restore`);
  });
  const both = () => [library.trashed, library.book];

  it('moves none when one of them changes just before', async () => {
    const [, late] = await inTurn(
      () => shareBook(owner.ctx, library.book),
      () =>
        moveIntoBook(owner.ctx, library.other, both(), {
          as: 'full',
          check: async (now) => {
            const [b] = await now.sql`select shared_at from books where id = ${library.book}::uuid`;
            if (b!.shared_at) throw new Error('Shared by now.');
          },
        }),
    );
    expect(String(late)).toContain('Shared by now.');
    expect(await editionsOf(library.trashed)).toHaveLength(1);
    expect(await editionsOf(library.book)).toHaveLength(3);
    expect(await editionsOf(library.other)).toHaveLength(1);
  });

  it('moves none when the files of one are missing', async () => {
    const [b] = await ctx.sql<{ folder: string }[]>`
      select folder from books where id = ${library.book}::uuid`;
    rmSync(path.join(ctx.config.libraryDir, b!.folder), { recursive: true });
    const before = await everyRow();
    await expect(moveIntoBook(owner.ctx, library.other, both(), { as: 'full' })).rejects.toThrow();
    expect(await everyRow()).toEqual(before);
  });

  it('moves all of them otherwise, shelves and all', async () => {
    const b = await moveIntoBook(owner.ctx, library.other, both(), { as: 'full' });
    expect(b.editions).toHaveLength(5);
    expect(b.shelves.map((s) => s.id)).toEqual([library.shelf]);
    expect((await asOwner('GET', '/books')).items).toHaveLength(1);
  });
});

describe('taking editions out of a book', () => {
  /** Leave it with two editions. */
  const two = async () => {
    await asOwner('DELETE', `/editions/${library.extra}`);
    return [library.ebook, library.audiobook] as const;
  };

  it('leaves one when both go at once', async () => {
    const [a, b] = await two();
    const [first, late] = await inTurn(
      () => removeEdition(owner.ctx, a),
      () => removeEdition(owner.ctx, b),
    );
    expect(first).toMatchObject({ bookId: library.book });
    expect(code(late)).toBe('last_edition');
    expect(await editionsOf(library.book)).toEqual([b]);
  });

  it('leaves one when the other becomes a book of its own at once', async () => {
    const [a, b] = await two();
    const [, late] = await inTurn(
      () => separateEdition(owner.ctx, a),
      () => removeEdition(owner.ctx, b),
    );
    expect(code(late)).toBe('last_edition');
    expect(await editionsOf(library.book)).toEqual([b]);
  });

  it('waits for one’s own job that started just before', async () => {
    for (const work of [
      () => removeEdition(owner.ctx, library.extra),
      () => separateEdition(owner.ctx, library.extra),
      () => moveIntoBook(owner.ctx, library.other, [library.book], { as: 'full' }),
    ]) {
      const [job, late] = await inTurn(() => adding(ids.owner, library.book), work);
      expect(job).toBeTypeOf('string');
      expect(code(late)).toBe('job_in_progress');
      expect(await editionsOf(library.book)).toHaveLength(3);
      await noJobs();
    }
  });
});

/** Someone's context in which `then` happens right after their first transaction, saved or not. */
const andThen = (as: PersonCtx, then: () => Promise<unknown>): PersonCtx => {
  let first = true;
  const sql = new Proxy(ctx.sql, {
    get: (target, key) =>
      key !== 'begin'
        ? Reflect.get(target, key)
        : async (work: (tx: postgres.TransactionSql) => unknown) => {
            const mine = first;
            first = false;
            return target.begin(work).finally(() => (mine ? then() : undefined));
          },
  });
  return { ...as, sql };
};

describe('the files of a move', () => {
  it('stay when the same is done again before it has cleared up', async () => {
    await asOwner('POST', `/trash/${library.trashed}/restore`);
    const [b] = await ctx.sql<{ folder: string }[]>`
      select folder from books where id = ${library.book}::uuid`;
    const at = path.join(ctx.config.libraryDir, b!.folder);
    renameSync(at, `${at} away`);
    const again = () => moveIntoBook(owner.ctx, library.other, [library.trashed], { as: 'full' });
    const stopped = moveIntoBook(
      andThen(owner.ctx, again),
      library.other,
      [library.trashed, library.book],
      { as: 'full' },
    );
    await expect(stopped).rejects.toThrow('folder of a book is missing');
    renameSync(`${at} away`, at);
    expect(await editionsOf(library.other)).toHaveLength(2);
    await filesAreRight();
  });

  it('stay when they are back before it has cleared up', async () => {
    const back = async () => {
      const [e] = await ctx.sql<{ book_id: string }[]>`
        select book_id from editions where id = ${library.extra}::uuid`;
      await moveIntoBook(owner.ctx, library.book, [e!.book_id], { as: 'full' });
    };
    await separateEdition(andThen(owner.ctx, back), library.extra);
    expect(await editionsOf(library.book)).toHaveLength(3);
    await filesAreRight();
  });

  it('are cleared when nobody has them', async () => {
    // It fails at the very end, when the files have their new names.
    await ctx.sql`create function refuse() returns trigger language plpgsql as $$ begin raise 'Not now.'; end $$`;
    await ctx.sql`create trigger refuse before delete on books for each row execute function refuse()`;
    const moved = moveIntoBook(owner.ctx, library.other, [library.book], { as: 'full' });
    await expect(moved).rejects.toThrow('Not now.');
    await ctx.sql`drop function refuse cascade`;
    await filesAreRight();
  });

  it('stay for the books before one that failed, and are used the next time', async () => {
    const [b] = await ctx.sql<{ folder: string }[]>`
      select folder from books where id = ${library.book}::uuid`;
    const at = path.join(ctx.config.libraryDir, b!.folder);
    await asOwner('POST', `/trash/${library.trashed}/restore`);
    renameSync(at, `${at} away`);
    const move = () =>
      moveIntoBook(owner.ctx, library.other, [library.trashed, library.book], { as: 'full' });
    await expect(move()).rejects.toThrow('folder of a book is missing');
    renameSync(`${at} away`, at);
    // (A second name for the file of the first one.)
    await expect(filesAreRight()).rejects.toThrow();
    await filesAreRight({ strays: true });
    expect((await move()).editions).toHaveLength(5);
    await filesAreRight();
  });
});

describe('at the same time', () => {
  it('two batches with doubts about each other’s books both go through', async () => {
    const [a, c] = [library.book, library.other];
    const more: string[] = [];
    for (const title of ['B', 'D', 'X', 'Y'])
      more.push(
        (await asOwner('POST', '/books', { files: [await sendEpub(asOwner, title)] })).book.id,
      );
    const [b, d, x, y] = more as [string, string, string, string];
    await alike(a, d);
    await alike(b, c);
    // Each waits after its first book until the other has done one too, or can't.
    let done = 0;
    const halfway = async () => {
      done++;
      await vi.waitUntil(() => done > 1, { timeout: 700 }).catch(() => {});
    };
    const slowly = (): PersonCtx => {
      let first = true;
      const sql = new Proxy(ctx.sql, {
        get: (target, key) =>
          key !== 'begin'
            ? Reflect.get(target, key)
            : (work: (tx: unknown) => unknown) =>
                target.begin((tx) =>
                  work(
                    new Proxy(tx, {
                      apply(t, self, args) {
                        const out = Reflect.apply(t as never, self, args);
                        if (!first || !String(args[0]?.[0]).includes('delete from books'))
                          return out;
                        first = false;
                        return Promise.resolve(out).then(halfway);
                      },
                    }),
                  ),
                ),
      });
      return { ...owner.ctx, sql: sql as postgres.Sql };
    };
    await Promise.all([
      moveIntoBook(slowly(), x, [a, c], { as: 'full' }),
      moveIntoBook(slowly(), y, [b, d], { as: 'full' }),
    ]);
    expect(await editionsOf(x)).toHaveLength(5);
    expect(await editionsOf(y)).toHaveLength(3);
  });

  const queue = async () => {
    const files = [{ upload: await sendEpub(asOwner, 'More') }];
    const req = { files, provenance: { madeBy: 'owner' as const } };
    return () => startLibraryJob(owner.ctx, { op: 'add_edition', bookId: library.book, req });
  };

  it('a file can be on its way to a book that something is taken out of, or joined into', async () => {
    // (From a folder: that it isn't wanted any more is remembered with whose it was.)
    await ctx.sql`insert into source_files (path, size_bytes, mtime_ms, status, edition_id)
      values ('/again.epub', 1, 1, 'imported', ${library.extra}::uuid)`;
    const [gone, job] = await inTurn(() => removeEdition(owner.ctx, library.extra), await queue());
    expect(gone).toMatchObject({ bookId: library.book });
    expect(job).toMatchObject({ bookId: library.book, status: 'queued' });
    await noJobs();

    await asOwner('POST', '/cards', { bookId: library.other, question: 'Why?', answer: 'So' });
    await ctx.sql`delete from decks where book_id = ${library.book}::uuid`;
    const [joined, next] = await inTurn(
      () => moveIntoBook(owner.ctx, library.book, [library.other], { as: 'full' }),
      await queue(),
    );
    expect(joined).toMatchObject({ id: library.book });
    expect(next).toMatchObject({ bookId: library.book, status: 'queued' });
  });

  it('a book’s authors can be changed while it goes into another', async () => {
    const [joined, late] = await inTurn(
      () => moveIntoBook(owner.ctx, library.other, [library.book], { as: 'full' }),
      () => patchBook(owner.ctx, library.book, { authors: ['Someone Else'] }),
    );
    expect(joined).toMatchObject({ id: library.other });
    expect(code(late)).toBe('not_found');
  });

  it('books can be put on a shelf or taken off while they go into another', async () => {
    const made = (await asOwner('POST', '/books', { files: [await sendEpub(asOwner, 'Third')] }))
      .book;
    const two = [library.book, library.other];
    await addToShelf(owner.ctx, library.shelf, ...two);
    const [taken, moved] = await inTurn(
      () => removeFromShelf(owner.ctx, library.shelf, ...two),
      () => moveIntoBook(owner.ctx, made.id, two, { as: 'full' }),
    );
    expect((taken as string[]).sort()).toEqual([...two].sort());
    expect((moved as { shelves: unknown[] }).shelves).toEqual([]);
    expect(
      await ctx.sql`select 1 from shelf_books where shelf_id = ${library.shelf}::uuid`,
    ).toEqual([]);
  });

  it('a shelf comes along when its books are taken off too late', async () => {
    const made = (await asOwner('POST', '/books', { files: [await sendEpub(asOwner, 'Third')] }))
      .book;
    const two = [library.book, library.other];
    await addToShelf(owner.ctx, library.shelf, ...two);
    const [moved, taken, put] = await inTurn(
      () => moveIntoBook(owner.ctx, made.id, two, { as: 'full' }),
      () => removeFromShelf(owner.ctx, library.shelf, ...two),
      () => addToShelf(owner.ctx, library.shelf, ...two),
    );
    expect((moved as { shelves: { id: string }[] }).shelves.map((s) => s.id)).toEqual([
      library.shelf,
    ]);
    expect(taken).toEqual([]);
    expect(code(put)).toBe('not_found');
  });

  it('a book doesn’t go to the trash while a file is on its way to it, nor the other way round', async () => {
    const trash = () => trashBook(owner.ctx, library.book);
    await noJobs();
    const [job, gone] = await inTurn(await queue(), trash);
    expect(job).toMatchObject({ bookId: library.book });
    expect(code(gone)).toBe('job_in_progress');
    await noJobs();
    const [trashed, late] = await inTurn(trash, await queue());
    expect(trashed).toBe(true);
    expect(code(late)).toBe('not_found');
    expect(await listJobs(owner.ctx, true)).toEqual([]);
  });

  it('a book can go to the trash right after others came into it', async () => {
    const trash = () => trashBook(owner.ctx, library.book);
    const item = await alike(library.other, library.book);
    await noJobs();
    const [settled, gone] = await inTurn(() => join(item), trash);
    expect(settled).not.toBeInstanceOf(Error);
    expect(gone).toBe(true);
    expect(await editionsOf(library.book)).toHaveLength(4);

    await resetWithThree();
    const [joined] = await inTurn(
      () => moveIntoBook(owner.ctx, library.book, [library.other], { as: 'full' }),
      trash,
    );
    expect(joined).toMatchObject({ id: library.book });
  });
});

describe('two books that might be the same', () => {
  it('aren’t joined while a file is being added to one', async () => {
    const item = await alike(library.other, library.book);
    await noJobs();
    await adding(ids.owner, library.other);
    await expect(join(item)).rejects.toThrow('job_in_progress');
    expect(await editionsOf(library.other)).toHaveLength(1);
    await noJobs();
    await join(item);
    expect(await editionsOf(library.book)).toHaveLength(4);
  });

  it('are named to others only when they see the one that stays', async () => {
    await asOwner('PUT', '/books/sharing', { bookIds: [library.book], shared: true });
    const item = await alike(library.book, library.other);
    const heard = await hearing('owner', (during) => during(() => join(item)));
    expect(heard.other.map((e: any) => e.data.reason)).toEqual(['books_merged']);
    expect(JSON.stringify([heard.other, heard.third])).not.toContain(library.other);
  });

  it('a second copy goes, unless it’s all there is of a book', async () => {
    const about = (edition: string) =>
      ctx.sql`update needs_look set edition_id = ${edition}::uuid where id = ${library.look}::uuid`;
    const [only] = await editionsOf(library.other);
    await about(only!);
    await expect(join(library.look)).rejects.toThrow('last_edition');
    expect(await editionsOf(library.other)).toEqual([only]);
    await about(library.extra);
    await join(library.look);
    expect(await editionsOf(library.book)).not.toContain(library.extra);
  });
});

it('a job names its book only to someone who sees it', async () => {
  await asOwner('PUT', '/books/sharing', { bookIds: [library.book], shared: true });
  const job = await adding(ids.other, library.book, 'cancelled');
  const seen = async () => [
    (await seeJob(other.ctx, job))!.bookId,
    (await listJobs(other.ctx, false)).find((j) => j.id === job)!.bookId,
    (await asOther('GET', '/jobs')).items.find((j: any) => j.id === job).bookId,
  ];
  expect(new Set(await seen())).toEqual(new Set([library.book]));
  await moveIntoBook(owner.ctx, library.other, [library.book], { as: 'full' });
  expect(new Set(await seen())).toEqual(new Set([undefined]));
  const heard = await hearing('owner', (during) => during(() => announceJob(ctx, job)));
  expect(heard.other).toHaveLength(1);
  expect(JSON.stringify(heard.other)).not.toContain(library.other);
});

it('looking at a book changes nothing, and the first card makes its deck', async () => {
  await ctx.sql`delete from decks where book_id = ${library.other}::uuid`;
  const before = await everyRow();
  const b = await asOwner('GET', `/books/${library.other}`);
  expect(b.deck).toMatchObject({ id: library.other, total: 0 });
  expect((await asOwner('GET', `/decks/${b.deck.id}`)).cards).toEqual([]);
  await agentSays(owner, 'get_book', { book_id: library.other });
  await agentSays(owner, 'get_study_material', { book_id: library.other });
  // (Which app uses the token is remembered.)
  const { access_tokens: _a, sessions: _s, ...now } = await everyRow();
  expect(before).toMatchObject(now);
  await asOwner('POST', '/cards', { bookId: library.other, question: 'First?', answer: 'Yes' });
  expect((await asOwner('GET', `/decks/${b.deck.id}`)).cards).toHaveLength(1);
});

it('a card can be answered while it is being deleted', async () => {
  const { id } = await asOwner('POST', '/cards', {
    bookId: library.book,
    question: 'Why?',
    answer: 'So',
  });
  const answer = () => asOwner('POST', `/review/${id}`, { rating: 'good', durationMs: 5 });
  await answer();
  let both: Promise<unknown>[] = [];
  await ctx.sql.begin(async (tx) => {
    await tx`select 1 from card_states where card_id = ${id}::uuid for update`;
    both = [answer().catch((e: unknown) => e)];
    await waiting(1);
    both.push(asOwner('DELETE', `/cards/${id}`).catch((e: unknown) => e));
    await waiting(2);
  });
  for (const one of await Promise.all(both)) expect(one).not.toBeInstanceOf(Error);
  expect(await ctx.sql`select 1 from cards where id = ${id}::uuid`).toHaveLength(0);
});
