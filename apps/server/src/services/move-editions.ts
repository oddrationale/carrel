/**
 * Moving editions between books: join books that belong together (another format of the same book, or a
 * workbook that goes with it), and make an edition a book of its own again.
 */
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type postgres from 'postgres';
import type { BookDetail, EditionExtent } from '@carrel/shared';
import type { AppCtx, Check, PersonCtx } from './context.js';
import {
  audienceOfBook,
  audienceOfEdition,
  changeBook,
  changeEdition,
  either,
  fillsBook,
  followsBook,
  ownBook,
  ownDerived,
  sharedShelf,
  within,
} from './access.js';
import { READ_ALONG, TRANSCRIPT, type StoredWasBook } from '../db/schema.js';
import { announcing, publish, type Audience } from '../lib/events.js';
import { badRequest, conflict, notFound } from '../lib/http.js';
import { log } from '../lib/log.js';
import { authorSurname, coverColors, normalizeTitle, sortTitle } from '../lib/normalize.js';
import { bookDetail } from './books.js';
import { forgetAuthors, setBookAuthors } from './catalog.js';
import { madeFromHere, othersNaming, readersOf } from './derived.js';
import { assertNoActiveJob, assertStaysOpenToOthers, isOnlyEdition } from './editions.js';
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

/**
 * Tell everyone who saw what was moved. Which book it's in now is said only when all of them see that book: to anyone
 * else it would say that there is one.
 */
export const tellMoved = (
  ctx: PersonCtx,
  reason: string,
  bookId: string,
  to: Audience,
): Promise<void> =>
  announcing(
    (async () => {
      const seen = within(to, await audienceOfBook(ctx, bookId));
      await publish(
        ctx.sql,
        { type: 'library', data: { reason, ...(seen ? { bookId } : {}) } },
        to,
      );
    })().catch((e) => log.warn('could not announce a move', { bookId, error: String(e) })),
  );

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
 * When the other book is shared, files that others couldn't see before are hidden from them there, unless `share`.
 */
export async function mergeBooks(
  ctx: PersonCtx,
  fromBookId: string,
  intoBookId: string,
  as: EditionExtent = 'full',
): Promise<void> {
  if (fromBookId !== intoBookId)
    await mergeAll(ctx, [fromBookId], intoBookId, { as }, async () => {});
}

/** How books are joined. */
export interface Join {
  as: EditionExtent;
  /** Let everyone see what others couldn't see before, when the book they join is shared */
  share?: boolean | undefined;
  /** Once nothing else can change the books, and before anything moves. Fails when it may not. */
  check?: Check | undefined;
}

/**
 * The same with several books: all of them, or none. Everything is checked once nothing else can change the books,
 * and before anything moves. Answers who saw any of them before.
 */
async function mergeAll<T>(
  ctx: PersonCtx,
  fromBookIds: string[],
  intoBookId: string,
  { as, share, check }: Join,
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
    await check?.(now);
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
      const one = await mergeOne(now, moves, locked, id, intoBookId, { as, share });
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
  { as, share }: Omit<Join, 'check'>,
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
  // Whether others keep from seeing, in the book these join, what they couldn't see so far.
  const keptBack =
    !!locked.get(intoBookId)!.shared_at && !locked.get(fromBookId)!.shared_at && !share;
  await moveEditionFiles(tx, moves, ids, from.folder, into.folder);
  const derived = await tx<{ id: string }[]>`
      select id from derived_items where book_id = ${fromBookId}::uuid`;
  const derivedIds = derived.map((d) => d.id);
  await moveItems(tx, moves, derivedIds, from, into);
  // What others read in the one they still read in the other. Nothing else starts to be read by being moved: a choice
  // made long ago, or for another book, isn't one for this one.
  if (!locked.get(fromBookId)!.shared_at || !locked.get(intoBookId)!.shared_at)
    await tx`update derived_items set shared_at = null, hidden_at = null
      where id = any(${derivedIds}::uuid[]) and shared_at is not null`;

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

  // Artwork can replace a drawn page, provided it doesn't reveal a hidden edition.
  const [quiet] = await tx`
    select 1 from editions e where e.id = any(${ids}::uuid[]) and ${followsBook(ctx, 'e')}
    having count(*) > 0 and count(*) filter (where ${fillsBook(ctx, 'e')}) = 0`;
  const replacesPage = into.cover_from === 'pdf_page' && from.cover_from !== 'pdf_page';
  if (!keptBack && !quiet && (!into.cover_path || replacesPage) && from.cover_path) {
    // Copy to fresh paths so rolling back a merge can't overwrite the target's cover.
    const lg = await bring(
      from.cover_path,
      replacesPage ? `cover-${fromBookId}.jpg` : from.cover_path,
    );
    if (lg) {
      const small = from.cover_sm_path;
      const sm =
        small && small !== from.cover_path
          ? await bring(small, replacesPage ? `cover-${fromBookId}-sm.jpg` : small)
          : lg;
      await tx`update books set cover_path = ${lg}, cover_sm_path = ${sm ?? lg},
          cover_aspect = ${from.cover_aspect}, cover_from = ${from.cover_from === 'pdf_page' ? 'pdf_page' : 'merged'}
        where id = ${intoBookId}::uuid`;
      for (const rel of new Set([into.cover_path, into.cover_sm_path]))
        if (rel) moves.drop(absInLibrary(ctx.config.libraryDir, path.join(into.folder, rel)));
    }
  }
  if (keptBack)
    await tx`update editions e set hidden_at = coalesce(e.hidden_at, now())
      where e.id = any(${ids}::uuid[]) and ${followsBook(ctx, 'e')}`;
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
  how: Join,
  answer: (now: PersonCtx) => Promise<T> = async () => undefined as T,
): Promise<T> {
  const ids = [...new Set(fromBookIds)];
  if (ids.includes(intoBookId)) throw badRequest('A book can’t be moved into itself.');
  const done = await mergeAll(ctx, ids, intoBookId, how, answer);
  void tellMoved(ctx, 'books_merged', intoBookId, done.audience);
  log.info('books moved into another', { bookId: intoBookId, books: ids.length, as: how.as });
  return done.answer;
}

/** The same, and what the book is then. */
export const moveIntoBook = (
  ctx: PersonCtx,
  intoBookId: string,
  fromBookIds: string[],
  how: Join,
): Promise<BookDetail> =>
  joinBooks(ctx, intoBookId, fromBookIds, how, (now) => bookDetail(now, intoBookId));

/**
 * Make an edition a book of its own, with what it had if it was one before. It is the viewer's, and private, also
 * when they had added the edition to someone else's book.
 */
export async function separateEdition(
  ctx: PersonCtx,
  editionId: string,
  check?: Check,
): Promise<BookDetail> {
  const id = randomUUID();
  const [from, audience, readers, made] = await movingFiles(ctx, async (tx, moves) => {
    const now = { ...ctx, sql: tx };
    const { book_id } = await changeEdition(now, editionId);
    const book = (await lockBooks(tx, book_id)).get(book_id);
    // (Again, now that nothing else can change them.)
    if (!book || (await changeEdition(now, editionId)).book_id !== book_id)
      throw conflict('This file was just moved. Try again.', 'moved');
    if (await isOnlyEdition(now, editionId))
      throw conflict(
        'This book has no other ebook or audiobook, so you can’t move this one to a new book.',
        'last_edition',
      );
    await assertStaysOpenToOthers(now, editionId);
    await assertNoActiveJob(now, book_id);
    await check?.(now);
    const audience = await audienceOfEdition(now, editionId);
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
        and ${ownDerived(ctx, 'i')} and (${madeFromHere(tx).sources} = array[${editionId}::uuid]
          or lower(i.scope->>'editionId') = ${editionId})`;
    const noteIds = notes.map((n) => n.id);
    // (Looked up while others' notes still name the file.)
    const naming = await othersNaming(now, editionId);
    await takeEditions(tx, moves, [editionId], book, to);
    // (And while the notes that go with it are still where others read them.)
    const readers = either(await readersOf(now, noteIds), naming);
    await moveItems(tx, moves, noteIds, book, to);
    // (The new book isn't shared, so they aren't. What the viewer's notes name in the other book isn't answered, but
    // stays, so that it's there again when the two are joined. Their cards still open where they're from.)
    await tx`update derived_items set shared_at = null, hidden_at = null where id = any(${noteIds}::uuid[])`;
    await tx`update editions set extent = 'full' where id = ${editionId}::uuid`;
    await tx`update books b set updated_at = now() where b.id = ${book_id}::uuid and ${ownBook(ctx, 'b')}`;
    await tx`update needs_look set status = 'resolved', resolved_at = now()
      where status = 'open' and edition_id = ${editionId}::uuid`;
    // (Looked up before anyone else can change it again.)
    return [book_id, audience, readers, await bookDetail(now, id)] as const;
  });
  for (const b of [id, from])
    await writeBookJson(ctx, b).catch((err) =>
      log.warn('book.json write failed', { error: String(err) }),
    );
  void tellMoved(ctx, 'edition_separated', id, audience);
  // Notes that go with the file can have readers who never saw it, and others' notes that name it stay without the
  // name: the book they're in has changed for them.
  // (Nothing of the file.)
  if (!within(readers, audience)) void tellMoved(ctx, 'derived_changed', from, readers);
  log.info('edition made a book of its own', { bookId: id, from, editionId });
  return made;
}
