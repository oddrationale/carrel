/**
 * What happens to everything of someone who was removed (people.ts) once nobody can bring them back:
 *
 * - Books they shared stay shared, and go to whoever runs the server. Files they shared on someone else's book go to
 *   that book's owner. Transcripts and read-along go with those.
 * - Summaries and notes they shared stay as others read them (`keepAsRead`): the newest version and what made it.
 * - Files they had hidden on the books they shared are deleted for good: nobody but them could open those, so
 *   nobody gets them. (The people page says how many there are, before they're removed.) Not those that someone else
 *   added and left behind (`handed_down`). What is deleted stays noted until it's off the disk (removed-files.ts).
 * - Everything else of theirs is deleted for good: their other books, with places, notes and cards, what they added
 *   to other people's books for themselves, their shelves and settings, and at last their account.
 *
 * One small step at a time, each in a transaction of its own that finds what is left to do. So it can stop anywhere,
 * and goes on the next day. The account goes last: the database refuses to delete it while a book or a file is
 * theirs. A book's files are only deleted by the ways that owners delete them themselves (`deleteBook`, `dropEdition`),
 * which see to what others have in it.
 */
import type postgres from 'postgres';
import type { PersonCtx, SystemCtx } from './context.js';
import { forPerson } from './context.js';
import { audienceOfBook } from './access.js';
import { deleteBook } from './catalog.js';
import { forgetNotes, keepAsRead } from './derived.js';
import { dropEdition, eraseEdition } from './editions.js';
import { movingFiles, type FileMoves } from './file-moves.js';
import { keepUnshared } from './keep-own.js';
import { clearRemovedFolder, lockBooks, writeBookJson } from './library.js';
import { deleteChat, listChats } from './own-agent.js';
import { retention } from './people.js';
import { finishRemoved, noteRemoved } from './removed-files.js';
import { READ_ALONG, TRANSCRIPT } from '../db/schema.js';
import { publish } from '../lib/events.js';
import { notFound } from '../lib/http.js';
import { errorKind, log } from '../lib/log.js';

/** People `u` who were removed too long ago to be brought back. (The clock is asked at that moment, as when bringing back.) */
const tooLate = (ctx: SystemCtx) =>
  ctx.sql`u.role = 'member' and u.removed_at is not null
    and (u.deleting_at is not null or u.removed_at <= clock_timestamp() - ${retention(ctx.sql)})`;

/** Worker, daily: delete what is left of the people who were removed 30 days ago. Returns how many are gone now. */
export async function deleteLeftPeople(ctx: SystemCtx): Promise<number> {
  // One cleanup at a time. Only this lock uses the outer transaction. Each step commits separately.
  return ctx.sql.begin(async (lock) => {
    const [r] = await lock`select pg_try_advisory_xact_lock(727006) as held`;
    return r!.held ? cleanUp(ctx) : 0;
  });
}

async function cleanUp(ctx: SystemCtx) {
  const due = await ctx.sql<{ id: string }[]>`
    select u.id from users u where ${tooLate(ctx)} order by u.removed_at`;
  let gone = 0;
  for (const { id } of due) {
    try {
      // A restore may still be committing. This update waits for it and checks the new row.
      // Commit the decision before touching a single file. Retries resume even if the clock went back.
      const claimed =
        await ctx.sql`update users u set deleting_at = coalesce(deleting_at, clock_timestamp())
        where u.id = ${id}::uuid and ${tooLate(ctx)}`;
      if (!claimed.count) continue;
      await deletePerson(ctx, id);
      gone++;
      log.info('deleted what was left of a removed person', { person: id });
    } catch (e) {
      // (Where it failed, and not the words of the error: those may name files.)
      log.error('could not delete all of a removed person yet; tomorrow it goes on', {
        person: id,
        error: errorKind(e),
        at: e instanceof Error ? e.stack?.split('\n').filter((l) => /^ +at /.test(l)) : undefined,
      });
    }
  }
  return gone;
}

async function deletePerson(ctx: SystemCtx, id: string): Promise<void> {
  const { sql } = ctx;
  const person = forPerson(ctx, { id, role: 'member' }, { kind: 'server', task: 'leaving' });
  const theirs = sql`${id}::uuid`;
  await sql`update jobs set status = 'cancelled', finished_at = now()
    where user_id = ${theirs} and status in ('queued', 'running')`;
  // The folders themselves stay as they are, and can be added again for someone else.
  await sql.begin(async (tx) => {
    await tx`delete from source_files where source_id in (select id from sources where user_id = ${id}::uuid)`;
    await tx`delete from sources where user_id = ${id}::uuid`;
  });

  await passOnBooks(ctx, person);
  await passOnEditions(ctx, id);
  // (Before their own files go, which takes their notes about those.)
  await passOnShared(ctx, id);

  for (const e of await sql<{ id: string }[]>`select id from editions where added_by = ${theirs}`) {
    await dropEdition(person, e.id, {
      last: (now, bookId, moves) => noteRemoved(now.sql, ctx.config.libraryDir, moves, bookId),
      bookOf: async (now) => {
        // (Asked by the row, since the book may be in its owner's trash, where they don't see it.)
        const [r] = await now.sql<{ book_id: string }[]>`
        select book_id from editions where id = ${e.id}::uuid and added_by = ${id}::uuid`;
        if (!r) throw notFound('That edition is gone.');
        return r.book_id;
      },
    });
    await finishRemoved(ctx);
  }
  await dropNotes(ctx, person);

  const books = await sql<{ id: string }[]>`select id from books where owner_id = ${theirs}`;
  for (const b of books) {
    const marked = await sql`update books set deleted_at = coalesce(deleted_at, now())
      where id = ${b.id}::uuid and owner_id = ${theirs}`;
    if (marked.count) await deleteBook(ctx, b.id, { ownerId: id });
  }

  // Keep the id until all the chats and their computers are gone, even if member access is now off.
  if (ctx.config.agent) {
    for (;;) {
      const page = await listChats(person);
      if (!page.length) break;
      for (const chat of page) await deleteChat(person, chat.id);
    }
  }

  const gone = await sql`delete from users u where u.id = ${theirs} and ${tooLate(ctx)}`;
  if (!gone.count) throw new Error('This person isn’t to be deleted.');
}

const noteInFolder = (ctx: SystemCtx, book: string) =>
  writeBookJson(ctx, book).catch((e) =>
    log.warn('book.json write failed', { error: errorKind(e) }),
  );

/** Everyone who sees the book hears that someone else's name is on it now. */
const tellReaders = (ctx: SystemCtx, book: string) =>
  publish(
    ctx.sql,
    { type: 'library', data: { reason: 'book_updated', bookId: book } },
    audienceOfBook(ctx, book),
  );

/** Books they shared go to whoever runs the server, with what was made for them. (Not from their trash: those nobody sees.) */
async function passOnBooks(ctx: SystemCtx, person: PersonCtx): Promise<void> {
  const id = person.viewer.userId;
  const shared = await ctx.sql<{ id: string }[]>`
    select id from books where owner_id = ${id}::uuid and shared_at is not null and deleted_at is null`;
  for (const { id: book } of shared) {
    const kept = await movingFiles(ctx, async (tx, moves) => {
      const b = (await lockBooks(tx, book)).get(book);
      if (!b?.shared_at || b.deleted_at || b.owner_id !== id) return null;
      const [to] = await tx<{ id: string }[]>`select id from users where role = 'owner'`;
      const own = await keepUnshared(tx, moves, b, to!.id);
      await tx`update books set owner_id = ${to!.id}::uuid where id = ${book}::uuid`;
      // (Before they change hands: afterwards they can't be told from the new owner's own.)
      for (const f of await keepAsRead(tx, ctx.config.libraryDir, book, id)) moves.drop(f);
      await tx`update derived_items set owner_id = ${to!.id}::uuid
        where book_id = ${book}::uuid and owner_id = ${id}::uuid
          and (kind in (${TRANSCRIPT}, ${READ_ALONG}) or shared_at is not null)`;
      // What they had hidden goes now, in the same step: the new owner could open it otherwise. (After the line
      // above: summaries and notes they shared stay, also those about such a file.)
      await eraseHidden({ ...person, sql: tx }, moves, b);
      // What the new owner had shared on it comes with their book now.
      await tx`update editions set added_by = null, shared_at = null
        where book_id = ${book}::uuid and added_by = ${to!.id}::uuid`;
      await settleOwn(tx, book, to!.id);
      await noteRemoved(tx, ctx.config.libraryDir, moves, book);
      return own;
    });
    await finishRemoved(ctx);
    await noteInFolder(ctx, book);
    if (kept) await noteInFolder(ctx, kept.bookId);
    await tellReaders(ctx, book);
  }
}

/** Delete the files of their own book that they had hidden, so that nobody else could open them. */
async function eraseHidden(
  now: PersonCtx,
  moves: FileMoves,
  book: { id: string; folder: string },
): Promise<void> {
  const hidden = await now.sql<{ id: string }[]>`
    select id from editions
    where book_id = ${book.id}::uuid and added_by is null and hidden_at is not null and not handed_down
    order by id`;
  for (const e of hidden) await eraseEdition(now, moves, e.id, book.folder);
}

/**
 * The book's owner can't hide what is their own from others, only not share it: what they had hidden while it was
 * someone else's stays unread that way.
 */
const settleOwn = (tx: postgres.Sql, book: string, owner: string) => tx`
  update derived_items set shared_at = null, hidden_at = null
  where book_id = ${book}::uuid and owner_id = ${owner}::uuid and hidden_at is not null`;

/** Summaries and notes they shared on someone else's book stay with it, as the book owner's. */
async function passOnShared(ctx: SystemCtx, id: string): Promise<void> {
  const added = await ctx.sql<{ book_id: string }[]>`
    select distinct i.book_id from derived_items i join books b on b.id = i.book_id
    where i.owner_id = ${id}::uuid and b.owner_id <> ${id}::uuid and i.shared_at is not null`;
  for (const { book_id: book } of added) {
    await movingFiles(ctx, async (tx, moves) => {
      const b = (await lockBooks(tx, book)).get(book);
      if (!b?.shared_at || b.owner_id === id) return;
      for (const f of await keepAsRead(tx, ctx.config.libraryDir, book, id)) moves.drop(f);
      await noteRemoved(tx, ctx.config.libraryDir, moves, book);
      await tx`update derived_items set owner_id = ${b.owner_id}::uuid
        where book_id = ${book}::uuid and owner_id = ${id}::uuid and shared_at is not null`;
      await settleOwn(tx, book, b.owner_id);
    });
    await finishRemoved(ctx);
    await noteInFolder(ctx, book);
    await tellReaders(ctx, book);
  }
}

/** Files they shared on someone else's book come with that book from now on, also one that its owner had hidden. */
async function passOnEditions(ctx: SystemCtx, id: string): Promise<void> {
  const added = await ctx.sql<{ book_id: string }[]>`
    select distinct book_id from editions
    where added_by = ${id}::uuid and shared_at is not null`;
  for (const { book_id: book } of added) {
    await ctx.sql.begin(async (tx) => {
      const b = (await lockBooks(tx, book)).get(book);
      if (!b) return;
      await tx`update editions set added_by = null, shared_at = null, handed_down = true
        where book_id = ${book}::uuid and added_by = ${id}::uuid and shared_at is not null`;
      // A transcript that is for this file only, or for it and others that stay, stays too.
      await tx`
        update derived_items i set owner_id = ${b.owner_id}::uuid
        where i.book_id = ${book}::uuid and i.owner_id = ${id}::uuid and i.kind in (${TRANSCRIPT}, ${READ_ALONG})
          and not exists (select 1 from editions e where e.id = any(i.sources) and e.added_by = ${id}::uuid)`;
    });
    await noteInFolder(ctx, book);
    await tellReaders(ctx, book);
  }
}

/** Their notes on other people's books, with the files of those. */
async function dropNotes(ctx: SystemCtx, person: PersonCtx): Promise<void> {
  const me = person.viewer.userId;
  const books = await ctx.sql<{ id: string }[]>`
    select distinct i.book_id as id from derived_items i join books b on b.id = i.book_id
    where i.owner_id = ${me}::uuid and b.owner_id <> ${me}::uuid`;
  for (const { id: book } of books) {
    await movingFiles(ctx, async (tx, moves) => {
      const b = (await lockBooks(tx, book)).get(book);
      if (!b) return;
      for (const f of await forgetNotes({ ...person, sql: tx }, tx, book)) moves.drop(f);
      await noteRemoved(tx, ctx.config.libraryDir, moves, book);
      // What they made for files that aren't theirs goes with those files.
      await tx`update derived_items set owner_id = ${b.owner_id}::uuid
        where book_id = ${book}::uuid and owner_id = ${me}::uuid`;
    });
    await finishRemoved(ctx);
  }
}

/** Worker, daily: clear folders of deleted books, and deleted files, that couldn't be cleared at the time. */
export async function sweepFolders(ctx: SystemCtx): Promise<void> {
  await finishRemoved(ctx);
  const left = await ctx.sql<{ folder: string }[]>`
    select folder from removed_folders order by created_at limit 1000`;
  for (const { folder } of left)
    await clearRemovedFolder(ctx, folder).catch((e) =>
      log.warn('could not clear the folder of a deleted book', { error: errorKind(e) }),
    );
}
