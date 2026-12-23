/**
 * Moving editions between books: join books that belong together (another format of the same book, or a
 * workbook that goes with it), and make an edition a book of its own again.
 */
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import type postgres from 'postgres';
import type { BookDetail, EditionExtent } from '@carrel/shared';
import type { AppCtx, PersonCtx } from './context.js';
import { audienceOfBook, changeBook, changeEdition } from './access.js';
import type { StoredWasBook } from '../db/schema.js';
import { publish } from '../lib/events.js';
import { badRequest, conflict, notFound } from '../lib/http.js';
import { log } from '../lib/log.js';
import { authorSurname, coverColors, normalizeTitle, sortTitle } from '../lib/normalize.js';
import { bookDetail } from './books.js';
import { setBookAuthors } from './catalog.js';
import { assertNoActiveJob, isOnlyEdition } from './editions.js';
import { absInLibrary, bookFolderFor, removeBookFolder, writeBookJson } from './library.js';

const exists = (p: string) =>
  stat(p).then(
    () => true,
    () => false,
  );

async function moveFile(from: string, to: string) {
  await mkdir(path.dirname(to), { recursive: true });
  try {
    await rename(from, to);
  } catch {
    await copyFile(from, to);
    await rm(from, { force: true });
  }
}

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

/** Move an edition's files on disk from one book's folder to another's. Files in the bucket keep their key. */
async function moveEditionFiles(app: AppCtx, editionIds: string[], from: string, to: string) {
  const { sql, config } = app;
  const files = await sql<{ id: string; rel_path: string; edition_id: string }[]>`
    select id, rel_path, edition_id from files
    where edition_id = any(${editionIds}::uuid[]) and object_key is null`;
  for (const f of files) {
    let rel = f.rel_path;
    let dst = absInLibrary(config.libraryDir, path.join(to, rel));
    if (await exists(dst)) {
      rel = path.join(f.edition_id.slice(0, 8), f.rel_path);
      dst = absInLibrary(config.libraryDir, path.join(to, rel));
    }
    await moveFile(absInLibrary(config.libraryDir, path.join(from, f.rel_path)), dst).catch((e) =>
      log.warn('could not move a book file', { fileId: f.id, error: String(e) }),
    );
    await sql`update files set rel_path = ${rel} where id = ${f.id}::uuid`;
  }
}

/** The same for files of summaries and notes, which are named after their item. */
async function moveDerivedFiles(app: AppCtx, itemIds: string[], from: string, to: string) {
  const rows = await app.sql<{ rel_path: string }[]>`
    select rel_path from derived_versions where item_id = any(${itemIds}::uuid[]) and rel_path is not null`;
  for (const r of rows)
    await moveFile(
      absInLibrary(app.config.libraryDir, path.join(from, r.rel_path)),
      absInLibrary(app.config.libraryDir, path.join(to, r.rel_path)),
    ).catch((e) => log.warn('could not move a notes file', { file: r.rel_path, error: String(e) }));
}

/**
 * Move everyone's cards from one book to another, each into its maker's own deck there. A deck that takes in cards
 * is shared only if both were: nobody's private cards show because someone joined two books.
 */
async function moveDecks(tx: postgres.TransactionSql, from: string, into: string) {
  const hasCards = (deck: string) =>
    tx`exists (select 1 from cards c where c.deck_id = ${tx(deck)}.id)`;
  await tx`
    insert into decks (book_id, owner_id) select ${into}::uuid, owner_id from decks
    where book_id = ${from}::uuid on conflict (book_id, owner_id) do nothing`;
  await tx`
    update decks t set shared_at = case when ${hasCards('t')} and f.shared_at is not null then t.shared_at else f.shared_at end
    from decks f where t.book_id = ${into}::uuid and f.book_id = ${from}::uuid and f.owner_id = t.owner_id and ${hasCards('f')}`;
  await tx`
    update cards c set book_id = t.book_id, deck_id = t.id from decks f join decks t on t.owner_id = f.owner_id
    where c.deck_id = f.id and f.book_id = ${from}::uuid and t.book_id = ${into}::uuid`;
}

/**
 * Join one book into another: its editions, flashcards and notes move, and the emptied book goes.
 * `as` says what its editions are to the other book when they aren't the same book ('full').
 */
export async function mergeBooks(
  ctx: PersonCtx,
  fromBookId: string,
  intoBookId: string,
  as: EditionExtent = 'full',
): Promise<void> {
  const { sql, config } = ctx;
  if (fromBookId === intoBookId) return;
  const from = await bookToMove(ctx, fromBookId);
  const into = await bookToMove(ctx, intoBookId);
  const abs = (folder: string, rel: string) =>
    absInLibrary(config.libraryDir, path.join(folder, rel));
  const editions = await sql<{ id: string; was_book: StoredWasBook | null }[]>`
    select id, was_book from editions where book_id = ${fromBookId}::uuid`;
  await moveEditionFiles(
    ctx,
    editions.map((e) => e.id),
    from.folder,
    into.folder,
  );
  const derived = await sql<{ id: string }[]>`
    select id from derived_items where book_id = ${fromBookId}::uuid`;
  await moveDerivedFiles(
    ctx,
    derived.map((d) => d.id),
    from.folder,
    into.folder,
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
  if (from.cover_path) {
    const lg = path.join('was', fromBookId, path.basename(from.cover_path));
    const small = from.cover_sm_path ?? from.cover_path;
    const sm = path.join('was', fromBookId, path.basename(small));
    try {
      await mkdir(path.dirname(abs(into.folder, lg)), { recursive: true });
      await copyFile(abs(from.folder, from.cover_path), abs(into.folder, lg));
      if (sm !== lg) await copyFile(abs(from.folder, small), abs(into.folder, sm));
      was.cover = { lg, sm, aspect: from.cover_aspect, from: from.cover_from };
    } catch (e) {
      log.warn('could not keep a cover', { bookId: fromBookId, error: String(e) });
    }
  }
  for (const c of editions.map((e) => e.was_book?.cover))
    for (const rel of new Set(c ? [c.lg, c.sm] : []))
      await moveFile(abs(from.folder, rel), abs(into.folder, rel)).catch(() => {});

  // Bring the cover along when the target has none.
  if (!into.cover_path && from.cover_path) {
    for (const rel of [from.cover_path, from.cover_sm_path].filter((x): x is string => !!x))
      await moveFile(abs(from.folder, rel), abs(into.folder, rel)).catch(() => {});
    await sql`update books set cover_path = ${from.cover_path}, cover_sm_path = ${from.cover_sm_path},
        cover_aspect = ${from.cover_aspect}, cover_from = 'merged', updated_at = now()
      where id = ${intoBookId}::uuid`;
  }
  await sql.begin(async (tx) => {
    if (as !== 'full') {
      await tx`update editions set extent = ${as} where book_id = ${fromBookId}::uuid and extent = 'full'`;
      // Under Study it goes by its own title, so use the one the owner knows it by.
      if (editions.length === 1)
        await tx`update editions set title = ${from.title} where book_id = ${fromBookId}::uuid`;
    }
    await tx`update editions set book_id = ${intoBookId}::uuid, was_book = coalesce(was_book, ${tx.json(was as never)})
      where book_id = ${fromBookId}::uuid`;
    await moveDecks(tx, fromBookId, intoBookId);
    for (const table of ['derived_items', 'jobs', 'token_activity'])
      await tx`update ${tx(table)} set book_id = ${intoBookId}::uuid where book_id = ${fromBookId}::uuid`;
    // A workbook's shelf isn't the book's.
    if (as === 'full')
      await tx`insert into shelf_books (shelf_id, book_id) select shelf_id, ${intoBookId}::uuid from shelf_books
        where book_id = ${fromBookId}::uuid on conflict do nothing`;
    await tx`update needs_look set status = 'resolved', resolved_at = now()
      where status = 'open' and (book_id = ${fromBookId}::uuid or candidate_book_id = ${fromBookId}::uuid)`;
    await tx`delete from books where id = ${fromBookId}::uuid`;
    await tx`delete from authors a where not exists (select 1 from book_authors ba where ba.author_id = a.id)`;
    await tx`update books set updated_at = now() where id = ${intoBookId}::uuid`;
  });
  await removeBookFolder(ctx, from.folder).catch(() => {});
  await writeBookJson(ctx, intoBookId).catch(() => {});
}

/** Move other books into a book, by the owner's choice. */
export async function moveIntoBook(
  ctx: PersonCtx,
  intoBookId: string,
  fromBookIds: string[],
  as: EditionExtent,
): Promise<BookDetail> {
  const ids = [...new Set(fromBookIds)];
  if (ids.includes(intoBookId)) throw badRequest('A book can’t be moved into itself.');
  // Check everything first, so either all of them move or none.
  for (const id of [intoBookId, ...ids]) {
    await bookToMove(ctx, id);
    await assertNoActiveJob(ctx, id);
  }
  const audience = await audienceOfBook(ctx, intoBookId, ...ids);
  for (const id of ids) await mergeBooks(ctx, id, intoBookId, as);
  void publish(
    ctx.sql,
    { type: 'library', data: { reason: 'books_merged', bookId: intoBookId } },
    audience,
  );
  log.info('books moved into another', { bookId: intoBookId, books: ids.length, as });
  return bookDetail(ctx, intoBookId);
}

/** Make an edition a book of its own, with what it had if it was one before. */
export async function separateEdition(ctx: PersonCtx, editionId: string): Promise<BookDetail> {
  const { sql, config } = ctx;
  const e = await changeEdition(ctx, editionId);
  const book = await bookToMove(ctx, e.book_id);
  const [row] = await sql<{ title: string; was_book: StoredWasBook | null }[]>`
    select title, was_book from editions where id = ${editionId}::uuid`;
  if (!row || (await isOnlyEdition(ctx, editionId)))
    throw conflict('This is the book’s only edition, so it’s a book already.', 'last_edition');
  await assertNoActiveJob(ctx, e.book_id);
  const was = row.was_book;
  const title = was?.title ?? row.title;
  const authors = was?.authors ?? (await authorsOf(ctx, e.book_id));
  const id = randomUUID();
  const folder = bookFolderFor(authors[0], title, id);
  const abs = (f: string, rel: string) => absInLibrary(config.libraryDir, path.join(f, rel));
  const colors = coverColors(title);
  await mkdir(absInLibrary(config.libraryDir, folder), { recursive: true });

  let cover: { lg: string; sm: string } | null = null;
  if (was?.cover) {
    const [lg, sm] = [path.basename(was.cover.lg), path.basename(was.cover.sm)];
    try {
      await copyFile(abs(book.folder, was.cover.lg), abs(folder, lg));
      if (sm !== lg) await copyFile(abs(book.folder, was.cover.sm), abs(folder, sm));
      cover = { lg, sm };
    } catch (err) {
      log.warn('could not bring a cover back', { editionId, error: String(err) });
    }
  }
  // Notes made only from this edition go with it.
  const audience = await audienceOfBook(ctx, e.book_id);
  const mine = await sql<{ id: string }[]>`
    select id from derived_items where book_id = ${e.book_id}::uuid and kind <> 'read_along'
      and (sources = array[${editionId}::uuid] or scope->>'editionId' = ${editionId})`;
  const items = mine.map((d) => d.id);
  await sql.begin(async (tx) => {
    const q = tx as unknown as postgres.Sql;
    await q`
      insert into books (id, owner_id, title, sort_title, norm_title, norm_author, year, description, series_name, series_index,
        language, identifiers, tags, folder, cover_color, cover_ink, cover_path, cover_sm_path, cover_aspect, cover_from)
      values (${id}::uuid, ${ctx.viewer.userId}::uuid, ${title}, ${sortTitle(title)}, ${normalizeTitle(title)}, ${authorSurname(authors[0])},
        ${was?.year ?? null}, ${was?.description ?? null}, ${was?.seriesName ?? null}, ${was?.seriesIndex ?? null},
        ${was?.language ?? null}, ${q.json((was?.identifiers ?? {}) as never)}, ${was?.tags ?? []}, ${folder},
        ${colors.color}, ${colors.ink}, ${cover?.lg ?? null}, ${cover?.sm ?? null},
        ${cover ? (was!.cover!.aspect ?? null) : null}, ${cover ? (was!.cover!.from ?? null) : null})`;
    await setBookAuthors(tx, id, authors);
    // Read-along pairs it with an edition that stays.
    await q`delete from derived_items where kind = 'read_along' and ${editionId}::uuid = any(sources)`;
    await q`update derived_items set book_id = ${id}::uuid where id = any(${items}::uuid[])`;
    await q`update editions set source_edition_id = null where source_edition_id = ${editionId}::uuid`;
    await q`update editions set book_id = ${id}::uuid, extent = 'full', was_book = null, source_edition_id = null
      where id = ${editionId}::uuid`;
    await q`update user_books set
        preferred_ebook_id = nullif(preferred_ebook_id, ${editionId}::uuid),
        preferred_audiobook_id = nullif(preferred_audiobook_id, ${editionId}::uuid)
      where book_id = ${e.book_id}::uuid`;
    await q`update books set updated_at = now() where id = ${e.book_id}::uuid`;
    await q`update needs_look set status = 'resolved', resolved_at = now()
      where status = 'open' and edition_id = ${editionId}::uuid`;
  });
  await moveEditionFiles(ctx, [editionId], book.folder, folder);
  await moveDerivedFiles(ctx, items, book.folder, folder);
  if (was?.cover) {
    const dir = path.dirname(was.cover.lg);
    const [used] = await sql`select 1 from editions where book_id = ${e.book_id}::uuid
      and was_book->'cover'->>'lg' = ${was.cover.lg}`;
    if (cover && !used) await rm(abs(book.folder, dir), { recursive: true, force: true });
  }
  for (const b of [id, e.book_id])
    await writeBookJson(ctx, b).catch((err) =>
      log.warn('book.json write failed', { error: String(err) }),
    );
  void publish(
    sql,
    { type: 'library', data: { reason: 'edition_separated', bookId: id } },
    audience,
  );
  log.info('edition made a book of its own', { bookId: id, from: e.book_id, editionId });
  return bookDetail(ctx, id);
}
