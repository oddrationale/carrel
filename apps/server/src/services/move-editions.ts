/**
 * Moving editions between books: join books that belong together (another format of the same book, or a
 * workbook that goes with it), and make an edition a book of its own again.
 */
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type postgres from 'postgres';
import type { BookDetail, EditionExtent } from '@carrel/shared';
import type { AppCtx, PersonCtx } from './context.js';
import {
  audienceOfBook,
  audienceOfEdition,
  changeBook,
  changeEdition,
  followsBook,
  onlyMe,
  ownBook,
  ownDerived,
  sharedBook,
  sharedShelf,
  within,
} from './access.js';
import { READ_ALONG, TRANSCRIPT, type StoredWasBook } from '../db/schema.js';
import { publish, type Audience } from '../lib/events.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/http.js';
import { log } from '../lib/log.js';
import { authorSurname, coverColors, normalizeTitle, sortTitle } from '../lib/normalize.js';
import { bookDetail } from './books.js';
import { forgetAuthors, setBookAuthors } from './catalog.js';
import { assertNoActiveJob, isOnlyEdition } from './editions.js';
import { moveEditionFiles, movingFiles, type FileMoves } from './file-moves.js';
import { keepOwn, moveItems, moveJobs, takeEditions, type Kept } from './keep-own.js';
import {
  absInLibrary,
  bookFolderFor,
  lockBooks,
  lockLooks,
  removeBookFolder,
  writeBookJson,
  type LockedBook,
} from './library.js';

interface BookRow {
  id: string;
  title: string;
  folder: string;
  year: number | null;
  description: string | null;
  series_name: string | null;
  series_index: number | null;
  language: string | null;
  identifiers: Record<string, string> | null;
  tags: string[] | null;
  cover_path: string | null;
  cover_sm_path: string | null;
  cover_aspect: number | null;
  cover_from: string | null;
}

/** For what agents do: refuse whatever would change who sees something. Only someone in the app decides that. */
export interface KeepSharing {
  keepSharing?: boolean;
}

/** Books joined with one that others see or don't see, unlike them, would be shared by it, or no longer. */
async function sameSharing(ctx: PersonCtx, intoBookId: string, fromBookIds: string[]) {
  const [b] = await ctx.sql<{ title: string; shared: boolean }[]>`
    select b.title, ${sharedBook(ctx, 'b')} as shared from books b where b.id = any(${fromBookIds}::uuid[])
      and ${ownBook(ctx, 'b')} and ${sharedBook(ctx, 'b')} is distinct from
        (select ${sharedBook(ctx, 'i')} from books i where i.id = ${intoBookId}::uuid)
    order by b.sort_title limit 1`;
  if (b)
    throw forbidden(
      b.shared
        ? `Everyone on this server sees “${b.title}”, but not the book it would go into. Moving it would keep it from them, which only the user can do, in the app.`
        : `Only the user sees “${b.title}”, but everyone on this server sees the book it would go into. Moving it would share it, which only the user can do, in the app.`,
    );
}

/**
 * Tell everyone who saw what was moved. Which book it's in now is said only when all of them see that book: to anyone
 * else it would say that there is one.
 */
export async function tellMoved(ctx: PersonCtx, reason: string, bookId: string, to: Audience) {
  const seen = within(to, await audienceOfBook(ctx, bookId));
  await publish(ctx.sql, { type: 'library', data: { reason, ...(seen ? { bookId } : {}) } }, to);
}

/** A book of the viewer's, whole. */
async function bookToMove(ctx: PersonCtx, id: string): Promise<BookRow> {
  await changeBook(ctx, id);
  const [b] = await ctx.sql<BookRow[]>`
    select id, title, folder, year, description, series_name, series_index, language, identifiers, tags,
      cover_path, cover_sm_path, cover_aspect, cover_from
    from books where id = ${id}::uuid and deleted_at is null`;
  if (!b) throw notFound('Book not found.');
  return b;
}

const authorsOf = async (app: AppCtx, bookId: string) =>
  (
    await app.sql<{ name: string }[]>`
      select a.name from book_authors ba join authors a on a.id = ba.author_id
      where ba.book_id = ${bookId}::uuid order by ba.position`
  ).map((a) => a.name);

/** Move everyone's cards from one book to another, each into its maker's own deck there. */
async function moveDecks(tx: postgres.Sql, from: string, into: string) {
  await tx`
    insert into decks (book_id, owner_id) select ${into}::uuid, owner_id from decks
    where book_id = ${from}::uuid on conflict (book_id, owner_id) do nothing`;
  await tx`
    update cards c set book_id = t.book_id, deck_id = t.id from decks f join decks t on t.owner_id = f.owner_id
    where c.deck_id = f.id and f.book_id = ${from}::uuid and t.book_id = ${into}::uuid`;
}

/**
 * Join one book of the viewer's into another: its editions, flashcards and notes move, and the emptied book goes.
 * `as` says what its editions are to the other book when they aren't the same book ('full'). What others added to it
 * goes along and stays theirs; when they won't see the other book, they go on with it in a book of their own.
 */
export async function mergeBooks(
  ctx: PersonCtx,
  fromBookId: string,
  intoBookId: string,
  as: EditionExtent = 'full',
  how: KeepSharing = {},
): Promise<void> {
  if (fromBookId !== intoBookId)
    await mergeAll(ctx, [fromBookId], intoBookId, as, how, async () => {});
}

/**
 * The same with several books: all of them, or none. Everything is checked once nothing else can change the books,
 * and before anything moves. Answers who saw any of them before.
 */
async function mergeAll<T>(
  ctx: PersonCtx,
  fromBookIds: string[],
  intoBookId: string,
  as: EditionExtent,
  { keepSharing }: KeepSharing,
  /** What to answer, looked up before anyone else can change the book again */
  answer: (now: PersonCtx) => Promise<T>,
): Promise<{ audience: Audience; answer: T }> {
  const done = await movingFiles(ctx, async (tx, moves) => {
    const now = { ...ctx, sql: tx };
    const all = [intoBookId, ...fromBookIds];
    const locked = await lockBooks(tx, ...all);
    for (const id of all) {
      await bookToMove(now, id);
      await assertNoActiveJob(now, id);
    }
    if (keepSharing) await sameSharing(now, intoBookId, fromBookIds);
    // (In the order of `lockBooks` in library.ts.)
    await lockLooks(tx, fromBookIds);
    await tx`select 1 from shelves where id in (select shelf_id from shelf_books where book_id = any(${fromBookIds}::uuid[]))
      order by id for key share`;
    const audience = await audienceOfBook(now, ...all);
    const folders: string[] = [];
    const kept: Kept[] = [];
    for (const id of fromBookIds) {
      // (When this one fails, those before it may be moved again right away: their new names aren't taken back then.)
      if (folders.length) moves.leaveIn(locked.get(intoBookId)!.folder);
      const one = await mergeOne(now, moves, locked, id, intoBookId, as);
      folders.push(one.folder);
      kept.push(...one.kept);
    }
    await forgetAuthors(tx);
    return { audience, folders, kept, answer: await answer(now) };
  });
  for (const folder of done.folders) await removeBookFolder(ctx, folder).catch(() => {});
  for (const id of [intoBookId, ...done.kept.map((k) => k.bookId)])
    await writeBookJson(ctx, id).catch(() => {});
  return done;
}

/** One of them, inside the transaction that has both books locked. */
async function mergeOne(
  ctx: PersonCtx,
  moves: FileMoves,
  locked: Map<string, LockedBook>,
  fromBookId: string,
  intoBookId: string,
  as: EditionExtent,
): Promise<{ folder: string; kept: Kept[] }> {
  const tx = ctx.sql;
  const from = await bookToMove(ctx, fromBookId);
  // (Read for each: the one before may have brought it a cover.)
  const into = await bookToMove(ctx, intoBookId);
  const kept =
    locked.get(fromBookId)!.shared_at && !locked.get(intoBookId)!.shared_at
      ? await keepOwn(tx, moves, locked.get(fromBookId)!)
      : [];
  const editions = await tx<
    { id: string; own: boolean; was_book: StoredWasBook | null }[]
  >`select e.id, ${followsBook(ctx, 'e')} as own, e.was_book from editions e where e.book_id = ${fromBookId}::uuid`;
  const ids = editions.map((e) => e.id);
  await moveEditionFiles(tx, moves, ids, from.folder, into.folder);
  const derived = await tx<{ id: string }[]>`
      select id from derived_items where book_id = ${fromBookId}::uuid`;
  await moveItems(
    tx,
    moves,
    derived.map((d) => d.id),
    from,
    into,
  );

  // Keep what the book was, cover included, so it can be one again.
  const was: StoredWasBook = {
    title: from.title,
    authors: await authorsOf(ctx, fromBookId),
    year: from.year,
    description: from.description,
    seriesName: from.series_name,
    seriesIndex: from.series_index,
    language: from.language,
    identifiers: from.identifiers ?? {},
    tags: from.tags ?? [],
  };
  const bring = (rel: string, to = rel) => moves.copy(from.folder, into.folder, rel, to);
  if (from.cover_path) {
    const kept = (rel: string) => path.join('was', fromBookId, path.basename(rel));
    const lg = await bring(from.cover_path, kept(from.cover_path));
    const small = from.cover_sm_path;
    const sm = lg && small && small !== from.cover_path ? await bring(small, kept(small)) : lg;
    if (lg) was.cover = { lg, sm: sm ?? lg, aspect: from.cover_aspect, from: from.cover_from };
  }
  for (const rel of new Set(
    editions.flatMap((e) => (e.was_book?.cover ? [e.was_book.cover.lg, e.was_book.cover.sm] : [])),
  ))
    await bring(rel);

  // Bring the cover along when the target has none.
  if (!into.cover_path && from.cover_path && (await bring(from.cover_path))) {
    if (from.cover_sm_path && from.cover_sm_path !== from.cover_path)
      await bring(from.cover_sm_path);
    await tx`update books set cover_path = ${from.cover_path}, cover_sm_path = ${from.cover_sm_path},
          cover_aspect = ${from.cover_aspect}, cover_from = 'merged'
        where id = ${intoBookId}::uuid`;
  }
  if (as !== 'full') {
    await tx`update editions set extent = ${as} where id = any(${ids}::uuid[]) and extent = 'full'`;
    // Under Study it goes by its own title, so use the one the owner knows it by. (What others added has its own.)
    const own = editions.filter((e) => e.own);
    if (own.length === 1)
      await tx`update editions set title = ${from.title} where id = ${own[0]!.id}::uuid`;
  }
  await tx`update editions set book_id = ${intoBookId}::uuid, was_book = coalesce(was_book, ${tx.json(was as never)})
      where id = any(${ids}::uuid[])`;
  await moveDecks(tx, fromBookId, intoBookId);
  await moveJobs(tx, fromBookId, intoBookId);
  // A workbook's shelf isn't the book's.
  if (as === 'full') {
    // On a shared one only when both are shared: the version before 0019 leaves a book there that stops being so.
    const bothShared = [fromBookId, intoBookId].every((id) => locked.get(id)!.shared_at);
    await tx`insert into shelf_books (shelf_id, book_id) select s.id, ${intoBookId}::uuid
        from shelf_books sb join shelves s on s.id = sb.shelf_id
        where sb.book_id = ${fromBookId}::uuid and (${bothShared} or not ${sharedShelf(ctx, 's')})
        on conflict do nothing`;
  }
  // (The candidate goes here and not only with its book: a row that changes twice makes the database look at the
  // other book it names, which someone else may hold.)
  await tx`update needs_look set status = 'resolved', resolved_at = now(),
        candidate_book_id = nullif(candidate_book_id, ${fromBookId}::uuid)
      where status = 'open' and (book_id = ${fromBookId}::uuid or candidate_book_id = ${fromBookId}::uuid)`;
  await tx`delete from books where id = ${fromBookId}::uuid`;
  await tx`update books set updated_at = now() where id = ${intoBookId}::uuid`;
  return { folder: from.folder, kept };
}

/** Move other books into a book, by the owner's choice, and tell those who saw them. */
export async function joinBooks<T = void>(
  ctx: PersonCtx,
  intoBookId: string,
  fromBookIds: string[],
  as: EditionExtent,
  how: KeepSharing = {},
  answer: (now: PersonCtx) => Promise<T> = async () => undefined as T,
): Promise<T> {
  const ids = [...new Set(fromBookIds)];
  if (ids.includes(intoBookId)) throw badRequest('A book can’t be moved into itself.');
  const done = await mergeAll(ctx, ids, intoBookId, as, how, answer);
  void tellMoved(ctx, 'books_merged', intoBookId, done.audience);
  log.info('books moved into another', { bookId: intoBookId, books: ids.length, as });
  return done.answer;
}

/** The same, and what the book is then. */
export const moveIntoBook = (
  ctx: PersonCtx,
  intoBookId: string,
  fromBookIds: string[],
  as: EditionExtent,
  how: KeepSharing = {},
): Promise<BookDetail> =>
  joinBooks(ctx, intoBookId, fromBookIds, as, how, (now) => bookDetail(now, intoBookId));

/**
 * Make an edition a book of its own, with what it had if it was one before. It is the viewer's, and private, also
 * when they had added the edition to someone else's book.
 */
export async function separateEdition(
  ctx: PersonCtx,
  editionId: string,
  { keepSharing }: KeepSharing = {},
): Promise<BookDetail> {
  const id = randomUUID();
  const [from, audience, made] = await movingFiles(ctx, async (tx, moves) => {
    const now = { ...ctx, sql: tx };
    const { book_id } = await changeEdition(now, editionId);
    const book = (await lockBooks(tx, book_id)).get(book_id);
    // (Again, now that nothing else can change them.)
    if (!book || (await changeEdition(now, editionId)).book_id !== book_id)
      throw conflict('This edition was just moved. Try again.', 'moved');
    if (await isOnlyEdition(now, editionId))
      throw conflict('This is the book’s only edition, so it’s a book already.', 'last_edition');
    await assertNoActiveJob(now, book_id);
    const audience = await audienceOfEdition(now, editionId);
    // (A hidden one is still seen by the book's owner.)
    if (keepSharing && !within(audience, onlyMe(ctx)))
      throw forbidden(
        'Someone else on this server sees this edition too. As a book of its own only the user would, and only the user can do that, in the app.',
      );
    const [row] = await tx<{ title: string; was_book: StoredWasBook | null }[]>`
      select title, was_book from editions where id = ${editionId}::uuid`;
    const was = row!.was_book;
    const title = was?.title ?? row!.title;
    const authors = was?.authors ?? (await authorsOf(now, book_id));
    const folder = bookFolderFor(authors[0], title, id);
    const colors = coverColors(title);

    let cover: { lg: string; sm: string } | null = null;
    if (was?.cover) {
      const bring = (rel: string) => moves.copy(book.folder, folder, rel, path.basename(rel));
      const lg = await bring(was.cover.lg);
      const sm = lg && was.cover.sm !== was.cover.lg ? await bring(was.cover.sm) : lg;
      if (lg) cover = { lg, sm: sm ?? lg };
      const [used] = await tx`
        select 1 from editions where book_id = ${book_id}::uuid and id <> ${editionId}::uuid
          and was_book->'cover'->>'lg' = ${was.cover.lg}`;
      if (lg && !used)
        for (const rel of new Set([was.cover.lg, was.cover.sm]))
          moves.drop(absInLibrary(ctx.config.libraryDir, path.join(book.folder, rel)));
    }
    await tx`
      insert into books (id, owner_id, title, sort_title, norm_title, norm_author, year, description, series_name, series_index,
        language, identifiers, tags, folder, cover_color, cover_ink, cover_path, cover_sm_path, cover_aspect, cover_from)
      values (${id}::uuid, ${ctx.viewer.userId}::uuid, ${title}, ${sortTitle(title)}, ${normalizeTitle(title)}, ${authorSurname(authors[0])},
        ${was?.year ?? null}, ${was?.description ?? null}, ${was?.seriesName ?? null}, ${was?.seriesIndex ?? null},
        ${was?.language ?? null}, ${tx.json((was?.identifiers ?? {}) as never)}, ${was?.tags ?? []}, ${folder},
        ${colors.color}, ${colors.ink}, ${cover?.lg ?? null}, ${cover?.sm ?? null},
        ${cover ? (was!.cover!.aspect ?? null) : null}, ${cover ? (was!.cover!.from ?? null) : null})`;
    await setBookAuthors(tx, id, authors);
    const to = { id, folder, owner: ctx.viewer.userId };
    // The viewer's notes made only from this edition go with it, and what was made for it.
    const notes = await tx<{ id: string }[]>`
      select i.id from derived_items i where i.book_id = ${book_id}::uuid and i.kind not in (${READ_ALONG}, ${TRANSCRIPT})
        and ${ownDerived(ctx, 'i')} and (i.sources = array[${editionId}::uuid] or i.scope->>'editionId' = ${editionId})`;
    await takeEditions(tx, moves, [editionId], book, to);
    const noteIds = notes.map((n) => n.id);
    await moveItems(tx, moves, noteIds, book, to);
    // (The new book isn't shared, so they aren't.)
    await tx`update derived_items set shared_at = null where id = any(${noteIds}::uuid[])`;
    await tx`update editions set extent = 'full' where id = ${editionId}::uuid`;
    await tx`update books b set updated_at = now() where b.id = ${book_id}::uuid and ${ownBook(ctx, 'b')}`;
    await tx`update needs_look set status = 'resolved', resolved_at = now()
      where status = 'open' and edition_id = ${editionId}::uuid`;
    // (Looked up before anyone else can change it again.)
    return [book_id, audience, await bookDetail(now, id)] as const;
  });
  for (const b of [id, from])
    await writeBookJson(ctx, b).catch((err) =>
      log.warn('book.json write failed', { error: String(err) }),
    );
  void tellMoved(ctx, 'edition_separated', id, audience);
  log.info('edition made a book of its own', { bookId: id, from, editionId });
  return made;
}
